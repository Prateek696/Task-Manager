import { fileURLToPath } from 'node:url'
import cookieParser from 'cookie-parser'
import express, { type ErrorRequestHandler } from 'express'
import type pg from 'pg'
import { allow, identify, login, logout, memberMaySendOnly, startSession } from './auth.ts'
import { pool, transaction } from './db.ts'
import { addPerson, hashPassword } from './people.ts'
import { check, commentRules, discussionRules, editMicroRules, editPersonRules, editSprintRules, editTaskRules, emailKey, fail, findProblems, isDate, limitRules, newMicroRules, newPersonRules, newPostRules, newSprintRules, newTaskRules, projectRules } from './validate.ts'

type NewMicro = { title: string; assignee_email: string; planned_date?: string | null; estimate_hours?: number | null }
type NewTask = {
  external_ref?: string | null; type?: string; priority?: string; labels?: string[]; sprint_id?: number | null; project_id?: number | null; discussion_id?: number | null; status?: string; title: string; description?: string | null; due_date?: string | null; micro_tasks?: NewMicro[] | null
}

const microColumns = `m.id, m.task_id, m.title, m.assignee_id, u.name as assignee_name, u.colour as assignee_colour,
  m.planned_date, m.estimate_hours, m.done_at, m.position`

/** Who can be given work. A viewer cannot, because they could not tick it off. */
const activePeople = async () => {
  const { rows } = await pool.query("select id, email from users where active and role <> 'viewer'")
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

/** Work can go only into a sprint that is not completed. Call it before locking a task: completing a sprint locks in that order. */
async function checkSprint(db: pg.PoolClient, id: number | null | undefined) {
  if (!id) return
  const { rows } = await db.query('select state from sprints where id = $1 for share', [id])
  if (!rows[0]) throw fail(400, 'sprint_id: there is no such sprint')
  if (rows[0].state === 'closed') throw fail(409, 'This sprint is already completed')
}

async function checkProject(db: pg.PoolClient, id: number | null | undefined) {
  if (id && !(await db.query('select 1 from projects where id = $1 for share', [id])).rowCount) throw fail(400, 'project_id: there is no such project')
}

async function checkDiscussion(db: pg.PoolClient, id: number | null | undefined) {
  if (id && !(await db.query('select 1 from discussions where id = $1 for share', [id])).rowCount) throw fail(400, 'discussion_id: there is no such discussion group')
}

const log = (db: pg.PoolClient, taskId: number, user: { id: number } | undefined, body: string) =>
  db.query('insert into history (task_id, user_id, body) values ($1, $2, $3)', [taskId, user?.id, body])

const lastRank = '(select coalesce(max(coalesce(rank, id)), 0) + 1 from tasks)'

/** Puts a task just before another one, or at the end. Halves are exact in Postgres numeric, so there is always room between two. */
async function place(db: pg.PoolClient, id: number, before: number | null) {
  if (before === id) return
  if (before === null) return db.query(`update tasks set rank = ${lastRank} where id = $1`, [id])
  const { rowCount } = await db.query(
    `with target as (select coalesce(rank, id) as r from tasks where id = $2)
     update tasks set rank = coalesce(
       ((select max(coalesce(o.rank, o.id)) from tasks o where o.id <> $1 and coalesce(o.rank, o.id) < target.r) + target.r) * 0.5,
       target.r - 1)
     from target where tasks.id = $1`,
    [id, before],
  )
  if (!rowCount) throw fail(409, 'The task you dropped this on no longer exists')
}

const cleanLabels = (labels: string[]) => [...new Set(labels.map((l) => l.trim().toLowerCase()))]

const statusNames: Record<string, string> = { todo: 'To do', in_progress: 'In progress', review: 'Review', done: 'Done' }

async function reopen(db: pg.PoolClient, taskId: number, user: { id: number }) {
  const { rowCount } = await db.query(`update tasks set status = 'in_progress', updated_at = now() where id = $1 and status = 'done'`, [taskId])
  if (rowCount) await log(db, taskId, user, 'moved it back from Done to In progress, because of open work')
}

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
  const { rows } = await pool.query('select id, name, email, role, colour from users where active order by role, name, id')
  res.json(rows)
})

