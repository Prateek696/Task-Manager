import { createInterface } from 'node:readline'
import { Writable } from 'node:stream'
import bcrypt from 'bcryptjs'
import { migrate, pool } from './db.ts'

// Dark enough for the white initial on top of them.
const colours = ['#8a4b2a', '#2a5a8f', '#7a3a7a', '#5a641e', '#1f6f6b', '#9a3348', '#4b4a9c', '#6b5344']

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
const askPassword = async () => {
  // bcrypt ignores everything after 72 bytes.
  const password = await ask('Password (hidden): ', (v) => (v.length < 10 || Buffer.byteLength(v) > 72) && 'Use 10 to 72 characters.', true)
  return bcrypt.hash(password, 12)
}

try {
  await migrate()
  const email = (await ask('Email: ', (v) => !/^\S+@\S+$/.test(v) && 'Enter an email address.')).toLowerCase()
  const { rows } = await pool.query('select name, active from users where email = $1', [email])
  if (rows[0]) {
    console.log(`${rows[0].name} already exists and is ${rows[0].active ? 'active' : 'inactive'}.`)
    const action = await ask('Change what? (password, inactive, active): ', oneOf('password', 'inactive', 'active'))
    if (action === 'password') await pool.query('update users set password_hash = $2 where email = $1', [email, await askPassword()])
    else await pool.query('update users set active = $2 where email = $1', [email, action === 'active'])
  } else {
    const name = await ask('Name: ', (v) => !v && 'Enter a name.')
    const role = await ask('Role (admin, member): ', oneOf('admin', 'member'))
    const hash = await askPassword()
    const { rows: [{ count }] } = await pool.query('select count(*)::int as count from users')
    await pool.query('insert into users (name, email, password_hash, role, colour) values ($1, $2, $3, $4, $5)', [
      name, email, hash, role, colours[count % colours.length],
    ])
  }
  console.log('Saved.')
} catch (err) {
  console.error((err as Error).message)
  process.exitCode = 1
} finally {
  input.close()
  await pool.end()
}
