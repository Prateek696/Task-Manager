import { createContext, type DragEvent, type FormEvent, type MouseEvent, type ReactNode, useContext, useEffect, useRef, useState } from 'react'
import { api, isLate, type Loaded, type Me, type Micro, type Person, type Priority, type Project, shortDay, type Sprint, type Status, today, type Task, type TaskType } from './api.ts'

export type AppState = {
  me: Me
  people: Person[]
  sprints: Sprint[]
  reloadSprints: () => void
  search: string // typed in the top bar, used by the board
  tasks: Loaded<Task[]>
  projects: Loaded<Project[]>
  project: Project | null // the one being looked at, or null for all of them
  setProject: (id: number | null) => void
  starred: number[]
  star: (id: number) => void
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
export const roleNames: Record<Me['role'], string> = { admin: 'Admin', member: 'Member', viewer: 'View-only Admin' }
/** A view-only admin cannot be given work. */
export const canWork = (p: Person) => p.role !== 'viewer'

export const Avatar = ({ name, colour }: { name: string; colour: string }) => (
  <span className="avatar" style={{ background: colour }} title={name} aria-hidden="true">{initials(name)}</span>
)

const types: Record<TaskType, [mark: string, name: string]> = { task: ['✓', 'Task'], bug: ['●', 'Bug'], story: ['★', 'Story'] }
const priorities: Record<Priority, [mark: string, name: string]> = { high: ['▲', 'High'], medium: ['=', 'Medium'], low: ['▼', 'Low'] }
export const TypeIcon = ({ type }: { type: TaskType }) => (
  <span className={`type ${type}`} role="img" aria-label={types[type][1]} title={types[type][1]}>{types[type][0]}</span>
)
// Windows has no flag emojis, so these are small drawings.
const flags: Record<string, ReactNode> = {
  brazil: <><path fill="#1f9d4b" d="M0 0h20v14H0z" /><path fill="#ffd93b" d="m10 1.5 8 5.5-8 5.5L2 7z" /><circle cx="10" cy="7" r="3" fill="#1b3f8f" /></>,
  angola: <><path fill="#cc2936" d="M0 0h20v7H0z" /><path fill="#111" d="M0 7h20v7H0z" /><circle cx="10" cy="7" r="2.2" fill="#f7d13a" /></>,
  bangladesh: <><path fill="#0b6b4f" d="M0 0h20v14H0z" /><circle cx="9" cy="7" r="4" fill="#e8364f" /></>,
  nepal: <><path fill="#fff" d="M0 0h20v14H0z" /><path fill="#dc2440" stroke="#1c3f94" d="m5 1 8 5.5H8l5 6.5H5z" /></>,
  mozambique: <><path fill="#0a8f5a" d="M0 0h20v5H0z" /><path fill="#fff" d="M0 4.3h20v5.4H0z" /><path fill="#111" d="M0 5h20v4H0z" /><path fill="#f7d13a" d="M0 9.7h20V14H0z" /><path fill="#d3263c" d="m0 0 8 7-8 7z" /></>,
  'south africa': <><path fill="#e0402f" d="M0 0h20v5H0z" /><path fill="#1c3f94" d="M0 9h20v5H0z" /><path fill="none" stroke="#fff" strokeWidth="5" d="m0-1 9 8-9 8M9 7h11" /><path fill="none" stroke="#0a8f5a" strokeWidth="3" d="m0-1 9 8-9 8M9 7h11" /><path fill="#111" d="m0 3 5 4-5 4z" /></>,
  india: <><path fill="#ff9b3d" d="M0 0h20v5H0z" /><path fill="#fff" d="M0 4.7h20v4.6H0z" /><path fill="#1f9d4b" d="M0 9.3h20V14H0z" /><circle cx="10" cy="7" r="1.6" fill="none" stroke="#1b3f8f" /></>,
}
const namedLabels: Record<string, string> = { marketing: '#6b3fc4', editing: '#6b3fc4', production: '#0c66e4', content: '#0c66e4', review: '#b65c02', 'ad campaign': '#1f845a', design: '#ae3f9c' }
const labelColours = ['#0c66e4', '#1f845a', '#b65c02', '#5e4db2', '#ae4787', '#206a83']
/** The same label always has the same colour. */
export const labelColour = (label: string) => flags[label] ? 'var(--medium)' : namedLabels[label] ?? labelColours[[...label].reduce((sum, c) => sum + c.codePointAt(0)!, 0) % labelColours.length]
export const Labels = ({ task }: { task: Task }) => task.labels.map((label) => (
  <span key={label} className="chip label" style={{ '--colour': labelColour(label) } as React.CSSProperties}>
    {flags[label] ? <svg className="flag" viewBox="0 0 20 14" aria-hidden="true">{flags[label]}</svg> : <Icon>layers</Icon>} {label}
  </span>
))
const Progress = ({ label, done, total }: { label: string; done: number; total: number }) => (
  <div className="hero-progress">
    <span title="Finished tasks out of all tasks">{label} <Icon>info</Icon></span>
    <div><strong>{total ? Math.floor((done / total) * 100) : 0}%</strong><progress max={total || 1} value={done} aria-label={label} /></div>
  </div>
)
/** The band at the top of every page. */
export const Hero = ({ title, icon, done = 0, total = 0, children }: { title: string; icon: string; done?: number; total?: number; children: ReactNode }) => (
  <div className="hero">
    <span className="tile"><Icon>{icon}</Icon></span>
    <div className="grow"><h1>{title}</h1>{children}</div>
    {total > 0 && <Progress label="Tasks done" done={done} total={total} />}
  </div>
)
export const Tile = ({ project }: { project: Pick<Project, 'name' | 'colour'> }) => (
  <span className="tile" style={{ '--colour': project.colour } as React.CSSProperties} aria-hidden="true">{projectCode(project.name)}</span>
)

/** The top of the board, list, timeline, updates and files of a project. */
export function ProjectTop({ current, reload }: { current: string; reload?: () => void }) {
  const { people, project, tasks, starred, star } = useApp()
  const mine = tasks.data?.filter((t) => !project || t.project_id === project.id) ?? []
  const isStarred = project !== null && starred.includes(project.id)
  return (
    <>
      <div className="hero">
        {project ? <Tile project={project} /> : <span className="tile"><Icon>grid</Icon></span>}
        <div className="grow">
          <h1>{project?.name ?? 'All projects'} {project && (
            <button className="star" aria-pressed={isStarred} aria-label="Star" title="Show this project first in the menu" onClick={() => star(project.id)}><Icon>star</Icon></button>
          )}</h1>
          <p>{project ? project.description : 'Every task on the board'}</p>
        </div>
        <Progress label="Project Progress" done={mine.filter((t) => t.status === 'done').length} total={mine.length} />
      </div>
      <div className="tab-row">
        <div className="tabs" role="group" aria-label="Views">
          {[['Board', 'columns', '/'], ['List', 'list', '/backlog'], ['Timeline', 'calendar', '/plan'], ['Updates', 'pulse', '/updates'], ['Files', 'file', '/files']].map(([name, icon, to]) => (
            <Link key={name} to={to} aria-current={name === current ? 'page' : undefined}><Icon>{icon}</Icon> {name}</Link>
          ))}
        </div>
        <span className="faces" title={people.map((p) => p.name).join(', ')}>
          {people.slice(0, 3).map((p) => <Avatar key={p.id} {...p} />)}
          {people.length > 3 && <span className="avatar more">+{people.length - 3}</span>}
        </span>
        <NewTask reload={reload} more />
      </div>
    </>
  )
}

/** A button that opens a small list, which closes when the focus leaves it or something in it is chosen. */
export const Menu = ({ label, face, className = '', children }: { label: string; face: ReactNode; className?: string; children: ReactNode }) => (
  <details className={`menu ${className}`} onBlur={(e) => !e.currentTarget.contains(e.relatedTarget) && (e.currentTarget.open = false)}
    onKeyDown={(e) => e.key === 'Escape' && (e.currentTarget.open = false)}
    onClick={(e) => (e.target as Element).closest('a') && (e.currentTarget.open = false)}>
    <summary aria-label={label}>{face}</summary>
    <div>{children}</div>
  </details>
)
/** A dropdown with a picture in front. */
export const Pick = ({ icon, label, ...props }: { icon: string; label: string } & React.ComponentProps<'select'>) => (
  <span className="pick"><Icon>{icon}</Icon><select aria-label={label} {...props} /></span>
)
/** The three pictures on the right that change the view. */
export const ViewSwitch = ({ current }: { current: string }) => (
  <div className="switch" role="group" aria-label="Change the view">
    {[['Board', 'columns', '/'], ['List', 'list', '/backlog'], ['Timeline', 'calendar', '/plan']].map(([name, icon, to]) => (
      <Link key={name} to={to} aria-label={name} title={name} aria-current={name === current ? 'page' : undefined}><Icon>{icon}</Icon></Link>
    ))}
  </div>
)
const circle = 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z'
/** Two letters: QT for Quick Transfer, MK for Marketing. */
const projectCode = (name: string) => (/\s/.test(name) ? initials(name) : (name[0] + (name.slice(1).replace(/[aeiou]/gi, '')[1] ?? name[1] ?? '')).toUpperCase())
const drawings: Record<string, string> = {
  home: 'M3 11l9-8 9 8v9a1 1 0 0 1-1 1h-5v-7H9v7H4a1 1 0 0 1-1-1z',
  info: `${circle}M12 11v5M12 8h.01`,
  grid: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z',
  columns: 'M4 4h6v16H4zM14 4h6v16h-6z',
  folder: 'M3 6h6l2 3h10v11H3z',
  file: 'M6 3h8l5 5v13H6zM14 3v5h5M9 13h6M9 17h6',
  pulse: 'M2 12h4l3-8 5 16 3-8h5',
  star: 'M12 3l2.7 5.8 6.3.8-4.6 4.4 1.2 6.3L12 17.200l-5.600 3.100 1.200-6.300L3 9.600l6.300-.800z',
  filter: 'M3 5h18l-7 8v6l-4 2v-8z',
  tag: 'M3 11V4h7l11 11-7 7zM7.500 8h.01',
  layers: 'M12 3l9 5-9 5-9-5zM3 12l9 5 9-5M3 16l9 5 9-5',
  check: 'M5 12l5 5 9-10',
  down: 'M6 9l6 6 6-6',
  search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM20 20l-4-4',
  board: 'M4 4h6v16H4zM14 4h6v10h-6z',
  list: 'M8 6h13M8 12h13M8 18h13M3.5 6h.01M3.5 12h.01M3.5 18h.01',
  calendar: 'M4 5h16v16H4zM4 10h16M8 3v4M16 3v4',
  chat: 'M4 4h16v12H9l-5 5z',
  bell: 'M6 16v-6a6 6 0 0 1 12 0v6l2 2H4zM10 21h4',
  people: 'M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM2 21v-1a6 6 0 0 1 6-6h2a6 6 0 0 1 6 6v1M16 3.5a4 4 0 0 1 0 7M18 14.5a6 6 0 0 1 4 5.5v1',
  person: 'M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21a8 8 0 0 1 16 0',
  clock: `${circle}M12 7v5l3 2`,
  blocked: `${circle}M5.6 5.6l12.8 12.8`,
  edit: 'M4 20h4L19 9l-4-4L4 16z',
  inbox: 'M4 13l3-9h10l3 9v7H4zM4 13h5l1 3h4l1-3h5',
  warning: 'M12 4L2.5 20h19zM12 10v4M12 17h.01',
  dots: 'M12 5h.01M12 12h.01M12 19h.01',
  flag: 'M5 21V4h13l-3 4 3 4H5',
  todo: circle,
  in_progress: `${circle}|M10 8.5l5.5 3.5-5.5 3.5z`,
  review: `${circle}M12 7v5l3 2`,
  done: `${circle}|M8 12l3 3 5-6`,
}
/** A line drawing by its name, or a sign such as + as it is. Screen readers skip it. */
export const Icon = ({ children }: { children: string }) => (
  <span className="icon" aria-hidden="true">{drawings[children] ? <svg viewBox="0 0 24 24">{drawings[children].split('|').map((d) => <path key={d} d={d} />)}</svg> : children}</span>
)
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
  const { me, people, person, setPerson } = useApp()
  return (
    <Pick icon="person" label="Show work for" value={person ?? ''} onChange={(e) => setPerson(Number(e.target.value) || null)}>
      <option value="">Assignee</option>
      {people.map((p) => <option key={p.id} value={p.id}>{p.name}{p.id === me.id && ' (me)'}</option>)}
    </Pick>
  )
}

