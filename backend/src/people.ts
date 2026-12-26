import bcrypt from 'bcryptjs'
import type pg from 'pg'
import { emailKey } from './validate.ts'

// Dark enough for the white initial on top of them.
const colours = ['#8a4b2a', '#2a5a8f', '#7a3a7a', '#5a641e', '#1f6f6b', '#2f6b3a', '#4b4a9c', '#6b5344']

export const hashPassword = (password: string) => bcrypt.hash(password, 12)

export type NewPerson = { name: string; email: string; role: string; password: string }

export async function addPerson(db: pg.Pool | pg.PoolClient, { name, email, role, password }: NewPerson): Promise<number> {
  const { rows } = await db.query('select count(*)::int as count from users')
  const added = await db.query(
    'insert into users (name, email, password_hash, role, colour) values ($1, $2, $3, $4, $5) returning id',
    [name.trim(), emailKey(email), await hashPassword(password), role, colours[rows[0].count % colours.length]],
  )
  return added.rows[0].id
}
