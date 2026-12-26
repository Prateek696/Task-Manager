import { type ReactNode, useCallback, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { api, type Me, type Person, type Sprint, today, type Update, useLoad } from './api.ts'
import { Backlog } from './Backlog.tsx'
import { Board } from './Board.tsx'
import { Discussion } from './Discussion.tsx'
import { People } from './People.tsx'
import { Plan, type PlanView } from './Plan.tsx'
import { Summary } from './Summary.tsx'
import { Updates } from './Updates.tsx'
import { AppContext, Avatar, Form, Icon, Link, LoadState, okToLeave, PasswordField } from './ui.tsx'
import './style.css'

document.documentElement.dataset.theme = localStorage.getItem('theme') ?? 'light'

function ThemeButton() {
  const [theme, setTheme] = useState(document.documentElement.dataset.theme)
  const other = theme === 'dark' ? 'light' : 'dark'
  return (
    <button className="link" onClick={() => {
      document.documentElement.dataset.theme = other
      localStorage.setItem('theme', other)
      setTheme(other)
    }}>{other === 'dark' ? 'Dark' : 'Light'}<span className="hidden"> colours</span></button>
  )
}

function App() {
  const [me, setMe] = useState<Me | null>()
  const [error, setError] = useState<string>()
  const findMe = useCallback(() => {
    setError(undefined)
    api<Me>('GET', '/me').then(setMe, (err) => (err.status === 401 ? setMe(null) : setError(err.message)))
  }, [])
  useEffect(findMe, [findMe])
  const loggedOut = useCallback(() => setMe(null), [])

  if (me) return <LoggedIn key={me.id} me={me} loggedOut={loggedOut} findMe={findMe} />
  if (me === null) return <Login onLogin={setMe} />
  return <LoadState loaded={{ error, reload: findMe }} />
}

function Login({ onLogin }: { onLogin: (me: Me) => void }) {
  return (
    <main className="login">
      <section className="welcome-side">
        <h1><img src="/logo.svg" alt="" /> <span>Task<b>Board</b></span></h1>
        <p>See who does what, and when</p>
        <div className="picture" aria-hidden="true">
          <div className="todo"><i /><i /><i /></div><div className="in_progress"><i /><i /></div><div className="done"><i>✓</i><i>✓</i><i>✓</i></div>
        </div>
      </section>
      <div className="login-form">
        <h2>Welcome back</h2>
        <p>Log in with the email and password you were given.</p>
        <Form submit="Log in" onSave={async (form) => onLogin(await api<Me>('POST', '/login', Object.fromEntries(form)))}>
          <label>Email <input name="email" type="email" autoComplete="username" required autoFocus /></label>
          <PasswordField label="Password" autoComplete="current-password" required />
        </Form>
        <p>Can't log in? Ask your admin.</p>
      </div>
    </main>
  )
}

const icons: Record<string, string> = { summary: '📊', backlog: '📝', tasks: '📋', plan: '📅', discussion: '💬', updates: '🔔', people: '👥' }

function LoggedIn({ me, loggedOut, findMe }: { me: Me; loggedOut: () => void; findMe: () => void }) {
  const [path, setPath] = useState(location.pathname)
  const [person, setPerson] = useState<number | null>(null)
  const [plan, setPlan] = useState<PlanView>({ view: 'week', day: today() })
  const [notice, setNotice] = useState('')
  const people = useLoad<Person[]>('/people', loggedOut)
  const updates = useLoad<Update[]>('/updates', loggedOut)
  const unread = updates.data?.filter((u) => u.unread).length ?? 0
  const sprints = useLoad<Sprint[]>('/sprints', loggedOut)

  useEffect(() => {
    const onMove = () => setPath(location.pathname)
    const onClose = (e: BeforeUnloadEvent) => document.querySelector('form[data-dirty]') && e.preventDefault()
    // / goes to the search box and C creates a task, unless someone is typing.
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || (e.target as Element).closest('input, textarea, select, dialog')) return
      if (e.key !== '/' && e.key.toLowerCase() !== 'c') return
      e.preventDefault()
      if (e.key === '/') document.querySelector<HTMLElement>('[type=search]')?.focus()
      else document.querySelector<HTMLElement>('[data-key=c]')?.click()
    }
    addEventListener('keydown', onKey)
    addEventListener('popstate', onMove)
    addEventListener('beforeunload', onClose)
    return () => {
      removeEventListener('keydown', onKey)
      removeEventListener('popstate', onMove)
      removeEventListener('beforeunload', onClose)
    }
  }, [])

  async function save(method: string, url: string, body: unknown, reload: () => void, onSaved?: (answer: any) => void) {
    setNotice('')
    try {
      const answer = await api(method, url, body)
      onSaved?.(answer)
    } catch (err) {
      const expired = (err as { status?: number }).status === 401
      // Loading again would show the login page and lose what is typed in an open form.
      if (expired && document.querySelector('form[data-dirty]')) {
        setNotice('You are logged out. Log in again in another tab, then continue here.')
        return false
      }
      setNotice((err as Error).message)
      reload()
      return false
    }
    reload()
    return true
  }
  const logOut = () => okToLeave() && api('POST', '/logout').then(loggedOut, (err) => setNotice(err.message))

  const [, page, id] = path.match(/^\/(\w*)(?:\/(\d+))?$/) ?? []
  const openId = Number(id) || null
  const pages: Record<string, [name: string, screen: ReactNode]> = {
    summary: ['Dashboard', <Summary />],
    backlog: ['Backlog', <Backlog openId={openId} />],
    tasks: ['Board', <Board openId={openId} />],
    plan: ['Plan', <Plan plan={plan} setPlan={setPlan} />],
    discussion: ['Discussion', <Discussion />],
    updates: ['Updates', <Updates loaded={updates} />],
    ...(me.role === 'admin' && { people: ['People', <People />] }),
  }
  const current = page && Object.hasOwn(pages, page) ? page : 'tasks'
  const refresh = () => {
    people.reload()
    findMe()
  }
  return (
    <AppContext value={{ me, people: people.data ?? [], sprints: sprints.data ?? [], reloadSprints: sprints.reload, person, setPerson, loggedOut, refresh, save }}>
      <header>
        <img className="logo" src="/logo.svg" alt="" />
        <strong className="name">Task<b>Board</b></strong>
        <span className="who"><Avatar {...me} /> {me.name}{me.role === 'admin' && ' (admin)'}</span>
        <ThemeButton />
        <button className="link" onClick={logOut}>Log out</button>
      </header>
      {notice && <p className="error notice" role="alert">{notice} <button onClick={() => setNotice('')}>Dismiss</button></p>}
      <div className="shell">
        <nav>
          {Object.entries(pages).map(([key, [name]]) => (
            <Link key={key} to={key === 'tasks' ? '/' : `/${key}`} aria-current={key === current ? 'page' : undefined}>
              <Icon>{icons[key]}</Icon> {name}{key === 'updates' && unread > 0 && <> <span className="badge">{unread}<span className="hidden"> new</span></span></>}
            </Link>
          ))}
        </nav>
        {people.data && sprints.data ? pages[current][1] : <LoadState loaded={people.data ? sprints : people} />}
      </div>
    </AppContext>
  )
}

createRoot(document.getElementById('root')!).render(<App />)
