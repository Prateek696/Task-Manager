import { createContext, type DragEvent, type FormEvent, type MouseEvent, type ReactNode, useContext, useEffect, useRef, useState } from 'react'
import { api, isLate, type Loaded, type Me, type Micro, type Person, type Priority, type Sprint, type Task, type TaskType } from './api.ts'

export type AppState = {
  me: Me
  people: Person[]
  sprints: Sprint[]
  reloadSprints: () => void
  person: number | null // the person filter, shared by the board and the plan
  setPerson: (id: number | null) => void
  loggedOut: () => void
  /** Loads the people and the logged-in user again, after one of them was changed. */
  refresh: () => void
  /** Saves a change made outside a form. On failure it tells the user, and the screen keeps showing the saved data. */
  save: (method: string, path: string, body: unknown, reload: () => void, onSaved?: (answer: any) => void) => Promise<boolean>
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

const initials = (name: string) => {
  const words = name.trim().split(/\s+/)
  return (words[0][0] + (words.length > 1 ? words.at(-1)![0] : '')).toUpperCase()
}
export const Avatar = ({ name, colour }: { name: string; colour: string }) => (
  <span className="avatar" style={{ background: colour }} title={name} aria-hidden="true">{initials(name)}</span>
)

const types: Record<TaskType, [mark: string, name: string]> = { task: ['✓', 'Task'], bug: ['●', 'Bug'], story: ['★', 'Story'] }
const priorities: Record<Priority, [mark: string, name: string]> = { high: ['▲', 'High'], medium: ['=', 'Medium'], low: ['▼', 'Low'] }
export const TypeIcon = ({ type }: { type: TaskType }) => (
  <span className={`type ${type}`} role="img" aria-label={types[type][1]} title={types[type][1]}>{types[type][0]}</span>
)
const labelColours = ['#0c66e4', '#1f845a', '#b65c02', '#5e4db2', '#ae4787', '#206a83']
/** The same label always has the same colour. */
const labelColour = (label: string) => labelColours[[...label].reduce((sum, c) => sum + c.codePointAt(0)!, 0) % labelColours.length]
export const Labels = ({ task }: { task: Task }) => task.labels.map((label) => (
  <span key={label} className="chip label" style={{ '--colour': labelColour(label) } as React.CSSProperties}>{label}</span>
))
/** The coloured band at the top of every page. */
export const Hero = ({ title, children }: { title: string; children: ReactNode }) => (
  <div className="hero"><h1>{title}</h1>{children}</div>
)
/** A picture beside a word, which screen readers skip. */
export const Icon = ({ children }: { children: string }) => <span className="icon" aria-hidden="true">{children}</span>
export const PriorityIcon = ({ priority }: { priority: Priority }) => (
  <span className={`priority ${priority}`} title="Priority"><Icon>{priorities[priority][0]}</Icon> {priorities[priority][1]}<span className="hidden"> priority</span></span>
)

/** Where a task is planned: a sprint that is not completed, or the backlog. */
export function SprintSelect({ value, ...props }: { value?: number | null } & Omit<React.ComponentProps<'select'>, 'value'>) {
  const { sprints } = useApp()
  const choices = sprints.filter((s) => s.state !== 'closed' || s.id === value)
  const which = props.onChange ? { value: value ?? '' } : { defaultValue: value ?? '' }
  return (
    <select {...props} {...which}>
      <option value="">Backlog</option>
      {choices.map((s) => <option key={s.id} value={s.id}>{s.name}{s.state === 'closed' && ' (completed)'}</option>)}
    </select>
  )
}

export function PersonFilter() {
  const { people, person, setPerson } = useApp()
  return (
    <div className="filter" role="group" aria-label="Show work for">
      <button aria-pressed={person === null} onClick={() => setPerson(null)}>Everyone</button>
      {people.map((p) => (
        <button key={p.id} aria-pressed={person === p.id} onClick={() => setPerson(p.id)}>
          <Avatar {...p} /> <span className={person === p.id ? '' : 'hidden'}>{p.name}</span>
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

/** A box to write a message in, which empties once it is sent. */
export function WriteBox({ submit, label, send, cancel, autoFocus }: {
  submit: string; label: string; send: (body: string) => Promise<void>; cancel?: () => void; autoFocus?: boolean
}) {
  const [sent, setSent] = useState(0) // a new key empties the box
  const box = useRef<HTMLTextAreaElement>(null)
  return (
    <Form key={sent} submit={submit} cancel={cancel} onSave={async () => {
      const body = box.current!.value
      await send(body)
      if (box.current?.value === body) setSent(sent + 1) // keep what was typed while sending
    }}>
      <textarea ref={box} name="body" rows={2} required maxLength={5000} autoFocus={autoFocus} aria-label={label} placeholder={label} />
    </Form>
  )
}

/** The password is readable from the start: the board's owner asked for no dots. The eye hides it. */
export function PasswordField({ label, ...props }: { label: string } & React.ComponentProps<'input'>) {
  const [shown, setShown] = useState(true)
  return (
    <div className="password">
      <label>{label} <input name="password" type={shown ? 'text' : 'password'} autoCapitalize="none" autoCorrect="off" spellCheck={false} {...props} /></label>
      <button type="button" aria-label={shown ? 'Hide password' : 'Show password'} onClick={() => setShown(!shown)}>
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
          <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z" /><circle cx="12" cy="12" r="3" />
          {!shown && <path d="M4 4l16 16" />}
        </svg>
      </button>
    </div>
  )
}

export const TaskFields = ({ title, description, due_date, type, priority, labels }: Partial<Task>) => (
  <>
    <label>Title <input name="task_title" required autoFocus defaultValue={title} /></label>
    <label>Description <textarea name="description" rows={3} defaultValue={description} /></label>
    <label>Labels, separated by commas <input name="labels" defaultValue={labels?.join(', ')} placeholder="website, urgent" /></label>
    <div className="micro-fields pairs">
      <label>Type
        <select name="type" defaultValue={type ?? 'task'}>{Object.entries(types).map(([key, [, name]]) => <option key={key} value={key}>{name}</option>)}</select>
      </label>
      <label>Priority
        <select name="priority" defaultValue={priority ?? 'medium'}>{Object.entries(priorities).map(([key, [, name]]) => <option key={key} value={key}>{name}</option>)}</select>
      </label>
      <label>Due date <input name="due_date" type="date" defaultValue={due_date ?? ''} /></label>
    </div>
  </>
)
export const readTask = (form: FormData) => ({
  title: form.get('task_title'),
  description: form.get('description'),
  due_date: form.get('due_date') || null,
  type: form.get('type'),
  labels: String(form.get('labels')).split(',').filter((label) => label.trim()),
  priority: form.get('priority'),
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

/** Adds a task with only a title, and stays open for the next one. */
export function QuickAdd({ sprint, reload }: { sprint: number | null; reload: () => void }) {
  const { me } = useApp()
  const [added, setAdded] = useState<number | null>(null) // null when closed; a new key empties the box
  if (me.role !== 'admin') return null
  if (added === null) return <button className="link quick-add" onClick={() => setAdded(0)}>+ Add task</button>
  return (
    <Form key={added} className="quick-form" submit="Add" cancel={() => setAdded(null)} onSave={async (form) => {
      await api('POST', '/tasks', { tasks: [{ title: form.get('quick_title'), sprint_id: sprint }] })
      setAdded(added + 1)
      reload()
    }}>
      <input name="quick_title" required autoFocus aria-label="Title of the new task" placeholder="What needs to be done?" />
    </Form>
  )
}

/** The task that a dragged one would land in front of, or null for the end of the list. */
export function dropBefore(e: DragEvent): number | null {
  const over = (e.target as Element).closest<HTMLElement>('[data-task]')
  if (!over) return null
  const { top, height } = over.getBoundingClientRect()
  if (e.clientY < top + height / 2) return Number(over.dataset.task)
  let next = over.nextElementSibling
  while (next && !next.matches('[data-task]')) next = next.nextElementSibling
  return next ? Number((next as HTMLElement).dataset.task) : null
}

/** `sprint` is the one chosen when the form opens. */
export function NewTask({ reload, sprint }: { reload: () => void; sprint?: number }) {
  const { me } = useApp()
  const [open, setOpen] = useState(false)
  if (me.role !== 'admin') return null
  return (
    <>
      <button className="primary new-task" title="Shortcut: C" data-key="c" onClick={() => setOpen(true)}><Icon>+</Icon> Create</button>
      {open && <NewTaskDialog close={() => setOpen(false)} reload={reload} sprint={sprint} />}
    </>
  )
}

function NewTaskDialog({ close, reload, sprint }: { close: () => void; reload: () => void; sprint?: number }) {
  const { people } = useApp()
  const [rows, setRows] = useState([0])
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => dialog.current!.showModal(), [])
  return (
    <dialog ref={dialog} aria-labelledby="new-task" onClose={close} onCancel={(e) => !okToLeave() && e.preventDefault()}>
      <h2 id="new-task">Create task</h2>
      <Form submit="Create" cancel={close} onSave={async (form) => {
        await api('POST', '/tasks', { tasks: [{ ...readTask(form), sprint_id: Number(form.get('sprint')) || null, micro_tasks: readMicros(form, people) }] })
        close()
        reload()
      }}>
        <TaskFields />
        <label>Sprint <SprintSelect name="sprint" value={sprint} /></label>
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
