import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { type AddressInfo, createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import bcrypt from 'bcryptjs'
import pg from 'pg'
import { backup, tables } from '../scripts/backup.ts'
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

test('a sprint starts once, one at a time, and completing it returns open work to the backlog', async () => {
  const sprint = async (name: string) => (await call(admin, 'POST', '/api/sprints', { name })).body.id
  const [one, two] = [await sprint('Sprint 1'), await sprint('Sprint 2')]
  const edit = (id: number, body: object, who = admin) => call(who, 'PATCH', `/api/sprints/${id}`, body)
  assert.equal((await edit(one, { state: 'active' })).body.error, 'Add a task to this sprint first')
  const open = await newTask({ sprint_id: one, type: 'bug', priority: 'high' })
  assert.deepEqual([open.sprint_id, open.type, open.priority], [one, 'bug', 'high'])
  const done = await newTask({ sprint_id: one, micro_tasks: [] })
  await newTask({ sprint_id: two })
  assert.equal((await call(admin, 'PATCH', `/api/tasks/${done.id}`, { status: 'done' })).status, 204)

  assert.equal((await edit(one, { state: 'closed' })).status, 409)
  assert.equal((await edit(one, { start_date: '2027-01-08', end_date: '2027-01-01' })).status, 400)
  assert.equal((await edit(one, { state: 'active' })).status, 204)
  assert.equal((await edit(two, { state: 'active' })).body.error, 'Complete the running sprint first')
  assert.equal((await call(admin, 'DELETE', `/api/sprints/${one}`)).status, 409)
  assert.equal((await edit(one, { state: 'closed' })).status, 204)
  assert.equal((await getTask(open.id)).sprint_id, null)
  assert.equal((await getTask(done.id)).sprint_id, one)
  assert.equal((await call(admin, 'PATCH', `/api/tasks/${open.id}`, { sprint_id: one })).status, 409)
  assert.equal((await call(admin, 'PATCH', `/api/tasks/${open.id}`, { sprint_id: 999999 })).status, 400)
  const repeat = (sprint_id: number, external_ref: string) => call(token, 'POST', '/api/tasks', { tasks: [{ title: 'Again', external_ref, sprint_id }] })
  assert.equal((await repeat(two, 'again')).status, 201)
  await edit(two, { state: 'active' })
  await edit(two, { state: 'closed' })
  assert.equal((await repeat(two, 'again')).body.tasks[0].created, false)
  assert.equal((await repeat(two, 'new')).status, 409)
  assert.equal((await call(admin, 'DELETE', `/api/sprints/${await sprint('Sprint 3')}`)).status, 204)

  for (const who of [asha, token]) {
    assert.equal((await call(who, 'POST', '/api/sprints', { name: 'x' })).status, 403)
    assert.equal((await edit(one, { name: 'x' }, who)).status, 403)
  }
  assert.equal((await call(asha, 'PATCH', `/api/tasks/${open.id}`, { priority: 'low' })).status, 403)
  assert.equal((await call(admin, 'PATCH', `/api/tasks/${open.id}`, { priority: 'urgent' })).status, 400)
})

test('everyone can comment, only the writer or an admin can delete it, and changes are recorded', async () => {
  const task = await newTask()
  const comment = (who: Who, body: unknown) => call(who, 'POST', `/api/tasks/${task.id}/comments`, { body })
  const mine = (await comment(asha, ' Looks good ')).body.id
  for (const bad of ['', ' ', 5, 'x'.repeat(5001)]) assert.equal((await comment(asha, bad)).status, 400)
  assert.equal((await comment(token, 'x')).status, 403)
  await call(admin, 'PATCH', `/api/tasks/${task.id}`, { status: 'review', priority: 'medium' })
  await call(asha, 'PATCH', `/api/micro-tasks/${task.micro_tasks[0].id}`, { done: true })
  const activity = async () => (await call(ben, 'GET', `/api/tasks/${task.id}/activity`)).body.map((a: any) => [a.kind, a.user_name, a.body])
  assert.deepEqual(await activity(), [
    ['history', 'asha', 'finished "Text"'],
    ['history', 'admin', 'moved it from To do to Review'],
    ['comment', 'asha', 'Looks good'],
    ['history', 'admin', 'created it'],
  ])
  assert.equal((await call(ben, 'DELETE', `/api/comments/${mine}`)).status, 403)
  assert.equal((await call(asha, 'DELETE', `/api/comments/${mine}`)).status, 204)
  const bens = (await comment(ben, 'Mine')).body.id
  assert.equal((await call(admin, 'DELETE', `/api/comments/${bens}`)).status, 204)
  assert.equal((await activity()).length, 3)
})

test('groups: admins manage them, members chat in their own, and @ tells the person', async () => {
  const make = (who: Who, body: object) => call(who, 'POST', '/api/discussions', body)
  const ids = Object.fromEntries((await call(admin, 'GET', '/api/people')).body.map((p: any) => [p.name, p.id]))
  assert.equal((await make(asha, { name: 'Ads' })).status, 403)
  assert.equal((await make(token, { name: 'Ads' })).status, 403)
  for (const bad of [{}, { name: ' ' }, { name: 'x'.repeat(61) }, { name: 'x', topic: 5 }, { name: 'x', members: ['a'] }, { name: 'x', members: 3 }]) assert.equal((await make(admin, bad)).status, 400)
  const { id } = (await make(admin, { name: ' Ads ', topic: 'Brazil', members: [ids.asha] })).body
  const list = async (who: Who, path: string) => (await call(who, 'GET', `/api/${path}`)).body
  assert.deepEqual(await list(asha, 'discussions'), [{ id, name: 'Ads', topic: 'Brazil', members: [ids.asha] }])
  assert.deepEqual(await list(ben, 'discussions'), [], 'others do not see the group')

  await call(ben, 'POST', '/api/updates/seen')
  const post = (who: Who, body: object) => call(who, 'POST', '/api/posts', body)
  for (const body of ['', ' ', 5, 'x'.repeat(5001)]) assert.equal((await post(asha, { body })).status, 400)
  for (const body of [{ discussion_id: 'x' }, { parent_id: 'x' }]) assert.equal((await post(asha, { body: 'x', ...body })).status, 400)
  assert.equal((await post(token, { body: 'x' })).status, 403)
  assert.equal((await call(token, 'GET', '/api/posts')).status, 403)
  assert.equal((await post(ben, { body: 'x', discussion_id: id })).status, 404, 'nor write in it')
  assert.equal((await post(asha, { body: 'x', discussion_id: 999999 })).status, 404)
  const first = (await post(asha, { body: ' Please look, @Ben. ', discussion_id: id })).body.id
  assert.equal((await post(asha, { body: 'x', parent_id: first })).status, 404, 'a reply stays in its group')
  await post(admin, { body: 'Thanks @benny', parent_id: first, discussion_id: id })
  assert.deepEqual(await list(ben, 'posts'), [])
  const unread = async () => (await list(ben, 'updates')).filter((u: any) => u.unread).map((u: any) => [u.kind, u.discussion_name, u.mentioned])
  assert.deepEqual(await unread(), [], 'nor hear about it')

  assert.equal((await call(asha, 'PATCH', `/api/discussions/${id}`, { topic: 'x' })).status, 403)
  assert.equal((await call(admin, 'PATCH', `/api/discussions/${id}`, { members: [ids.asha, ids.ben] })).status, 204)
  assert.deepEqual(await unread(), [['reply', 'Ads', false], ['question', 'Ads', true]])

  const task = await newTask({ discussion_id: id })
  assert.equal(task.discussion_id, id)
  assert.equal((await call(admin, 'POST', '/api/tasks', { tasks: [{ title: 'x', discussion_id: 999999 }] })).status, 400)

  assert.equal((await call(asha, 'DELETE', `/api/posts/${first}`)).status, 403, 'only admins delete')
  const own = (await post(asha, { body: 'Oops', discussion_id: id })).body.id
  assert.equal((await call(asha, 'PATCH', `/api/posts/${own}`, { body: ' Fixed ' })).status, 204)
  const fixed = (await list(ben, 'posts')).find((p: any) => p.id === own)
  assert.ok(fixed.body === 'Fixed' && fixed.edited_at, 'others see the new text and that it was edited')
  assert.equal((await call(asha, 'PATCH', `/api/posts/${own}`, { body: ' ' })).status, 400)
  const byAdmin = (await post(admin, { body: 'From the admin', discussion_id: id })).body.id
  assert.equal((await call(asha, 'PATCH', `/api/posts/${byAdmin}`, { body: 'x' })).status, 403, 'members edit only their own')
  assert.equal((await call(admin, 'DELETE', `/api/posts/${byAdmin}`)).status, 204)
  assert.equal((await call(admin, 'PATCH', `/api/posts/${own}`, { body: 'Fixed by the admin' })).status, 204)
  assert.equal((await call(admin, 'DELETE', `/api/posts/${own}`)).status, 204)
  assert.equal((await call(admin, 'DELETE', `/api/posts/${first}`)).status, 204)
  assert.deepEqual((await list(ben, 'posts')).map((p: any) => [p.body, p.parent_id]), [['Thanks @benny', null]], 'a reply outlives its message')
  const general = (await post(ben, { body: 'Hello all' })).body.id
  assert.equal((await call(asha, 'DELETE', `/api/discussions/${id}/posts`)).status, 403)
  assert.equal((await call(admin, 'DELETE', `/api/discussions/${id}/posts`)).status, 204)
  assert.deepEqual((await list(asha, 'posts')).map((p: any) => p.id), [general], 'clearing one chat leaves the others')

  await post(asha, { body: 'Secret', discussion_id: id })
  assert.equal((await call(asha, 'DELETE', `/api/discussions/${id}`)).status, 403)
  assert.equal((await call(admin, 'DELETE', `/api/discussions/${id}`)).status, 204)
  assert.deepEqual((await list(admin, 'posts')).map((p: any) => p.id), [general], 'its messages go with it')
  assert.equal((await getTask(task.id)).discussion_id, null, 'its tasks stay')
  assert.equal((await call(admin, 'DELETE', '/api/discussions/0/posts')).status, 204)
  assert.deepEqual(await list(admin, 'posts'), [])
})

test('blocked marks, labels, limits and updates follow the rules', async () => {
  const task = await newTask({ labels: [' Web ', 'web', 'Urgent'] })
  assert.deepEqual(task.labels, ['web', 'urgent'])
  const edit = (who: Who, body: object) => call(who, 'PATCH', `/api/tasks/${task.id}`, body)
  for (const labels of [null, 'web', [''], ['a,b'], ['x'.repeat(31)], Array(11).fill('x')]) assert.equal((await edit(admin, { labels })).status, 400)
  assert.equal((await edit(asha, { labels: [] })).status, 403)

  await call(ben, 'POST', '/api/updates/seen')
  assert.equal((await edit(asha, { blocked: ' Waiting for prices ' })).status, 204)
  assert.equal((await getTask(task.id)).blocked, 'Waiting for prices')
  assert.equal((await edit(admin, { blocked: '' })).status, 400)
  const unread = async (who: Who) => (await call(who, 'GET', '/api/updates')).body.filter((u: any) => u.unread).map((u: any) => [u.task_id, u.user_name, u.body])
  assert.deepEqual(await unread(ben), [[task.id, 'asha', 'marked it as blocked: Waiting for prices']])
  assert.ok(!(await unread(asha)).some(([, name]: string[]) => name === 'asha'), 'nobody is told about their own changes')
  assert.deepEqual(await unread(admin), [], 'an admin without work in the task is not told')
  await call(ben, 'POST', '/api/updates/seen')
  assert.deepEqual(await unread(ben), [])

  for (const m of task.micro_tasks) await call(admin, 'PATCH', `/api/micro-tasks/${m.id}`, { done: true })
  assert.equal((await edit(admin, { status: 'done' })).status, 204)
  assert.equal((await getTask(task.id)).blocked, null)

  const limit = (who: Who, status: string, max: unknown) => call(who, 'PUT', `/api/limits/${status}`, { max })
  assert.equal((await limit(asha, 'review', 2)).status, 403)
  assert.equal((await limit(admin, 'done', 2)).status, 404)
  for (const bad of [0, 1.5, 100, '3', undefined]) assert.equal((await limit(admin, 'review', bad)).status, 400)
  await limit(admin, 'review', 2)
  await limit(admin, 'review', 3)
  assert.deepEqual((await call(asha, 'GET', '/api/limits')).body, { review: 3 })
  await limit(admin, 'review', null)
  await limit(admin, 'in_progress', 4)
  assert.deepEqual((await call(asha, 'GET', '/api/limits')).body, { in_progress: 4 })
})

test('tasks keep the order people give them', async () => {
  const [a, b, c] = [await newTask({ title: 'A' }), await newTask({ title: 'B' }), await newTask({ title: 'C' })]
  const mine = [a.id, b.id, c.id]
  const order = async () => (await call(admin, 'GET', '/api/tasks')).body.filter((t: any) => mine.includes(t.id)).map((t: any) => t.title).join('')
  const put = async (task: any, before_id: unknown, who = admin) => (await call(who, 'PATCH', `/api/tasks/${task.id}`, { before_id })).status
  assert.equal(await order(), 'ABC')
  assert.equal(await put(c, a.id), 204)
  assert.equal(await order(), 'CAB')
  assert.equal(await put(c, null, asha), 204)
  assert.equal(await order(), 'ABC')
  assert.equal(await put(b, b.id), 204)
  assert.equal(await order(), 'ABC')
  // Swapping two tasks into the same gap many times must not run out of room.
  for (let i = 0; i < 80; i++) await put(i % 2 ? a : b, c.id)
  assert.equal(await order(), 'BAC')
  const first = (await call(admin, 'GET', '/api/tasks')).body[0]
  await put(c, first.id)
  assert.equal((await call(admin, 'GET', '/api/tasks')).body[0].id, c.id)
  await newTask({ title: 'D' })
  assert.equal((await call(admin, 'GET', '/api/tasks')).body.at(-1).title, 'D')
  assert.equal(await put(a, 999999), 409)
  assert.equal(await put(a, 'x'), 400)
  const bens = await newTask({ micro_tasks: [{ title: 'x', assignee_email: 'ben@example.com' }] })
  assert.equal(await put(bens, a.id, asha), 403)
})

test('the last active admin cannot be removed', async () => {
  const { id } = (await call(admin, 'GET', '/api/me')).body
  for (const body of [{ role: 'member' }, { active: false }]) {
    assert.equal((await call(admin, 'PATCH', `/api/users/${id}`, body)).status, 409)
  }
  assert.equal((await call(admin, 'GET', '/api/me')).body.role, 'admin')
})

test('projects and files follow the rules', async () => {
  assert.equal((await call(asha, 'POST', '/api/projects', { name: 'Mine' })).status, 403)
  assert.equal((await call(admin, 'POST', '/api/projects', { name: ' ' })).status, 400)
  const { id } = (await call(admin, 'POST', '/api/projects', { name: 'Quick', description: 'Ads' })).body
  const other = (await call(admin, 'POST', '/api/projects', { name: 'Other' })).body.id
  assert.equal((await call(admin, 'PATCH', `/api/projects/${id}`, { name: 'Quick Transfer' })).status, 204)
  const mine = (await call(asha, 'GET', '/api/projects')).body.find((p: any) => p.id === id)
  assert.deepEqual([mine.name, mine.description], ['Quick Transfer', 'Ads'])

  const task = await newTask({ project_id: id, status: 'review' })
  assert.deepEqual([task.project_id, task.status], [id, 'review'])
  const post = (extra: object) => call(admin, 'POST', '/api/tasks', { tasks: [{ title: 'X', ...extra }] })
  assert.equal((await post({ project_id: 99999 })).status, 400)
  assert.equal((await post({ status: 'done', micro_tasks: [{ title: 'a', assignee_email: 'asha@example.com' }] })).status, 409)
  assert.equal((await post({ status: 'done' })).status, 201)
  assert.equal((await call(admin, 'PATCH', `/api/tasks/${task.id}`, { project_id: other })).status, 204)
  assert.equal((await call(asha, 'PATCH', `/api/tasks/${task.id}`, { project_id: id })).status, 403)

  const upload = (who: Who, name: string, body: Buffer | string, project = other) => fetch(`${base}/api/files?project=${project}`, {
    method: 'POST', headers: { ...who, 'content-type': 'application/octet-stream', 'x-file-name': encodeURIComponent(name) }, body: body as string,
  })
  const page = '<script>alert(1)</script>\u0000'
  const saved = await upload(asha, 'नोट.html', page)
  assert.equal(saved.status, 201)
  const file = (await saved.json() as any).id
  const got = await fetch(`${base}/api/files/${file}`, { headers: ben })
  assert.equal(await got.text(), page)
  assert.equal(got.headers.get('content-type'), 'application/octet-stream')
  assert.match(got.headers.get('content-disposition')!, /^attachment/)
  assert.equal((await upload(asha, '../x', 'a')).status, 400)
  assert.equal((await upload(asha, 'x.txt', '')).status, 400)
  assert.equal((await upload(asha, 'x.txt', 'a', 99999)).status, 400)
  assert.equal((await upload(asha, 'big.bin', Buffer.alloc(5 * 1024 * 1024 + 1))).status, 413)
  assert.equal((await fetch(`${base}/api/files/${file}`)).status, 401)
  assert.equal((await call(ben, 'DELETE', `/api/files/${file}`)).status, 403)

  assert.equal((await call(admin, 'DELETE', `/api/projects/${other}`)).status, 204)
  assert.equal((await getTask(task.id)).project_id, null, 'its tasks stay')
  assert.equal((await call(asha, 'GET', '/api/files')).body.find((f: any) => f.id === file).project_id, null, 'its files stay')
  const second = (await (await upload(asha, 'b.txt', 'b', id)).json() as any).id
  assert.equal((await call(asha, 'DELETE', `/api/files/${second}`)).status, 204)
})

test('a view-only admin sees everything and changes nothing', async () => {
  const person = { name: 'Vera', email: 'vera@example.com', role: 'viewer', password: PASSWORD }
  const { id } = (await call(admin, 'POST', '/api/users', person)).body
  const vera = (await login('vera')).who
  const task = await newTask()
  const group = (await call(admin, 'POST', '/api/discussions', { name: 'Private', members: [] })).body.id
  const said = (await call(admin, 'POST', '/api/posts', { body: 'Hi', discussion_id: group })).body.id

  for (const path of ['me', 'people', 'users', 'tasks', `tasks/${task.id}/activity`, 'posts', 'discussions', 'updates', 'limits', 'sprints', 'projects', 'files', 'plan?from=2027-01-01&to=2027-01-31']) {
    assert.equal((await call(vera, 'GET', `/api/${path}`)).status, 200, path)
  }
  assert.ok((await call(vera, 'GET', '/api/posts')).body.some((p: any) => p.id === said), 'also groups they are not in')

  // Every address that writes, read from the code itself, so that a new one is covered too.
  const source = readFileSync(new URL('../src/app.ts', import.meta.url), 'utf8')
  const writes = [...source.matchAll(/^api\.(post|put|patch|delete)\('([^']+)'/gm)].filter(([, , path]) => !['/login', '/logout', '/updates/seen'].includes(path))
  assert.ok(writes.length > 20)
  for (const [, method, path] of writes) {
    const url = '/api' + path.replace(':id', '1').replace(':status', 'todo')
    assert.equal((await call(vera, method.toUpperCase(), url, {})).status, 403, `${method} ${path}`)
  }
  assert.equal((await call(vera, 'POST', '/api/updates/seen')).status, 204, 'their own read mark is no change to the board')

  const give = { title: 'x', assignee_email: 'vera@example.com' }
  assert.equal((await call(admin, 'POST', `/api/tasks/${task.id}/micro-tasks`, give)).status, 400, 'they get no work')
  assert.equal((await call(admin, 'PATCH', `/api/users/${id}`, { role: 'boss' })).status, 400)
  assert.equal((await call(admin, 'PATCH', `/api/users/${id}`, { role: 'admin' })).status, 204)
  assert.equal((await call(vera, 'PATCH', `/api/posts/${said}`, { body: 'Now an admin' })).status, 204, 'admin rights work at once')
  await call(admin, 'DELETE', `/api/discussions/${group}`)
  await call(admin, 'DELETE', `/api/tasks/${task.id}`)
  await pool.query('delete from history where user_id = $1', [id])
  await pool.query('delete from users where id = $1', [id])
})

test('a backup restores everything, only into an empty database, and never saves an empty one', async () => {
  const { id: sprint_id } = (await call(admin, 'POST', '/api/sprints', { name: 'Saved' })).body
  const saved = await newTask({ title: 'Zoë’s "task"', due_date: '2027-01-31', sprint_id, type: 'story', labels: ['a b', 'c'] })
  await call(admin, 'POST', `/api/tasks/${saved.id}/comments`, { body: 'Keep me' })
  const discussion_id = (await call(admin, 'POST', '/api/discussions', { name: 'Kept', topic: 'Safe' })).body.id
  const { id: parent_id } = (await call(asha, 'POST', '/api/posts', { body: 'Help', discussion_id })).body
  await call(ben, 'POST', '/api/posts', { body: 'Here', parent_id, discussion_id })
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
  for (const table of tables) {
    const all = `select * from ${table} order by id`
    assert.deepEqual((await copy.query(all)).rows, (await pool.query(all)).rows)
  }
  const added = await copy.query(`insert into tasks (title) values ('next') returning id = (select max(id) + 1 from tasks) as ok`)
  assert.ok(added.rows[0].ok)
  await copy.query('truncate tasks, micro_tasks, sprints, comments, history, column_limits, discussions, posts, projects, files')
  await backup(url, dir) // people but no tasks yet
  await copy.query('truncate users, tasks, micro_tasks, comments, history, discussions, posts, projects, files')
  assert.equal(await restore(), 0)

  // A backup from before types, priorities and sprints existed.
  await copy.query('truncate users, tasks, micro_tasks, comments, history, discussions, posts, projects, files')
  const users = (await pool.query('select * from users')).rows
  writeFileSync(file, JSON.stringify({ users, tasks: [{ id: 7, title: 'Old', description: '', status: 'review', due_date: null, created_at: '2026-12-25', updated_at: '2026-12-25' }], micro_tasks: null }))
  assert.equal(await restore(), 0)
  assert.deepEqual((await copy.query('select id, status, type, priority from tasks')).rows, [{ id: 7, status: 'review', type: 'task', priority: 'medium' }])
  await copy.query('truncate users, tasks, micro_tasks, comments, history, discussions, posts, projects, files')
  await copy.end()
  assert.equal(await backup(url, dir), undefined)
})
