import { type ReactNode, useCallback, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { api, type Me, type Person, type Sprint, today, type Update, useLoad, type Project, type Task } from './api.ts'
import { Backlog } from './Backlog.tsx'
import { Board } from './Board.tsx'
import { Discussion } from './Discussion.tsx'
import { People } from './People.tsx'
import { Files, MyTasks, ProjectDialog, Projects } from './Projects.tsx'
import { Plan, type PlanView } from './Plan.tsx'
import { Summary } from './Summary.tsx'
import { Updates } from './Updates.tsx'
import { navigate, AppContext, Avatar, Form, Icon, Link, LoadState, Menu, okToLeave, PasswordField, myOpenWork, Tile } from './ui.tsx'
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

const icons: Record<string, string> = { summary: 'home', tasks: 'grid', mine: 'done', projects: 'folder', people: 'people', updates: 'bell' }

function read<T>(key: string, empty: T): T {
  try {
    return JSON.parse(localStorage.getItem(key)!) ?? empty
  } catch {
    return empty
  }
}

function LoggedIn({ me, loggedOut, findMe }: { me: Me; loggedOut: () => void; findMe: () => void }) {
  const [path, setPath] = useState(location.pathname)
  const [person, setPerson] = useState<number | null>(null)
  const [plan, setPlan] = useState<PlanView>({ view: 'week', day: today() })
  const [notice, setNotice] = useState('')
  const [search, setSearch] = useState('')
  const people = useLoad<Person[]>('/people', loggedOut)
  const updates = useLoad<Update[]>('/updates', loggedOut)
  const unread = updates.data?.filter((u) => u.unread).length ?? 0
  const sprints = useLoad<Sprint[]>('/sprints', loggedOut)
  const tasks = useLoad<Task[]>('/tasks', loggedOut)
  const projects = useLoad<Project[]>('/projects', loggedOut)
  // 0 is all projects. A project that was deleted, or none chosen yet, falls back to the first one.
  const [chosen, setChosen] = useState<number | null>(() => read('project', null))
  const project = chosen === 0 ? null : projects.data?.find((p) => p.id === chosen) ?? projects.data?.[0] ?? null
  const setProject = (id: number | null) => {
    setChosen(id ?? 0)
    localStorage.setItem('project', String(id ?? 0))
  }
  const [starred, setStarred] = useState<number[]>(() => read('starred', []))
  const star = (id: number) => {
    const next = starred.includes(id) ? starred.filter((s) => s !== id) : [...starred, id]
    setStarred(next)
    localStorage.setItem('starred', JSON.stringify(next))
  }
  const [adding, setAdding] = useState(false)
  // Another page may have changed the tasks.
  const { reload: reloadTasks } = tasks
  useEffect(() => void reloadTasks(), [reloadTasks, path])

  useEffect(() => {
    const onMove = () => setPath(location.pathname)
    const onClose = (e: BeforeUnloadEvent) => document.querySelector('form[data-dirty]') && e.preventDefault()
    // / goes to the search box and C creates a task, unless someone is typing.
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        return document.querySelector<HTMLElement>('[type=search]')?.focus()
      }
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
    summary: ['Home', <Summary />],
    tasks: ['Boards', <Board openId={openId} />],
    backlog: ['List', <Backlog openId={openId} />],
    plan: ['Timeline', <Plan plan={plan} setPlan={setPlan} />],
    files: ['Files', <Files />],
    mine: ['My Tasks', <MyTasks />],
    projects: ['Projects', <Projects />],
    discussion: ['Discussion', <Discussion />],
    ...(me.role === 'admin' && { people: ['Team', <People />] }),
    updates: ['Updates', <Updates loaded={updates} />],
  }
  const current = page && Object.hasOwn(pages, page) ? page : 'tasks'
  const inProject = ['tasks', 'backlog', 'plan', 'files'].includes(current)
  const myCount = myOpenWork(tasks.data ?? [], me.id).length
  const order = (id: number) => (starred.includes(id) ? 0 : 1)
  const refresh = () => {
    people.reload()
    findMe()
  }
  return (
    <AppContext value={{ me, people: people.data ?? [], sprints: sprints.data ?? [], reloadSprints: sprints.reload, tasks, projects, project, setProject, starred, star, search, person, setPerson, loggedOut, refresh, save }}>
      {notice && <p className="error notice" role="alert">{notice} <button onClick={() => setNotice('')}>Dismiss</button></p>}
      <div className="app">
        <header>
          <Link to="/summary" className="crumb" aria-label="Dashboard"><img className="logo" src="/logo.svg" alt="" /><Icon>home</Icon></Link>
          {inProject ? <><Link to="/projects">Projects</Link> <span aria-hidden="true">›</span> <strong>{project?.name ?? 'All projects'}</strong></> : <strong>{pages[current][0]}</strong>}
          <span className="search">
            <Icon>search</Icon>
            <input type="search" placeholder="Search anything..." aria-label="Search tasks" value={search} onChange={(e) => {
              setSearch(e.target.value)
              if (current !== 'tasks') navigate('/')
            }} />
            <kbd aria-hidden="true">Ctrl K</kbd>
          </span>
          <Link to="/updates" className="bell" aria-label={`Updates, ${unread} new`}><Icon>bell</Icon>{unread > 0 && <i />}</Link>
          <Menu label="Your account" face={<><Avatar name={me.name.trim()[0]} colour="#0c66e4" /><Icon>down</Icon></>}>
            <strong>{me.name}</strong>
            <small>{me.role === 'admin' ? 'Admin' : 'Member'}</small>
            <Link to="/discussion">Discussion</Link>
            <ThemeButton />
            <button className="link" onClick={logOut}>Log out</button>
          </Menu>
        </header>
        <div className="side">
        <Link to="/summary" className="brand"><img className="logo" src="/logo.svg" alt="" /> <strong className="name">Task<b>Board</b></strong></Link>
        <nav>
          {Object.entries(pages).filter(([key]) => icons[key]).map(([key, [name]]) => (
            <Link key={key} to={key === 'tasks' ? '/' : `/${key}`} aria-current={key === current || (key === 'tasks' && inProject) ? 'page' : undefined}>
              <Icon>{icons[key]}</Icon> {name}
              {key === 'mine' && myCount > 0 && <> <span className="badge">{myCount}<span className="hidden"> to do</span></span></>}
              {key === 'updates' && unread > 0 && <> <span className="new-dot"><span className="hidden">{unread} new</span></span></>}
            </Link>
          ))}
        </nav>
        <div className="side-top"><h2>Projects</h2>{me.role === 'admin' && <button aria-label="Add a project" title="Add a project" onClick={() => setAdding(true)}>+</button>}</div>
        <div className="side-projects" role="group" aria-label="Choose a project">
          {projects.data?.toSorted((a, b) => order(a.id) - order(b.id)).map((p) => (
            <button key={p.id} aria-pressed={project?.id === p.id} onClick={() => {
              setProject(p.id)
              if (!inProject) navigate('/')
            }}><Tile project={p} /> {p.name}</button>
          ))}
        </div>
        {adding && <ProjectDialog close={() => setAdding(false)} />}
        </div>
        <div className="content">{people.data && sprints.data && projects.data ? pages[current][1] : <LoadState loaded={!people.data ? people : !sprints.data ? sprints : projects} />}</div>
      </div>
    </AppContext>
  )
}

createRoot(document.getElementById('root')!).render(<App />)
