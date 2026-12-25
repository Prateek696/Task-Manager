import { useCallback, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { api, type Me, type Person, today, useLoad } from './api.ts'
import { Board } from './Board.tsx'
import { People } from './People.tsx'
import { Plan, type PlanView } from './Plan.tsx'
import { AppContext, Avatar, Form, Link, LoadState, okToLeave } from './ui.tsx'
import './style.css'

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
      <div>
        <h1>Task board</h1>
        <p>Log in with the email and password you were given.</p>
        <Form submit="Log in" onSave={async (form) => onLogin(await api<Me>('POST', '/login', Object.fromEntries(form)))}>
          <label>Email <input name="email" type="email" autoComplete="username" required autoFocus /></label>
          <label>Password <input name="password" type="password" autoComplete="current-password" required /></label>
        </Form>
        <p>Can't log in? Ask your admin.</p>
      </div>
    </main>
  )
}

function LoggedIn({ me, loggedOut, findMe }: { me: Me; loggedOut: () => void; findMe: () => void }) {
  const [path, setPath] = useState(location.pathname)
  const [person, setPerson] = useState<number | null>(null)
  const [plan, setPlan] = useState<PlanView>({ view: 'week', day: today() })
  const [notice, setNotice] = useState('')
  const people = useLoad<Person[]>('/people', loggedOut)

  useEffect(() => {
    const onMove = () => setPath(location.pathname)
    const onClose = (e: BeforeUnloadEvent) => document.querySelector('form[data-dirty]') && e.preventDefault()
    addEventListener('popstate', onMove)
    addEventListener('beforeunload', onClose)
    return () => {
      removeEventListener('popstate', onMove)
      removeEventListener('beforeunload', onClose)
    }
  }, [])

  async function save(method: string, url: string, body: unknown, reload: () => void) {
    setNotice('')
    try {
      await api(method, url, body)
      return true
    } catch (err) {
      setNotice((err as Error).message)
      return false
    } finally {
      reload()
    }
  }
  const logOut = () => okToLeave() && api('POST', '/logout').then(loggedOut, (err) => setNotice(err.message))

  const onPlan = path === '/plan'
  const onPeople = path === '/people' && me.role === 'admin'
  const refresh = () => {
    people.reload()
    findMe()
  }
  return (
    <AppContext value={{ me, people: people.data ?? [], person, setPerson, loggedOut, refresh, save }}>
      <header>
        <strong>Task board</strong>
        <nav>
          <Link to="/" aria-current={onPlan || onPeople ? undefined : 'page'}>Board</Link>
          <Link to="/plan" aria-current={onPlan ? 'page' : undefined}>Plan</Link>
          {me.role === 'admin' && <Link to="/people" aria-current={onPeople ? 'page' : undefined}>People</Link>}
        </nav>
        <span className="who"><Avatar {...me} /> {me.name}{me.role === 'admin' && ' (admin)'}</span>
        <button className="link" onClick={logOut}>Log out</button>
      </header>
      {notice && <p className="error notice" role="alert">{notice} <button onClick={() => setNotice('')}>Dismiss</button></p>}
      {!people.data ? <LoadState loaded={people} />
        : onPeople ? <People />
        : onPlan ? <Plan plan={plan} setPlan={setPlan} />
        : <Board openId={Number(path.match(/^\/tasks\/(\d+)$/)?.[1]) || null} />}
    </AppContext>
  )
}

createRoot(document.getElementById('root')!).render(<App />)
