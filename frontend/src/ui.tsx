import { createContext, type FormEvent, type MouseEvent, type ReactNode, useContext, useEffect, useRef, useState } from 'react'
import { api, isLate, type Loaded, type Me, type Micro, type Person } from './api.ts'

export type AppState = {
  me: Me
  people: Person[]
  person: number | null // the person filter, shared by the board and the plan
  setPerson: (id: number | null) => void
  loggedOut: () => void
  /** Loads the people and the logged-in user again, after one of them was changed. */
  refresh: () => void
  /** Saves a change made outside a form. On failure it tells the user, and the screen keeps showing the saved data. */
  save: (method: string, path: string, body: unknown, reload: () => void) => Promise<boolean>
}
export const AppContext = createContext<AppState>(null!)
export const useApp = () => useContext(AppContext)

export const okToLeave = () => !document.querySelector('form[data-dirty]') || confirm('Discard what you typed?')

export function navigate(path: string) {
  if (!okToLeave()) return
  history.pushState(null, '', path)
  dispatchEvent(new PopStateEvent('popstate'))
}

export function Link({ to, ...props }: { to: string } & React.ComponentProps<'a'>) {
  const onClick = (e: MouseEvent) => {
    if (e.ctrlKey || e.metaKey || e.shiftKey) return
    e.preventDefault()
    navigate(to)
  }
  return <a href={to} draggable={false} onClick={onClick} {...props} />
}

export const Avatar = ({ name, colour }: { name: string; colour: string }) => (
  <span className="avatar" style={{ background: colour }} title={name} aria-hidden="true">{name[0].toUpperCase()}</span>
)

export function PersonFilter() {
  const { people, person, setPerson } = useApp()
  return (
    <div className="filter" role="group" aria-label="Show work for">
      <button aria-pressed={person === null} onClick={() => setPerson(null)}>Everyone</button>
      {people.map((p) => (
        <button key={p.id} aria-pressed={person === p.id} onClick={() => setPerson(p.id)}>
          <Avatar {...p} /> {p.name}
        </button>
      ))}
    </div>
  )
}

/** The loading and error states. With older data still on screen, an error shows above it. */
export function LoadState({ loaded }: { loaded: Loaded<unknown> }) {
  if (loaded.error) return <p className="error" role="alert">{loaded.error} <button onClick={loaded.reload}>Try again</button></p>
  return loaded.data ? null : <p className="note" role="status">Loading…</p>
}

export function Tick({ micro, reload }: { micro: Micro; reload: () => void }) {
  const { me, save } = useApp()
  return (
    <input
      type="checkbox"
      aria-label={`${micro.title}: done`}
      checked={!!micro.done_at}
      disabled={me.role !== 'admin' && micro.assignee_id !== me.id}
      onChange={() => save('PATCH', `/micro-tasks/${micro.id}`, { done: !micro.done_at }, reload)}
    />
  )
}

export const Late = ({ micro }: { micro: Micro }) => (isLate(micro) ? <strong className="late">Late</strong> : null)

/** A form that keeps everything typed in it until the save has worked. */
export function Form({ submit, cancel, onSave, children, ...props }: {
  submit: string; cancel?: () => void; onSave: (form: FormData) => Promise<void>; children: ReactNode; className?: string
}) {
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const form = e.currentTarget
    if (saving) return
    setSaving(true)
    setError('')
    try {
      await onSave(new FormData(form))
    } catch (err) {
      const expired = cancel && (err as { status?: number }).status === 401
      setError(expired ? 'You are logged out. Log in again in another tab, then save here.' : (err as Error).message)
    }
    setSaving(false)
  }
  return (
    <form {...props} onSubmit={onSubmit} onInput={(e) => (e.currentTarget.dataset.dirty = 'yes')}>
      {children}
      {error && <p className="error" role="alert">{error}</p>}
      <div className="actions">
        <button className="primary" aria-disabled={saving}>{saving ? 'Please wait…' : submit}</button>
        {cancel && <button type="button" onClick={() => okToLeave() && cancel()}>Cancel</button>}
      </div>
    </form>
  )
}