const emailTaken = (err: { code?: string }) => {
  throw err.code === '23505' ? fail(409, 'Another person already uses this email') : err
}

api.get('/users', allow('admin'), async (_req, res) => {
  const { rows } = await pool.query('select id, name, email, role, colour, active from users order by active desc, role, name, id')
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
  const tasks = await pool.query('select * from tasks order by coalesce(rank, id), id')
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
      // Sending a saved task again must work, also after its sprint was completed.
      const known = ref && (await db.query('select 1 from tasks where external_ref = $1', [ref])).rowCount
      if (!known) {
        await checkSprint(db, task.sprint_id)
        await checkProject(db, task.project_id)
        await checkDiscussion(db, task.discussion_id)
        if (task.status === 'done' && task.micro_tasks?.length) throw fail(409, 'Finish all micro tasks first')
      }
      const inserted = await db.query(
        `insert into tasks (external_ref, title, description, due_date, type, priority, sprint_id, labels, project_id, status, discussion_id, rank)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, ${lastRank})
         on conflict (external_ref) do nothing returning id`,
        [ref, task.title.trim(), task.description ?? '', task.due_date, task.type ?? 'task', task.priority ?? 'medium', task.sprint_id, cleanLabels(task.labels ?? []), task.project_id, task.status ?? 'todo', task.discussion_id],
      )
      const created = inserted.rows.length > 0
      const { id } = created ? inserted.rows[0] : (await db.query('select id from tasks where external_ref = $1', [ref])).rows[0]
      if (created) {
        for (const [position, m] of (task.micro_tasks ?? []).entries()) await addMicro(db, id, m, people, position)
        await log(db, id, res.locals.user, 'created it')
      }
      results.push({ id, key: `TB-${id}`, external_ref: ref, created, url: `${process.env.APP_URL}/tasks/${id}` })
    }
    return results
  })
  res.status(201).json({ tasks: saved })
})

api.patch('/tasks/:id', allow('admin', 'member'), async (req, res) => {
  memberMaySendOnly(['status', 'blocked', 'before_id'], req, res)
  check(findProblems(req.body, editTaskRules, []))
  await transaction(async (db) => {
    const id = Number(req.params.id)
    await checkSprint(db, req.body.sprint_id)
    await checkProject(db, req.body.project_id)
    const task = await lockTask(db, id)
    const micro = await db.query('select assignee_id, done_at from micro_tasks where task_id = $1', [task.id])
    if (res.locals.role === 'member' && !micro.rows.some((m) => m.assignee_id === res.locals.user.id)) {
      throw fail(403, 'You can move only tasks where you have a micro task')
    }
    const next = { ...task, ...req.body }
    next.labels = cleanLabels(next.labels)
    next.blocked = next.status === 'done' ? null : (next.blocked?.trim() ?? null) // finished work is not stuck
    if (next.status === 'done' && micro.rows.some((m) => !m.done_at)) throw fail(409, 'Finish all micro tasks first')
    await db.query(
      `update tasks set title = $2, description = $3, due_date = $4, status = $5, type = $6, priority = $7, sprint_id = $8,
         labels = $9, blocked = $10, project_id = $11,
         updated_at = now() where id = $1`,
      [task.id, next.title.trim(), next.description ?? '', next.due_date, next.status, next.type, next.priority, next.sprint_id,
        next.labels, next.blocked, next.project_id],
    )
    if ('before_id' in req.body) await place(db, task.id, req.body.before_id)
    const sprint = async () => (await db.query('select name from sprints where id = $1', [next.sprint_id])).rows[0].name
    const project = async () => (await db.query('select name from projects where id = $1', [next.project_id])).rows[0].name
    const changes = [
      next.status !== task.status && `moved it from ${statusNames[task.status]} to ${statusNames[next.status]}`,
      next.title.trim() !== task.title && `renamed it from "${task.title}"`,
      (next.description ?? '') !== task.description && 'changed the description',
      next.due_date !== task.due_date && (next.due_date ? `set the due date to ${next.due_date}` : 'removed the due date'),
      next.type !== task.type && `changed the type from ${task.type} to ${next.type}`,
      next.priority !== task.priority && `changed the priority from ${task.priority} to ${next.priority}`,
      next.labels.join() !== task.labels.join() && (next.labels.length ? `set the labels to ${next.labels.join(', ')}` : 'removed the labels'),
      next.blocked !== task.blocked && (next.blocked ? `marked it as blocked: ${next.blocked}` : 'removed the blocked mark'),
      next.sprint_id !== task.sprint_id && (next.sprint_id ? `moved it to ${await sprint()}` : 'moved it to the backlog'),
      next.project_id !== task.project_id && (next.project_id ? `moved it to the project ${await project()}` : 'took it out of its project'),
    ]
    for (const change of changes) if (change) await log(db, task.id, res.locals.user, change)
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
    await log(db, task.id, res.locals.user, `added the micro task "${req.body.title.trim()}"`)
    await reopen(db, task.id, res.locals.user)
    return added.rows[0].id
  })
  res.status(201).json({ id })
})

