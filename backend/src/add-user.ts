import { createInterface } from 'node:readline'
import { Writable } from 'node:stream'
import { migrate, pool } from './db.ts'
import { addPerson, hashPassword } from './people.ts'
import { passwordProblem } from './validate.ts'

let hidden = false
const output = new Writable({
  write(chunk, _encoding, done) {
    if (!hidden) process.stdout.write(chunk)
    done()
  },
})
const input = createInterface({ input: process.stdin, output, terminal: process.stdin.isTTY })
const lines = input[Symbol.asyncIterator]()

async function ask(question: string, problem: (answer: string) => string | false, secret = false): Promise<string> {
  while (true) {
    process.stdout.write(question)
    hidden = secret
    const { value, done } = await lines.next()
    hidden = false
    if (secret) process.stdout.write('\n')
    if (done) throw new Error('Stopped before the end. Nothing was saved.')
    const answer = secret ? value : value.trim()
    const wrong = problem(answer)
    if (!wrong) return answer
    console.log(wrong)
  }
}
const oneOf = (...options: string[]) => (v: string) => !options.includes(v) && `Type one of: ${options.join(', ')}`
const askPassword = () => ask('Password (hidden): ', (v) => passwordProblem(v) && 'Use 10 to 72 characters.', true)

try {
  await migrate()
  const email = (await ask('Email: ', (v) => !/^\S+@\S+$/.test(v) && 'Enter an email address.')).toLowerCase()
  const { rows } = await pool.query('select name, active from users where email = $1', [email])
  if (rows[0]) {
    console.log(`${rows[0].name} already exists and is ${rows[0].active ? 'active' : 'inactive'}.`)
    const action = await ask('Change what? (password, inactive, active): ', oneOf('password', 'inactive', 'active'))
    if (action === 'password') await pool.query('update users set password_hash = $2 where email = $1', [email, await hashPassword(await askPassword())])
    else await pool.query('update users set active = $2 where email = $1', [email, action === 'active'])
  } else {
    const name = await ask('Name: ', (v) => !v && 'Enter a name.')
    const role = await ask('Role (admin, member, viewer): ', oneOf('admin', 'member', 'viewer'))
    await addPerson(pool, { name, email, role, password: await askPassword() })
  }
  console.log('Saved.')
} catch (err) {
  console.error((err as Error).message)
  process.exitCode = 1
} finally {
  input.close()
  await pool.end()
}