export function PasswordField({ label, ...props }: { label: string } & React.ComponentProps<'input'>) {
  const [shown, setShown] = useState(false)
  return (
    <>
      <label>{label} <input name="password" type={shown ? 'text' : 'password'} autoCapitalize="none" spellCheck={false} {...props} /></label>
      <label className="check"><input type="checkbox" checked={shown} onChange={() => setShown(!shown)} /> Show password</label>
    </>
  )
}

export const TaskFields = ({ title, description, due_date }: { title?: string; description?: string; due_date?: string | null }) => (
  <>
    <label>Title <input name="task_title" required autoFocus defaultValue={title} /></label>
    <label>Description <textarea name="description" rows={3} defaultValue={description} /></label>
    <label>Due date <input name="due_date" type="date" defaultValue={due_date ?? ''} /></label>
  </>
)
export const readTask = (form: FormData) => ({
  title: form.get('task_title'),
  description: form.get('description'),
  due_date: form.get('due_date') || null,
})

export function MicroFields({ micro, autoFocus }: { micro?: Micro; autoFocus?: boolean }) {
  const { people } = useApp()
  const left = micro && !people.some((p) => p.id === micro.assignee_id)
  return (
    <div className="micro-fields">
      <label>Micro task <input name="title" required autoFocus={autoFocus} defaultValue={micro?.title} /></label>
      <label>Person
        <select name="person" required defaultValue={micro?.assignee_id ?? ''}>
          <option value="">Choose…</option>
          {left && <option value={micro.assignee_id}>{micro.assignee_name} (inactive)</option>}
          {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
      </label>
      <label>Day <input name="day" type="date" defaultValue={micro?.planned_date ?? ''} /></label>
    </div>
  )
}
/** Reads every micro task row in the form. An inactive person has no email here, so they are left out and stay unchanged. */
export const readMicros = (form: FormData, people: Person[]) => {
  const [persons, days] = ['person', 'day'].map((name) => form.getAll(name))
  return form.getAll('title').map((title, i) => ({
    title,
    assignee_email: people.find((p) => p.id === Number(persons[i]))?.email,
    planned_date: days[i] || null,
  }))
}

export function NewTask({ reload }: { reload: () => void }) {
  const { me } = useApp()
  const [open, setOpen] = useState(false)
  if (me.role !== 'admin') return null
  return (
    <>
      <button className="primary new-task" onClick={() => setOpen(true)}>New task</button>
      {open && <NewTaskDialog close={() => setOpen(false)} reload={reload} />}
    </>
  )
}

function NewTaskDialog({ close, reload }: { close: () => void; reload: () => void }) {
  const { people } = useApp()
  const [rows, setRows] = useState([0])
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => dialog.current!.showModal(), [])
  return (
    <dialog ref={dialog} aria-labelledby="new-task" onClose={close} onCancel={(e) => !okToLeave() && e.preventDefault()}>
      <h2 id="new-task">New task</h2>
      <Form submit="Add task" cancel={close} onSave={async (form) => {
        await api('POST', '/tasks', { tasks: [{ ...readTask(form), micro_tasks: readMicros(form, people) }] })
        close()
        reload()
      }}>
        <TaskFields />
        <h3>Micro tasks</h3>
        {rows.map((row) => (
          <div className="micro-row" key={row}>
            <MicroFields autoFocus={row > 0} />
            <button type="button" onClick={() => setRows(rows.filter((r) => r !== row))}>Remove</button>
          </div>
        ))}
        {rows.length < 50 && (
          <button type="button" className="link" onClick={() => setRows([...rows, Math.max(0, ...rows) + 1])}>+ Add micro task</button>
        )}
      </Form>
    </dialog>
  )
}
