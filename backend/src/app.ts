import { fileURLToPath } from 'node:url'
import cookieParser from 'cookie-parser'
import express, { type ErrorRequestHandler } from 'express'
import type pg from 'pg'
import { allow, identify, login, logout, memberMaySendOnly, startSession } from './auth.ts'
import { pool, transaction } from './db.ts'
import { addPerson, hashPassword } from './people.ts'
import { check, editMicroRules, editPersonRules, editTaskRules, emailKey, fail, findProblems, isDate, newMicroRules, newPersonRules, newTaskRules } from './validate.ts'

type NewMicro = { title: string; assignee_email: string; planned_date?: string | null; estimate_hours?: number | null }
type NewTask = { external_ref?: string | null; title: string; description?: string | null; due_date?: string | null; micro_tasks?: NewMicro[] | null }

const microColumns = `m.id, m.task_id, m.title, m.assignee_id, u.name as assignee_name, u.colour as assignee_colour,
  m.planned_date, m.estimate_hours, m.done_at, m.position`

const activePeople = async () => {
  const { rows } = await pool.query('select id, email from users where active')
  return new Map<string, number>(rows.map((p) => [p.email, p.id]))
}

const addMicro = (db: pg.PoolClient, taskId: number, m: NewMicro, people: Map<string, number>, position: number) =>
  db.query(
    `insert into micro_tasks (task_id, title, assignee_id, planned_date, estimate_hours, position)
     values ($1, $2, $3, $4, $5, $6) returning id`,
    [taskId, m.title.trim(), people.get(emailKey(m.assignee_email)), m.planned_date, m.estimate_hours, position],
  )

/** Every change to a task or its micro tasks locks the task first, so the Done rule cannot be raced. */
async function lockTask(db: pg.PoolClient, id: number) {
  const { rows } = await db.query('select * from tasks where id = $1 for update', [id])
  if (!rows[0]) throw fail(404, 'This task no longer exists')
  return rows[0]
}

const reopen = (db: pg.PoolClient, taskId: number) =>
  db.query(`update tasks set status = 'in_progress', updated_at = now() where id = $1 and status = 'done'`, [taskId])

export const app = express()
app.disable('x-powered-by')
app.set('trust proxy', Number(process.env.TRUST_PROXY ?? 0))
app.use((_req, res, next) => {
  res.set('Content-Security-Policy', "default-src 'self'; frame-ancestors 'none'")
  next()
})

const api = express.Router()
app.use('/api', api)
api.use((_req, res, next) => {
  res.set('Cache-Control', 'no-store')
  next()
})
api.use(cookieParser(process.env.COOKIE_SECRET))
api.post('/login', express.json(), login)
api.post('/logout', logout)
api.use(identify)
// The largest allowed request is 50 tasks with 50 micro tasks each.
api.use(express.json({ limit: '2mb' }))

api.param('id', (_req, _res, next, id) => {
  if (!/^\d{1,9}$/.test(id)) throw fail(404, 'Not found')
  next()
})

api.get('/me', allow('admin', 'member'), (_req, res) => {
  res.json(res.locals.user)
})

api.get('/people', allow('admin', 'member', 'token'), async (_req, res) => {
  const { rows } = await pool.query('select id, name, email, colour from users where active order by name, id')
  res.json(rows)
})

const emailTaken = (err: { code?: string }) => {
  throw err.code === '23505' ? fail(409, 'Another person already uses this email') : err
}

api.get('/users', allow('admin'), async (_req, res) => {
  const { rows } = await pool.query('select id, name, email, role, colour, active from users order by active desc, name, id')
  res.json(rows)
})

api.post('/users', allow('admin'), async (req, res) => {
  check(findProblems(req.body, newPersonRules, ['name', 'email', 'role', 'password']))
  res.status(201).json({ id: await addPerson(pool, req.body).catch(emailTaken) })
})

