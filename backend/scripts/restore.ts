import { readFileSync } from 'node:fs'
import pg from 'pg'
import { tables } from './backup.ts'
import { migrate, pool, transaction } from '../src/db.ts'

try {
  if (!process.argv[2]) throw new Error('Name the backup file, for example: npm run restore backups/2027-01-08.json')
  const text = readFileSync(process.argv[2], 'utf8')
  const data = JSON.parse(text)
  await migrate()
  await transaction(async (db) => {
    const { rows } = await db.query('select count(*)::int as people from users')
    if (rows[0].people) throw new Error('This database already has people in it. Restore only into an empty one.')
    // The file's own text, because JavaScript would round the long numbers that keep the task order.
    const raw = async (table: string) => (await db.query('select ($1::json -> $2)::text as rows', [text, table])).rows[0].rows
    for (const table of tables) {
      const saved = data[table] ?? []
      // Only the columns in the file, so a backup from before a column existed gets that column's default.
      const columns = Object.keys(saved[0] ?? { id: 0 }).map((name) => pg.escapeIdentifier(name)).join(', ')
      const { rowCount } = await db.query(
        `insert into ${table} (${columns}) overriding system value select ${columns} from json_populate_recordset(null::${table}, $1::json)`,
        [saved.length ? await raw(table) : '[]'],
      )
      await db.query(`select setval(pg_get_serial_sequence('${table}', 'id'), (select max(id) from ${table}))`)
      console.log(`${table}: ${rowCount} restored`)
    }
  })
} catch (err) {
  console.error((err as Error).message)
  process.exitCode = 1
} finally {
  await pool.end()
}