api.patch('/micro-tasks/:id', allow('admin', 'member'), async (req, res) => {
  memberMaySendOnly(['done'], req, res)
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
    if (next.done !== (micro.done_at !== null)) await log(db, micro.task_id, res.locals.user, `${next.done ? 'finished' : 'reopened'} "${micro.title}"`)
    if (Object.keys(req.body).some((key) => key !== 'done')) await log(db, micro.task_id, res.locals.user, `edited the micro task "${micro.title}"`)
    if (!next.done) await reopen(db, micro.task_id, res.locals.user)
  })
  res.status(204).end()
})

api.delete('/micro-tasks/:id', allow('admin'), async (req, res) => {
  await transaction(async (db) => {
    const micro = await db.query('select task_id from micro_tasks where id = $1', [req.params.id])
    if (micro.rows[0]) await lockTask(db, micro.rows[0].task_id)
    const { rows } = await db.query('delete from micro_tasks where id = $1 returning task_id, title', [req.params.id])
    if (!rows[0]) throw fail(404, 'This micro task no longer exists')
    await log(db, rows[0].task_id, res.locals.user, `deleted the micro task "${rows[0].title}"`)
  })
  res.status(204).end()
})

api.get('/tasks/:id/activity', allow('admin', 'member'), async (req, res) => {
  const { rows } = await pool.query(
    `select a.*, u.name as user_name, u.colour as user_colour from (
       select id, 'comment' as kind, user_id, body, created_at from comments where task_id = $1
       union all select id, 'history', user_id, body, created_at from history where task_id = $1
     ) a left join users u on u.id = a.user_id order by a.created_at desc, a.id desc`,
    [req.params.id],
  )
  res.json(rows)
})

api.post('/tasks/:id/comments', allow('admin', 'member'), async (req, res) => {
  check(findProblems(req.body, commentRules, ['body']))
  const id = await transaction(async (db) => {
    const task = await lockTask(db, Number(req.params.id))
    const { rows } = await db.query('insert into comments (task_id, user_id, body) values ($1, $2, $3) returning id',
      [task.id, res.locals.user.id, req.body.body.trim()])
    return rows[0].id
  })
  res.status(201).json({ id })
})

api.delete('/comments/:id', allow('admin', 'member'), async (req, res) => {
  const { rows } = await pool.query('select user_id from comments where id = $1', [req.params.id])
  if (!rows[0]) throw fail(404, 'This comment no longer exists')
  if (res.locals.role === 'member' && rows[0].user_id !== res.locals.user.id) throw fail(403, 'You can delete only your own comments')
  await pool.query('delete from comments where id = $1', [req.params.id])
  res.status(204).end()
})

/** Whether person $1 with role $2 may see discussion d. */
const maySee = `(d.id is null or $2 in ('admin', 'viewer') or $1 = any(d.members))`

// shortcut: the newest 1000 messages of all groups together. Load them per group, page by page, when chats get longer.
api.get('/posts', allow('admin', 'member'), async (_req, res) => {
  const { rows } = await pool.query(
    `select p.id, p.parent_id, p.discussion_id, p.user_id, p.body, p.created_at, p.edited_at, u.name as user_name, u.colour as user_colour
     from posts p join users u on u.id = p.user_id left join discussions d on d.id = p.discussion_id
     where ${maySee} order by p.id desc limit 1000`,
    [res.locals.user.id, res.locals.role],
  )
  res.json(rows.reverse())
})