api.patch('/users/:id', allow('admin'), async (req, res) => {
  check(findProblems(req.body, editPersonRules, []))
  const newHash = req.body.password && (await hashPassword(req.body.password))
  await transaction(async (db) => {
    // One change at a time, so two admins cannot remove each other at the same moment.
    await db.query('lock table users in share row exclusive mode')
    const { rows } = await db.query('select * from users where id = $1', [req.params.id])
    if (!rows[0]) throw fail(404, 'This person no longer exists')
    const next = { ...rows[0], ...req.body }
    await db.query('update users set name = $2, email = $3, role = $4, active = $5, password_hash = $6 where id = $1', [
      next.id, next.name.trim(), emailKey(next.email), next.role, next.active, newHash ?? next.password_hash,
    ])
    const admins = await db.query(`select 1 from users where role = 'admin' and active`)
    if (!admins.rowCount) throw fail(409, 'There must be at least one active admin')
  }).catch(emailTaken)
  // A new password ends every session of that person. Keep the admin's own current one.
  if (newHash && Number(req.params.id) === res.locals.user.id) startSession(res, res.locals.user.id, newHash)
  res.status(204).end()
})

api.get('/tasks', allow('admin', 'member'), async (_req, res) => {
  const tasks = await pool.query('select * from tasks order by id')
  const micro = await pool.query(
    `select ${microColumns} from micro_tasks m join users u on u.id = m.assignee_id order by m.position, m.id`,
  )
  const byTask = Map.groupBy(micro.rows, (m) => m.task_id)
  res.json(tasks.rows.map((task) => ({ ...task, micro_tasks: byTask.get(task.id) ?? [] })))
})

api.post('/tasks', allow('admin', 'token'), async (req, res) => {
  const tasks: NewTask[] = req.body?.tasks
  if (!Array.isArray(tasks) || !tasks.length || tasks.length > 50) throw fail(400, 'tasks: must be a list of 1 to 50 tasks')
  const people = await activePeople()
  const microRules = newMicroRules(people)
  check(
    tasks.flatMap((task, i) => [
      ...findProblems(task, newTaskRules, ['title'], `tasks[${i}]`),
      ...(Array.isArray(task?.micro_tasks) ? task.micro_tasks : []).flatMap((m, j) =>
        findProblems(m, microRules, ['title', 'assignee_email'], `tasks[${i}].micro_tasks[${j}]`),
      ),
    ]),
  )

  const saved = await transaction(async (db) => {
    const results = []
    for (const task of tasks) {
      const ref = task.external_ref?.trim() ?? null
      const inserted = await db.query(
        `insert into tasks (external_ref, title, description, due_date) values ($1, $2, $3, $4)
         on conflict (external_ref) do nothing returning id`,
        [ref, task.title.trim(), task.description ?? '', task.due_date],
      )
      const created = inserted.rows.length > 0
      const { id } = created ? inserted.rows[0] : (await db.query('select id from tasks where external_ref = $1', [ref])).rows[0]
      if (created) {
        for (const [position, m] of (task.micro_tasks ?? []).entries()) await addMicro(db, id, m, people, position)
      }
      results.push({ id, key: `TB-${id}`, external_ref: ref, created, url: `${process.env.APP_URL}/tasks/${id}` })
    }
    return results
  })
  res.status(201).json({ tasks: saved })
})

api.patch('/tasks/:id', allow('admin', 'member'), async (req, res) => {
  memberMaySendOnly('status', req, res)
  check(findProblems(req.body, editTaskRules, []))
  await transaction(async (db) => {
    const task = await lockTask(db, Number(req.params.id))
    const micro = await db.query('select assignee_id, done_at from micro_tasks where task_id = $1', [task.id])
    if (res.locals.role === 'member' && !micro.rows.some((m) => m.assignee_id === res.locals.user.id)) {
      throw fail(403, 'You can move only tasks where you have a micro task')
    }
    const next = { ...task, ...req.body }
    if (next.status === 'done' && micro.rows.some((m) => !m.done_at)) throw fail(409, 'Finish all micro tasks first')
    await db.query(
      'update tasks set title = $2, description = $3, due_date = $4, status = $5, updated_at = now() where id = $1',
      [task.id, next.title.trim(), next.description ?? '', next.due_date, next.status],
    )
  })
  res.status(204).end()
})

