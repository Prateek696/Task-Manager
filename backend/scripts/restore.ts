import { readFileSync } from 'node:fs'
import { migrate, pool, transaction } from '../src/db.ts'

try {
  if (!process.argv[2]) throw new Error('Name the backup file, for example: npm run restore backups/2027-01-08.json')
  const data = JSON.parse(readFileSync(process.argv[2], 'utf8'))
  await migrate()
  await transaction(async (db) => {
    const { rows } = await db.query('select count(*)::int as people from users')
    if (rows[0].people) throw new Error('This database already has people in it. Restore only into an empty one.')
    for (const table of ['users', 'tasks', 'micro_tasks']) {
      const { rowCount } = await db.query(
        `insert into ${table} overriding system value select * from json_populate_recordset(null::${table}, $1)`,
        [JSON.stringify(data[table] ?? [])],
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