api.post('/posts', allow('admin', 'member'), async (req, res) => {
  check(findProblems(req.body, newPostRules, ['body']))
  const { rows } = await pool.query(
    `insert into posts (user_id, parent_id, body, discussion_id)
     select $1, $3, $4, $5
     where ($5::int is null or exists (select 1 from discussions d where d.id = $5 and ${maySee}))
       and ($3::int is null or exists (select 1 from posts where id = $3 and discussion_id is not distinct from $5))
     returning id`,
    [res.locals.user.id, res.locals.role, req.body.parent_id, req.body.body.trim(), req.body.discussion_id],
  )
  if (!rows[0]) throw fail(404, 'This group or message no longer exists')
  res.status(201).json(rows[0])
})

// Members change only what they wrote, admins any message. It then shows as edited.
api.patch('/posts/:id', allow('admin', 'member'), async (req, res) => {
  check(findProblems(req.body, commentRules, ['body']))
  const { rowCount } = await pool.query(
    `update posts p set body = $4, edited_at = now() where p.id = $3 and (p.user_id = $1 or $2 = 'admin')
     and (p.discussion_id is null or exists (select 1 from discussions d where d.id = p.discussion_id and ${maySee}))`,
    [res.locals.user.id, res.locals.role, req.params.id, req.body.body.trim()],
  )
  if (!rowCount) throw fail(403, 'You can only edit your own messages')
  res.status(204).end()
})

api.delete('/posts/:id', allow('admin'), async (req, res) => {
  await pool.query('delete from posts where id = $1', [req.params.id])
  res.status(204).end()
})

api.get('/discussions', allow('admin', 'member'), async (_req, res) => {
  res.json((await pool.query(`select * from discussions d where ${maySee} order by id`, [res.locals.user.id, res.locals.role])).rows)
})

api.post('/discussions', allow('admin'), async (req, res) => {
  check(findProblems(req.body, discussionRules, ['name']))
  const { rows } = await pool.query('insert into discussions (name, topic, members) values ($1, $2, $3) returning id',
    [req.body.name.trim(), req.body.topic?.trim() ?? '', req.body.members ?? []])
  res.status(201).json(rows[0])
})

api.patch('/discussions/:id', allow('admin'), async (req, res) => {
  check(findProblems(req.body, discussionRules, []))
  const { rowCount } = await pool.query(
    'update discussions set name = coalesce($2, name), topic = coalesce($3, topic), members = coalesce($4, members) where id = $1',
    [req.params.id, req.body.name?.trim(), req.body.topic?.trim(), req.body.members])
  if (!rowCount) throw fail(404, 'This group no longer exists')
  res.status(204).end()
})

/** Its messages go too, its tasks stay on the board. */
api.delete('/discussions/:id', allow('admin'), async (req, res) => {
  const { rowCount } = await pool.query('delete from discussions where id = $1', [req.params.id])
  if (!rowCount) throw fail(404, 'This group no longer exists')
  res.status(204).end()
})

/** Empties the chat, 0 is General. */
api.delete('/discussions/:id/posts', allow('admin'), async (req, res) => {
  await pool.query('delete from posts where discussion_id is not distinct from nullif($1::int, 0)', [req.params.id])
  res.status(204).end()
})

/** What other people did on the tasks where this person has work, and every message in the groups they can see. */
api.get('/updates', allow('admin', 'member'), async (_req, res) => {
  const { rows } = await pool.query(
    `select a.*, t.title as task_title, u.name as user_name, u.colour as user_colour,
       a.created_at > (select seen_at from users where id = $1) as unread, d.id as discussion_id, d.name as discussion_name
     from (
       select id, 'comment' as kind, task_id, user_id, body, created_at, null::int as discussion_id from comments
       union all select id, 'history', task_id, user_id, body, created_at, null from history
       union all select p.id, case when p.parent_id is null then 'question' else 'reply' end, null, p.user_id, p.body, p.created_at, p.discussion_id from posts p
     ) a left join tasks t on t.id = a.task_id left join users u on u.id = a.user_id left join discussions d on d.id = a.discussion_id
     where a.user_id is distinct from $1 and ${maySee}
       and (a.task_id is null or exists (select 1 from micro_tasks m where m.task_id = a.task_id and m.assignee_id = $1))
     order by a.created_at desc, a.id desc limit 50`,
    [res.locals.user.id, res.locals.role],
  )
  const me = new RegExp(`@${RegExp.escape(res.locals.user.name)}(?![\\p{L}\\p{N}])`, 'iu')
  res.json(rows.map((r) => ({ ...r, mentioned: r.task_id === null && me.test(r.body) })))
})

