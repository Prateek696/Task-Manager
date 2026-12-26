import { readFileSync } from 'node:fs'
import pg from 'pg'

// Keep a date as the text "2027-01-08". A JS Date would shift it between time zones.
pg.types.setTypeParser(pg.types.builtins.DATE, (value) => value)

export const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL })
// Without a listener, a dropped idle connection would crash the app.
pool.on('error', (err) => console.error('Database connection lost:', err.message))

// shortcut: only adds missing tables and columns, add real migrations when a column first changes
export const migrate = () => pool.query(readFileSync(new URL('schema.sql', import.meta.url), 'utf8'))

export async function transaction<T>(run: (db: pg.PoolClient) => Promise<T>): Promise<T> {
  const db = await pool.connect()
  try {
    await db.query('begin')
    const result = await run(db)
    await db.query('commit')
    return result
  } catch (err) {
    await db.query('rollback').catch(() => {})
    throw err
  } finally {
    db.release()
  }
}
