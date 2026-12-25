import { mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import pg from 'pg'

/** Saves all data to one file per day and keeps the newest 30. For the local database only: Render makes its own backups. */
export async function backup(url: string, dir: string) {
  const db = new pg.Client(url)
  await db.connect()
  try {
    // One query, so all three tables are from the same moment.
    const { rows } = await db.query(`select (select count(*)::int from users) as people, json_build_object(
      'users', (select json_agg(t) from users t),
      'tasks', (select json_agg(t) from tasks t),
      'micro_tasks', (select json_agg(t) from micro_tasks t))::text as data`)
    if (!rows[0].people) return // a new, empty database must not replace a good backup
    mkdirSync(dir, { recursive: true })
    const file = join(dir, `${new Date().toLocaleDateString('sv-SE')}.json`)
    writeFileSync(`${file}.tmp`, rows[0].data)
    renameSync(`${file}.tmp`, file) // a crash while writing cannot damage the last good file
    const old = readdirSync(dir).filter((name) => /^\d{4}-\d\d-\d\d\.json$/.test(name)).sort().slice(0, -30)
    for (const name of old) rmSync(join(dir, name))
    return file
  } finally {
    await db.end()
  }
}