api.post('/updates/seen', allow('admin', 'member', 'viewer'), async (_req, res) => {
  await pool.query('update users set seen_at = now() where id = $1', [res.locals.user.id])
  res.status(204).end()
})

api.get('/limits', allow('admin', 'member'), async (_req, res) => {
  const { rows } = await pool.query('select status, max from column_limits')
  res.json(Object.fromEntries(rows.map((r) => [r.status, r.max])))
})

api.put('/limits/:status', allow('admin'), async (req, res) => {
  const status = String(req.params.status)
  if (!['todo', 'in_progress', 'review'].includes(status)) throw fail(404, 'Not found')
  check(findProblems(req.body, limitRules, ['max']))
  await (req.body.max === null
    ? pool.query('delete from column_limits where status = $1', [status])
    : pool.query('insert into column_limits (status, max) values ($1, $2) on conflict (status) do update set max = excluded.max', [status, req.body.max]))
  res.status(204).end()
})

api.get('/sprints', allow('admin', 'member'), async (_req, res) => {
  res.json((await pool.query('select * from sprints order by id')).rows)
})

api.post('/sprints', allow('admin'), async (req, res) => {
  check(findProblems(req.body, newSprintRules, ['name']))
  const { rows } = await pool.query('insert into sprints (name) values ($1) returning id', [req.body.name.trim()])
  res.status(201).json(rows[0])
})

api.patch('/sprints/:id', allow('admin'), async (req, res) => {
  check(findProblems(req.body, editSprintRules, []))
  await transaction(async (db) => {
    const { rows } = await db.query('select * from sprints where id = $1 for update', [req.params.id])
    const sprint = rows[0]
    if (!sprint) throw fail(404, 'This sprint no longer exists')
    if (sprint.state === 'closed') throw fail(409, 'This sprint is already completed')
    const next = { ...sprint, ...req.body }
    if (next.start_date && next.end_date && next.start_date > next.end_date) throw fail(400, 'The end date must be after the start date')
    if (next.state === 'closed' && sprint.state !== 'active') throw fail(409, 'Start this sprint first')
    if (next.state === 'active' && sprint.state === 'planned') {
      const { rowCount } = await db.query('select 1 from tasks where sprint_id = $1 limit 1', [sprint.id])
      if (!rowCount) throw fail(409, 'Add a task to this sprint first')
    }
    await db.query('update sprints set name = $2, start_date = $3, end_date = $4, state = $5 where id = $1',
      [sprint.id, next.name.trim(), next.start_date, next.end_date, next.state])
    if (next.state === 'closed') {
      const moved = await db.query(`update tasks set sprint_id = null, updated_at = now() where sprint_id = $1 and status <> 'done' returning id`, [sprint.id])
      for (const task of moved.rows) await log(db, task.id, res.locals.user, `completed ${sprint.name}, so this open task went to the backlog`)
    }
  }).catch((err) => {
    throw err.code === '23505' ? fail(409, 'Complete the running sprint first') : err
  })
  res.status(204).end()
})

api.delete('/sprints/:id', allow('admin'), async (req, res) => {
  const { rowCount } = await pool.query(`delete from sprints where id = $1 and state = 'planned'`, [req.params.id])
  if (!rowCount) throw fail(409, 'Only a sprint that has not started can be deleted')
  res.status(204).end()
})

api.get('/plan', allow('admin', 'member', 'token'), async (req, res) => {
  const { from, to } = req.query
  if (!isDate(from) || !isDate(to) || from > to) throw fail(400, 'from and to: must be dates like 2027-01-08, with from first')
  const { rows } = await pool.query(
    `select ${microColumns}, t.title as task_title, t.project_id
     from micro_tasks m join users u on u.id = m.assignee_id join tasks t on t.id = m.task_id
     where m.planned_date between $1 and $2 or m.planned_date is null
     order by m.planned_date, m.task_id, m.position, m.id`,
    [from, to],
  )
  res.json(rows)
})