api.delete('/tasks/:id', allow('admin'), async (req, res) => {
  const { rowCount } = await pool.query('delete from tasks where id = $1', [req.params.id])
  if (!rowCount) throw fail(404, 'This task no longer exists')
  res.status(204).end()
})

api.post('/tasks/:id/micro-tasks', allow('admin'), async (req, res) => {
  const people = await activePeople()
  check(findProblems(req.body, newMicroRules(people), ['title', 'assignee_email']))
  const id = await transaction(async (db) => {
    const task = await lockTask(db, Number(req.params.id))
    const { rows } = await db.query(
      'select count(*)::int as count, coalesce(max(position) + 1, 0) as next from micro_tasks where task_id = $1',
      [task.id],
    )
    if (rows[0].count >= 50) throw fail(400, 'A task can have at most 50 micro tasks')
    const added = await addMicro(db, task.id, req.body, people, rows[0].next)
    await reopen(db, task.id)
    return added.rows[0].id
  })
  res.status(201).json({ id })
})

api.patch('/micro-tasks/:id', allow('admin', 'member'), async (req, res) => {
  memberMaySendOnly('done', req, res)
  const people = await activePeople()
  check(findProblems(req.body, editMicroRules(people), []))
  await transaction(async (db) => {
    const find = () => db.query('select * from micro_tasks where id = $1', [req.params.id])
    const before = (await find()).rows[0]
    if (!before) throw fail(404, 'This micro task no longer exists')
    await lockTask(db, before.task_id)
    const micro = (await find()).rows[0] // read again, now that nobody else can change it
    if (!micro) throw fail(404, 'This micro task no longer exists')
    if (res.locals.role === 'member' && micro.assignee_id !== res.locals.user.id) {
      throw fail(403, 'You can tick only your own micro tasks')
    }
    const next = { ...micro, done: micro.done_at !== null, ...req.body }
    const assignee = 'assignee_email' in req.body ? people.get(emailKey(req.body.assignee_email)) : micro.assignee_id
    await db.query(
      `update micro_tasks set title = $2, assignee_id = $3, planned_date = $4, estimate_hours = $5,
         done_at = case when $6::boolean then coalesce(done_at, now()) end
       where id = $1`,
      [micro.id, next.title.trim(), assignee, next.planned_date, next.estimate_hours, next.done],
    )
    if (!next.done) await reopen(db, micro.task_id)
  })
  res.status(204).end()
})

api.delete('/micro-tasks/:id', allow('admin'), async (req, res) => {
  const { rowCount } = await pool.query('delete from micro_tasks where id = $1', [req.params.id])
  if (!rowCount) throw fail(404, 'This micro task no longer exists')
  res.status(204).end()
})

api.get('/plan', allow('admin', 'member', 'token'), async (req, res) => {
  const { from, to } = req.query
  if (!isDate(from) || !isDate(to) || from > to) throw fail(400, 'from and to: must be dates like 2027-01-08, with from first')
  const { rows } = await pool.query(
    `select ${microColumns}, t.title as task_title
     from micro_tasks m join users u on u.id = m.assignee_id join tasks t on t.id = m.task_id
     where m.planned_date between $1 and $2 or m.planned_date is null
     order by m.planned_date, m.task_id, m.position, m.id`,
    [from, to],
  )
  res.json(rows)
})

// 403, not 404, for the token: it may not call anything that is not listed above.
api.use(allow('admin', 'member'), () => {
  throw fail(404, 'Not found')
})

const dist = fileURLToPath(new URL('../../frontend/dist', import.meta.url))
app.use(express.static(dist))
app.get('/{*path}', (_req, res) => res.sendFile('index.html', { root: dist }))

const onError: ErrorRequestHandler = (err, _req, res, next) => {
  if (res.headersSent) return next(err)
  const status = err.status ?? 500
  if (status >= 500) console.error(err)
  res.status(status).json({ error: status >= 500 ? 'Something went wrong on the server. Try again.' : err.message })
}
app.use(onError)
