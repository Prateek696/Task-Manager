import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, readdirSync, writeFileSync } from 'node:fs'
import { type AddressInfo, createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import bcrypt from 'bcryptjs'
import pg from 'pg'
import { backup } from '../scripts/backup.ts'
import { startDb } from '../scripts/dev-db.ts'

const TOKEN = 'test-token-test-token-test-token-test'
const PASSWORD = 'correct horse'
const freePort = await new Promise<number>((done) => {
  const probe = createServer().listen(0, () => {
    const { port } = probe.address() as AddressInfo
    probe.close(() => done(port))
  })
})
const db = await startDb(mkdtempSync(join(tmpdir(), 'task-board-')), freePort, false)
Object.assign(process.env, {
  DATABASE_URL: db.url, APP_URL: 'https://board.test', COOKIE_SECRET: 'c'.repeat(32), CLAUDE_API_TOKEN: TOKEN,
  TRUST_PROXY: '1', // lets each test log in from its own IP
})
const { app } = await import('../src/app.ts')
const { migrate, pool } = await import('../src/db.ts')

type Who = Record<string, string>
let base = '', server: ReturnType<typeof app.listen>
let admin: Who, asha: Who, ben: Who
const token: Who = { authorization: `Bearer ${TOKEN}` }

async function call(who: Who, method: string, path: string, body?: unknown) {
  const res = await fetch(base + path, {
    method, headers: { ...who, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await res.text()
  return { status: res.status, body: text ? JSON.parse(text) : null, cookie: res.headers.get('set-cookie') ?? '' }
}
const login = async (name: string, password = PASSWORD, ip = '10.0.0.1') => {
  const res = await call({ 'x-forwarded-for': ip }, 'POST', '/api/login', { email: `${name}@Example.com`, password })
  return { ...res, who: { cookie: res.cookie.split(';')[0] } }
}
const newTask = async (extra: object = {}) => {
  const res = await call(admin, 'POST', '/api/tasks', {
    tasks: [{ title: 'Pricing', micro_tasks: [
      { title: 'Text', assignee_email: 'asha@example.com', planned_date: '2027-01-31', estimate_hours: 2 },
      { title: 'Page', assignee_email: 'ben@example.com' },
    ], ...extra }],
  })
  assert.equal(res.status, 201)
  return getTask(res.body.tasks[0].id)
}
const getTask = async (id: number) => (await call(admin, 'GET', '/api/tasks')).body.find((t: any) => t.id === id)
const countTasks = async () => (await pool.query('select count(*)::int as n from tasks')).rows[0].n

before(async () => {
  await migrate()
  const hash = await bcrypt.hash(PASSWORD, 4)
  for (const [name, role] of [['admin', 'admin'], ['asha', 'member'], ['ben', 'member'], ['leaver', 'member']]) {
    await pool.query(`insert into users (name, email, password_hash, role, colour) values ($1, $1 || '@example.com', $2, $3, '#000')`, [name, hash, role])
  }
  server = app.listen(0)
  await new Promise((done) => server.once('listening', done))
  base = `http://localhost:${(server.address() as AddressInfo).port}`
  admin = (await login('admin')).who
  asha = (await login('asha')).who
  ben = (await login('ben')).who
})
after(async () => {
  server.close()
  await pool.end()
  await db.stop()
})

test('login sets a safe cookie, and errors do not say what was wrong', async () => {
  const good = await login('asha')
  assert.equal(good.status, 200)
  assert.match(good.cookie, /Max-Age=604800/)
  for (const flag of [/HttpOnly/, /Secure/, /SameSite=Lax/]) assert.match(good.cookie, flag)
  assert.deepEqual((await login('asha', 'wrong')).body, { error: 'Wrong email or password' })
  assert.deepEqual((await login('nobody')).body, { error: 'Wrong email or password' })
  assert.match((await call(asha, 'POST', '/api/logout')).cookie, /^session=.*Expires=Thu, 01 Jan 1970/)
})

test('10 failed logins block that email and IP only, even when sent together', async () => {
  const tries = await Promise.all(Array.from({ length: 12 }, () => login('ben', 'wrong', '10.0.0.9')))
  assert.equal(tries.filter((t) => t.status === 401).length, 10)
  assert.equal((await login('ben', PASSWORD, '10.0.0.9')).status, 429)
  assert.equal((await login('ben', PASSWORD, '10.0.0.8')).status, 200)
})

test('nobody sees data without logging in', async () => {
  const forged = { cookie: 'session=s%3A1.9999999999999.x.forged' }
  for (const who of [{}, forged, { authorization: 'Bearer wrong' }] as Who[]) {
    for (const path of ['/api/me', '/api/people', '/api/tasks', '/api/plan?from=2027-01-01&to=2027-01-31', '/api/nothing']) {
      assert.equal((await call(who, 'GET', path)).status, 401, path)
    }
  }
})

test('members can only tick their own work and move their own tasks', async () => {
  const task = await newTask()
  const [mine, bens] = task.micro_tasks
  const denied: [string, string, unknown?][] = [
    ['POST', '/api/tasks', { tasks: [{ title: 'x' }] }],
    ['PATCH', `/api/tasks/${task.id}`, { title: 'x' }],
    ['PATCH', `/api/tasks/${task.id}`, { status: 'review', title: 'x' }],
    ['DELETE', `/api/tasks/${task.id}`],
    ['POST', `/api/tasks/${task.id}/micro-tasks`, { title: 'x', assignee_email: 'asha@example.com' }],
    ['PATCH', `/api/micro-tasks/${mine.id}`, { assignee_email: 'ben@example.com' }],
    ['PATCH', `/api/micro-tasks/${mine.id}`, { done: true, planned_date: null }],
    ['PATCH', `/api/micro-tasks/${bens.id}`, { done: true }],
    ['DELETE', `/api/micro-tasks/${mine.id}`],
  ]
  for (const [method, path, body] of denied) assert.equal((await call(asha, method, path, body)).status, 403, `${method} ${path}`)
  assert.deepEqual(await getTask(task.id), task)

  assert.equal((await call(asha, 'PATCH', `/api/micro-tasks/${mine.id}`, { done: true })).status, 204)
  assert.equal((await call(asha, 'PATCH', `/api/tasks/${task.id}`, { status: 'review' })).status, 204)
  const adminOnly = await newTask({ micro_tasks: [{ title: 'x', assignee_email: 'ben@example.com' }] })
  assert.equal((await call(asha, 'PATCH', `/api/tasks/${adminOnly.id}`, { status: 'review' })).status, 403)
})

test('the Claude token can read people and plan, add tasks, and nothing else', async () => {
  const task = await newTask()
  assert.equal((await call(token, 'GET', '/api/people')).status, 200)
  assert.equal((await call(token, 'GET', '/api/plan?from=2027-01-01&to=2027-01-31')).status, 200)
  for (const [method, path] of [
    ['GET', '/api/me'], ['GET', '/api/tasks'], ['PATCH', `/api/tasks/${task.id}`], ['DELETE', `/api/tasks/${task.id}`],
    ['POST', `/api/tasks/${task.id}/micro-tasks`], ['PATCH', `/api/micro-tasks/${task.micro_tasks[0].id}`],
    ['DELETE', `/api/micro-tasks/${task.micro_tasks[0].id}`],
  ]) assert.equal((await call(token, method, path, method === 'GET' ? undefined : {})).status, 403, `${method} ${path}`)
})

test('the example request creates the task once, even when sent twice at the same time', async () => {
  const request = { tasks: [{
    external_ref: 'pricing-page-2027-01', title: 'Build the pricing page', description: 'One page.', due_date: '2027-01-08',
    micro_tasks: [{ title: 'Write the page text', assignee_email: 'Asha@example.com', planned_date: '2027-01-04', estimate_hours: 2 }],
  }] }
  const answers = await Promise.all([1, 2].map(() => call(token, 'POST', '/api/tasks', request)))
  const [a, b] = answers.map((r) => r.body.tasks[0])
  assert.equal(a.id, b.id)
  assert.deepEqual([a.created, b.created].sort(), [false, true])
  assert.equal(a.key, `TB-${a.id}`)
  assert.equal(a.url, `https://board.test/tasks/${a.id}`)
  const task = await getTask(a.id)
  assert.equal(task.micro_tasks.length, 1)
  assert.equal(task.status, 'todo')
})

test('one bad row saves nothing and every problem is named', async () => {
  const before = await countTasks()
  const micro = { title: 'ok', assignee_email: 'asha@example.com' }
  const res = await call(token, 'POST', '/api/tasks', { tasks: [
    { title: 'Good', micro_tasks: [micro, { ...micro, assignee_email: 'nobody@example.com' }] },
    { title: ' ', due_date: '2027-02-30', micro_tasks: [{ ...micro, estimate_hours: 25 }, { ...micro, estimate_hours: 0 }, { assignee_email: micro.assignee_email }] },
  ] })
  assert.equal(res.status, 400)
  assert.deepEqual(res.body.error.split('\n'), [
    'tasks[0].micro_tasks[1].assignee_email: no active person with this email',
    'tasks[1].title: must be text and not empty',
    'tasks[1].due_date: must be a real date like 2027-01-08',
    'tasks[1].micro_tasks[0].estimate_hours: must be more than 0 and at most 24',
    'tasks[1].micro_tasks[1].estimate_hours: must be more than 0 and at most 24',
    'tasks[1].micro_tasks[2].title: is required',
  ])
  for (const bad of [{}, [], { tasks: [] }, { tasks: [null] }, { tasks: Array(51).fill({ title: 'x' }) }, { tasks: [{ title: 'x', micro_tasks: Array(51).fill(micro) }] }]) {
    assert.equal((await call(token, 'POST', '/api/tasks', bad)).status, 400)
  }
  assert.equal(await countTasks(), before)
})

test('the largest allowed request is accepted', async () => {
  const micro = { title: 'A fairly ordinary micro task title', assignee_email: 'asha@example.com', planned_date: '2028-01-04', estimate_hours: 2 }
  const res = await call(token, 'POST', '/api/tasks', { tasks: Array(50).fill({ title: 'Big', micro_tasks: Array(50).fill(micro) }) })
  assert.equal(res.status, 201)
  await pool.query(`delete from tasks where title = 'Big'`)
})

test('a task is Done only when every micro task is, and reopens when one is not', async () => {
  const task = await newTask()
  const move = () => call(admin, 'PATCH', `/api/tasks/${task.id}`, { status: 'done' })
  const tick = (i: number, done: boolean) => call(admin, 'PATCH', `/api/micro-tasks/${task.micro_tasks[i].id}`, { done })
  await tick(0, true)
  assert.deepEqual(await move(), { status: 409, body: { error: 'Finish all micro tasks first' }, cookie: '' })
  assert.equal((await getTask(task.id)).status, 'todo')
  await tick(1, true)
  assert.equal((await move()).status, 204)
  await tick(1, false)
  assert.equal((await getTask(task.id)).status, 'in_progress')
  await tick(1, true)
  await move()
  await call(admin, 'POST', `/api/tasks/${task.id}/micro-tasks`, { title: 'More', assignee_email: 'ben@example.com' })
  assert.equal((await getTask(task.id)).status, 'in_progress')
})

test('the plan includes both end days and work with no day, and dates never shift', async () => {
  const task = await newTask()
  const [dated, undated] = task.micro_tasks
  const ids = async (from: string, to: string) => (await call(asha, 'GET', `/api/plan?from=${from}&to=${to}`)).body.map((m: any) => m.id)
  assert.ok((await ids('2027-01-31', '2027-01-31')).includes(dated.id))
  assert.ok(!(await ids('2027-02-01', '2027-02-28')).includes(dated.id))
  assert.ok((await ids('2027-02-01', '2027-02-28')).includes(undated.id))
  assert.equal(dated.planned_date, '2027-01-31')

  await call(admin, 'PATCH', `/api/micro-tasks/${dated.id}`, { planned_date: '2027-02-01', assignee_email: 'ben@example.com' })
  const moved = (await getTask(task.id)).micro_tasks[0]
  assert.deepEqual([moved.planned_date, moved.assignee_name, moved.estimate_hours, moved.title], ['2027-02-01', 'ben', 2, 'Text'])
  for (const query of ['', '?from=2027-01-01', '?from=2027-02-01&to=2027-01-01', '?from=0000-01-01&to=2027-01-01']) {
    assert.equal((await call(admin, 'GET', `/api/plan${query}`)).status, 400)
  }
})

test('deleting a task deletes its micro tasks, and missing things are 404', async () => {
  const task = await newTask()
  assert.equal((await call(admin, 'DELETE', `/api/tasks/${task.id}`)).status, 204)
  assert.equal((await call(admin, 'DELETE', `/api/tasks/${task.id}`)).status, 404)
  assert.equal((await call(admin, 'PATCH', `/api/micro-tasks/${task.micro_tasks[0].id}`, { done: true })).status, 404)
  assert.equal((await call(admin, 'PATCH', '/api/tasks/99999999999', { title: 'x' })).status, 404)
})

test('add-user adds a person, resets a password, and sets them inactive', async () => {
  const run = async (...answers: string[]) => {
    const child = spawn(process.execPath, ['src/add-user.ts'], { env: process.env })
    let output = ''
    child.stdout.on('data', (d) => (output += d))
    child.stdin.end(answers.join('\n') + '\n')
    assert.equal(await new Promise((done) => child.on('close', done)), 0, output)
    return output
  }
  const output = await run('Zoë@Example.com', 'Zoë', 'boss', 'member', 'short', 'first password')
  assert.ok(!output.includes('first password'))
  const first = await login('zoë', 'first password')
  assert.equal(first.status, 200)
  const task = await newTask({ micro_tasks: [{ title: 'x', assignee_email: 'zoë@example.com' }] })

  await run('zoë@example.com', 'password', 'second password')
  assert.equal((await call(first.who, 'GET', '/api/me')).status, 401, 'a reset ends old sessions')
  const second = await login('zoë', 'second password')
  assert.equal((await call(second.who, 'GET', '/api/me')).status, 200)

  await run('zoë@example.com', 'inactive')
  assert.equal((await call(second.who, 'GET', '/api/me')).status, 401)
  assert.equal((await login('zoë', 'second password')).status, 401)
  assert.equal((await getTask(task.id)).micro_tasks[0].assignee_name, 'Zoë')
  assert.ok(!(await call(admin, 'GET', '/api/people')).body.some((p: any) => p.name === 'Zoë'))
})

test('only admins manage people, and a change takes effect at once', async () => {
  const cara = { name: 'Cara', email: 'Cara@example.com', role: 'member', password: 'first password' }
  for (const who of [asha, token]) {
    assert.equal((await call(who, 'GET', '/api/users')).status, 403)
    assert.equal((await call(who, 'POST', '/api/users', cara)).status, 403)
    assert.equal((await call(who, 'PATCH', '/api/users/1', { role: 'admin' })).status, 403)
  }
  const { id } = (await call(admin, 'POST', '/api/users', cara)).body
  assert.equal((await call(admin, 'POST', '/api/users', cara)).status, 409)
  assert.equal((await call(admin, 'POST', '/api/users', { ...cara, email: 'x', password: 'short' })).status, 400)
  const edit = (body: object, who = admin) => call(who, 'PATCH', `/api/users/${id}`, body)
  const first = await login('cara', 'first password')
  assert.equal(first.status, 200)

  assert.equal((await edit({ name: 'Cara B', email: 'cara.b@example.com', role: 'admin' })).status, 204)
  assert.deepEqual((await call(first.who, 'GET', '/api/me')).body, { id, name: 'Cara B', role: 'admin', colour: first.body.colour })
  assert.equal((await login('cara', 'first password')).status, 401)
  assert.equal((await edit({ email: 'asha@example.com' })).status, 409)

  const own = await edit({ password: 'second password' }, first.who)
  assert.equal((await call(first.who, 'GET', '/api/me')).status, 401, 'the old session ends')
  const kept = { cookie: own.cookie.split(';')[0] }
  assert.equal((await call(kept, 'GET', '/api/me')).status, 200, 'the admin who changed it stays logged in')
  assert.equal((await login('cara.b', 'second password')).status, 200)

  assert.equal((await edit({ active: false })).status, 204)
  assert.equal((await call(kept, 'GET', '/api/me')).status, 401)
  const users = (await call(admin, 'GET', '/api/users')).body
  assert.ok(!JSON.stringify(users).includes('$2')) // no password hashes
  assert.equal((await call(admin, 'PATCH', '/api/users/99999', { name: 'x' })).status, 404)
})

test('the last active admin cannot be removed', async () => {
  const { id } = (await call(admin, 'GET', '/api/me')).body
  for (const body of [{ role: 'member' }, { active: false }]) {
    assert.equal((await call(admin, 'PATCH', `/api/users/${id}`, body)).status, 409)
  }
  assert.equal((await call(admin, 'GET', '/api/me')).body.role, 'admin')
})

test('a backup restores everything, only into an empty database, and never saves an empty one', async () => {
  await newTask({ title: 'Zoë’s "task"', due_date: '2027-01-31' })
  const dir = mkdtempSync(join(tmpdir(), 'task-board-backup-'))
  for (let day = 1; day <= 31; day++) writeFileSync(join(dir, `2020-01-${String(day).padStart(2, '0')}.json`), '')
  const file = (await backup(db.url, dir))!
  assert.equal(readdirSync(dir).length, 30)

  await pool.query('create database restored')
  const url = db.url.replace(/taskboard$/, 'restored')
  const restore = () => new Promise((done) =>
    spawn(process.execPath, ['scripts/restore.ts', file], { env: { ...process.env, DATABASE_URL: url } }).on('close', done))
  assert.equal(await restore(), 0)
  assert.equal(await restore(), 1, 'refuses a database with people in it')

  const copy = new pg.Client(url)
  await copy.connect()
  for (const table of ['users', 'tasks', 'micro_tasks']) {
    const all = `select * from ${table} order by id`
    assert.deepEqual((await copy.query(all)).rows, (await pool.query(all)).rows)
  }
  const added = await copy.query(`insert into tasks (title) values ('next') returning id = (select max(id) + 1 from tasks) as ok`)
  assert.ok(added.rows[0].ok)
  await copy.query('truncate tasks, micro_tasks')
  await backup(url, dir) // people but no tasks yet
  await copy.query('truncate users, micro_tasks')
  assert.equal(await restore(), 0)
  await copy.query('truncate users, tasks, micro_tasks')
  await copy.end()
  assert.equal(await backup(url, dir), undefined)
})