export function ProjectSelect({ value, ...props }: { value?: number | null } & Omit<React.ComponentProps<'select'>, 'value'>) {
  const { projects } = useApp()
  return (
    <select {...props} {...(props.onChange ? { value: value ?? '' } : { defaultValue: value ?? '' })}>
      <option value="">No project</option>
      {projects.data?.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
    </select>
  )
}

const byDate = (a: string | null, b: string | null) => (a ?? '9').localeCompare(b ?? '9') // no date goes last
export type Work = { micro: Micro; task: Task }
/** The open micro tasks of one person, the earliest first. */
export const myOpenWork = (tasks: Task[], me: number): Work[] =>
  tasks.flatMap((task) => task.micro_tasks.filter((m) => !m.done_at && m.assignee_id === me).map((micro) => ({ micro, task })))
    .sort((a, b) => byDate(a.micro.planned_date, b.micro.planned_date))
export function MyWorkList({ work }: { work: Work[] }) {
  const { tasks } = useApp()
  return (
    <ul className="micros">
      {work.map(({ micro, task }) => (
        <li key={micro.id}>
          <Tick micro={micro} reload={tasks.reload} />
          <div className="grow">{micro.title}<small><Link to={`/tasks/${task.id}`}>TB-{task.id} {task.title}</Link></small></div>
          <span className={isLate(micro) ? 'late' : ''}>{isLate(micro) && 'Late, '}{micro.planned_date === null ? 'No date' : micro.planned_date === today() ? 'Today' : shortDay(micro.planned_date)}</span>
        </li>
      ))}
    </ul>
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
      disabled={me.role === 'viewer' || (me.role !== 'admin' && micro.assignee_id !== me.id)}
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

/** A box to write a message in, which empties once it is sent. With `chat`, Enter sends and typing @ lists those people. */
export function WriteBox({ submit, label, send, cancel, autoFocus, chat, text }: {
  submit: string; label: string; send: (body: string) => Promise<void>; cancel?: () => void; autoFocus?: boolean; chat?: Person[]; text?: string
}) {
  const [typed, setTyped] = useState<string | null>(null) // what follows the @ before the cursor
  const found = typed === null ? [] : (chat ?? []).filter((p) => p.name.toLowerCase().startsWith(typed.toLowerCase()))
  const look = () => {
    const { value, selectionStart } = box.current!
    setTyped(value.slice(0, selectionStart).match(/(?:^|\s)@([^@\n]*)$/)?.[1] ?? null)
  }
  const insert = (text: string, replace = 0) => {
    const { selectionStart: end } = box.current!
    box.current!.setRangeText(text, end - replace, end, 'end')
    box.current!.focus()
    box.current!.form!.dataset.dirty = 'yes'
    setTyped(null)
  }
  const mention = (name: string) => insert(`@${name} `, typed!.length + 1)
  const [sent, setSent] = useState(0) // a new key empties the box
  const box = useRef<HTMLTextAreaElement>(null)
  return (
    <Form key={sent} submit={submit} cancel={cancel} onSave={async () => {
      const body = box.current!.value
      await send(body)
      if (box.current?.value === body) setSent(sent + 1) // keep what was typed while sending
    }}>
      <textarea ref={box} name="body" rows={2} required maxLength={5000} defaultValue={text} autoFocus={autoFocus || (!!chat && sent > 0)} aria-label={label} placeholder={label}
        {...(chat && { onInput: look, onClick: look, onKeyDown: (e: React.KeyboardEvent) => {
          // While a word is being composed, for example in Hindi, Enter belongs to the keyboard.
          if (e.nativeEvent.isComposing || e.shiftKey || (e.key !== 'Enter' && !(e.key === 'Escape' && found.length))) return
          e.preventDefault()
          if (e.key === 'Escape') setTyped(null)
          else if (found.length) mention(found[0].name)
          else box.current!.form!.requestSubmit()
        } })} />
      {found.length > 0 && (
        <div className="mentions" role="group" aria-label="Mention a person">
          {found.map((p) => <button key={p.id} type="button" onClick={() => mention(p.name)}><Avatar {...p} /> {p.name}</button>)}
        </div>
      )}
      {chat && (
        <div className="emojis" role="group" aria-label="Quick add">
          <button type="button" aria-label="Mention someone" title="Mention someone" onClick={() => {
            insert(/(^|\s)$/.test(box.current!.value.slice(0, box.current!.selectionStart)) ? '@' : ' @')
            setTyped('')
          }}>@</button>
          {['👍', '🙏', '🎉', '✅', '🔥', '😊'].map((emoji) => <button key={emoji} type="button" aria-label={`Add ${emoji}`} onClick={() => insert(emoji)}>{emoji}</button>)}
        </div>
      )}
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
  const workers = people.filter(canWork)
  const left = micro && !workers.some((p) => p.id === micro.assignee_id)
  return (
    <div className="micro-fields">
      <label>Micro task <input name="title" required autoFocus={autoFocus} defaultValue={micro?.title} /></label>
      <label>Person
        <select name="person" required defaultValue={micro?.assignee_id ?? ''}>
          <option value="">Choose…</option>
          {left && <option value={micro.assignee_id}>{micro.assignee_name} ({people.some((p) => p.id === micro.assignee_id) ? 'view only' : 'inactive'})</option>}
          {workers.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
      </label>
      <label>Day <input name="day" type="date" defaultValue={micro?.planned_date ?? ''} /></label>
    </div>
  )
}
/** Reads every micro task row in the form. A person who cannot get work has no email here, so they are left out and stay unchanged. */
export const readMicros = (form: FormData, people: Person[]) => {
  const [persons, days] = ['person', 'day'].map((name) => form.getAll(name))
  return form.getAll('title').map((title, i) => ({
    title,
    assignee_email: people.find((p) => canWork(p) && p.id === Number(persons[i]))?.email,
    planned_date: days[i] || null,
  }))
}

/** Adds a task with only a title, and stays open for the next one. */
export function QuickAdd({ sprint, reload }: { sprint: number | null; reload: () => void }) {
  const { me, project } = useApp()
  const [added, setAdded] = useState<number | null>(null) // null when closed; a new key empties the box
  if (me.role !== 'admin') return null
  if (added === null) return <button className="link quick-add" onClick={() => setAdded(0)}>+ Add task</button>
  return (
    <Form key={added} className="quick-form" submit="Add" cancel={() => setAdded(null)} onSave={async (form) => {
      await api('POST', '/tasks', { tasks: [{ title: form.get('quick_title'), sprint_id: sprint, project_id: project?.id ?? null }] })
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

export function NewTask({ reload, more }: { reload?: () => void; more?: boolean }) {
  const { me } = useApp()
  const [open, setOpen] = useState(false)
  if (me.role !== 'admin') return null
  return (
    <>
      <button className="primary new-task" title="Shortcut: C" data-key="c" onClick={() => setOpen(true)}><Icon>+</Icon> Add Task</button>
      {more && (
        <Menu className="more-tasks" label="More to add" face={<Icon>down</Icon>}>
          <Link to="/projects">New project</Link>
          <Link to="/backlog">New sprint</Link>
        </Menu>
      )}
      {open && <NewTaskDialog close={() => setOpen(false)} reload={reload} />}
    </>
  )
}

/** `status` is the column the task starts in. */
export function NewTaskDialog({ close, reload, status = 'todo' }: { close: () => void; reload?: () => void; status?: Status }) {
  const { people, project, sprints, tasks } = useApp()
  const sprint = sprints.find((s) => s.state === 'active')?.id
  const [rows, setRows] = useState(status === 'done' ? [] : [0]) // finished work has no open micro tasks
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => dialog.current!.showModal(), [])
  return (
    <dialog ref={dialog} aria-labelledby="new-task" onClose={close} onCancel={(e) => !okToLeave() && e.preventDefault()}>
      <h2 id="new-task">Add task</h2>
      <Form submit="Create" cancel={close} onSave={async (form) => {
        await api('POST', '/tasks', { tasks: [{
          ...readTask(form), status, project_id: Number(form.get('project')) || null, sprint_id: Number(form.get('sprint')) || null, micro_tasks: readMicros(form, people),
        }] })
        tasks.reload()
        close()
        reload?.()
      }}>
        <TaskFields />
        <div className="micro-fields pairs">
          <label>Project <ProjectSelect name="project" value={project?.id} /></label>
          <label>Sprint <SprintSelect name="sprint" value={sprint} /></label>
        </div>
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