api.get('/projects', allow('admin', 'member', 'token'), async (_req, res) => {
  res.json((await pool.query('select * from projects order by id')).rows)
})

const projectColours = ['#0c66e4', '#505f79', '#1f845a', '#8438b0', '#b65c02', '#206a83']

api.post('/projects', allow('admin'), async (req, res) => {
  check(findProblems(req.body, projectRules, ['name']))
  const { rows } = await pool.query(
    'insert into projects (name, description, colour) values ($1, $2, ($3::text[])[1 + (select count(*) from projects) % $4]) returning id',
    [req.body.name.trim(), req.body.description?.trim() ?? '', projectColours, projectColours.length],
  )
  res.status(201).json(rows[0])
})

api.patch('/projects/:id', allow('admin'), async (req, res) => {
  check(findProblems(req.body, projectRules, []))
  const { rowCount } = await pool.query('update projects set name = coalesce($2, name), description = coalesce($3, description) where id = $1',
    [req.params.id, req.body.name?.trim(), req.body.description?.trim()])
  if (!rowCount) throw fail(404, 'This project no longer exists')
  res.status(204).end()
})

/** Its tasks and files stay, without a project. */
api.delete('/projects/:id', allow('admin'), async (req, res) => {
  const { rowCount } = await pool.query('delete from projects where id = $1', [req.params.id])
  if (!rowCount) throw fail(404, 'This project no longer exists')
  res.status(204).end()
})

api.get('/files', allow('admin', 'member'), async (_req, res) => {
  const { rows } = await pool.query(
    'select f.id, f.project_id, f.user_id, f.name, f.size, f.created_at, u.name as user_name from files f join users u on u.id = f.user_id order by f.id desc')
  res.json(rows)
})

api.post('/files', allow('admin', 'member'), express.raw({ type: 'application/octet-stream', limit: '5mb' }), async (req, res) => {
  let name = ''
  try {
    name = decodeURIComponent(req.get('x-file-name') ?? '').trim()
  } catch {} // an empty name is refused below
  if (!name || name.length > 200 || /[\0-\x1f/\\]/.test(name)) throw fail(400, 'The file needs a normal name')
  if (!Buffer.isBuffer(req.body) || !req.body.length) throw fail(400, 'This file is empty')
  const project = req.query.project ? Number(req.query.project) : null
  if (project !== null && !(Number.isInteger(project) && project > 0 && project < 1e9)) throw fail(400, 'project: must be the number of a project')
  const id = await transaction(async (db) => {
    await checkProject(db, project)
    const { rows } = await db.query('insert into files (project_id, user_id, name, size, data) values ($1, $2, $3, $4, $5) returning id',
      [project, res.locals.user.id, name, req.body.length, req.body])
    return rows[0].id
  })
  res.status(201).json({ id })
})

/** Always a download, never shown as a page: a file could contain a script. */
api.get('/files/:id', allow('admin', 'member'), async (req, res) => {
  const { rows } = await pool.query('select name, data from files where id = $1', [req.params.id])
  if (!rows[0]) throw fail(404, 'This file no longer exists')
  res.attachment(rows[0].name).type('application/octet-stream').set('X-Content-Type-Options', 'nosniff').send(rows[0].data)
})

api.delete('/files/:id', allow('admin', 'member'), async (req, res) => {
  const { rows } = await pool.query('select user_id from files where id = $1', [req.params.id])
  if (!rows[0]) throw fail(404, 'This file no longer exists')
  if (res.locals.role === 'member' && rows[0].user_id !== res.locals.user.id) throw fail(403, 'You can delete only your own files')
  await pool.query('delete from files where id = $1', [req.params.id])
  res.status(204).end()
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
  if (status === 413) err.message = 'This is too big. A file can be at most 5 MB.'
  res.status(status).json({ error: status >= 500 ? 'Something went wrong on the server. Try again.' : err.message })
}
app.use(onError)
