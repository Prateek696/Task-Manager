import { existsSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import EmbeddedPostgres from 'embedded-postgres'
import { backup } from './backup.ts'

/** Runs a real PostgreSQL from node_modules, for development and tests only. */
export async function startDb(databaseDir: string, port: number, persistent: boolean) {
  const db = new EmbeddedPostgres({
    databaseDir, port, persistent, user: 'postgres', password: 'postgres',
    initdbFlags: ['--encoding=UTF8', '--locale=C'],
    // On Windows a separate I/O worker can outlive the database, and then stopping it never finishes.
    postgresFlags: ['-c', 'io_method=sync'],
    onLog: () => {},
  })
  const isNew = !existsSync(`${databaseDir}/PG_VERSION`)
  if (isNew) await db.initialise()
  await db.start()
  if (isNew) await db.createDatabase('taskboard')
  return { stop: () => db.stop(), url: `postgres://postgres:postgres@localhost:${port}/taskboard` }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { url } = await startDb('.dev-db', 5433, true)
  console.log(`Development database is running at ${url}\nPress Ctrl+C to stop.`)
  const save = () =>
    backup(url, 'backups').then(
      (file) => console.log(file ? `${new Date().toLocaleTimeString()} Backup saved: ${file}` : 'Nothing to back up yet'),
      (err) => console.error('BACKUP FAILED:', err.message),
    )
  await save()
  setInterval(save, 60 * 60 * 1000)
}
