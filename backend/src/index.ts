import { app } from './app.ts'
import { migrate } from './db.ts'

// Render sets its own address. APP_URL is needed only for a custom domain there.
process.env.APP_URL ??= process.env.RENDER_EXTERNAL_URL

for (const name of ['DATABASE_URL', 'APP_URL', 'COOKIE_SECRET', 'CLAUDE_API_TOKEN']) {
  if (!process.env[name]) throw new Error(`Set ${name} in the environment. See .env.example.`)
}
for (const name of ['COOKIE_SECRET', 'CLAUDE_API_TOKEN']) {
  if (process.env[name]!.length < 32) throw new Error(`${name} must be a random value of at least 32 characters.`)
}

await migrate()
const port = Number(process.env.PORT ?? 3000)
app.listen(port, (err) => {
  if (err) throw err
  console.log(`Task Board is running on port ${port}`)
})
