import { useEffect, useRef, useState } from 'react'
import { type Activity, api, count, type Loaded, type Micro, moment, shortDay, type Sprint, type Status, type Task, today, useLoad, weekdayDay } from './api.ts'
import { Avatar, canWork, dropBefore, Form, Icon, labelColour, Late, Link, Labels, LoadState, MicroFields, navigate, NewTaskDialog, okToLeave, PersonFilter, PriorityIcon, readMicros, readTask, SprintSelect, TaskFields, Tick, TypeIcon, useApp, WriteBox, Pick, ProjectSelect, ProjectTop, ViewSwitch } from './ui.tsx'

export const columns: [Status, string][] = [['todo', 'To Do'], ['in_progress', 'In Progress'], ['review', 'Review'], ['done', 'Done']]

const emptyHints: Record<Status, string> = {
  todo: 'New tasks start here', in_progress: 'Move a task here when work starts', review: 'Move a task here when it needs checking', done: 'Finished tasks go here',
}

export const doneCount = (task: Task) => task.micro_tasks.filter((m) => m.done_at).length

function useCanMove() {
  const { me } = useApp()
  return (task: Task) => me.role === 'admin' || (me.role === 'member' && task.micro_tasks.some((m) => m.assignee_id === me.id))
}

export function Board({ openId }: { openId: number | null }) {
  const { me, search, person, project, sprints, tasks: loaded, loggedOut, save } = useApp()
  const limits = useLoad<Partial<Record<Status, number>>>('/limits', loggedOut)
  const [quick, setQuick] = useState({ show: '', label: '' })
  const [adding, setAdding] = useState<Status | null>(null) // the column that gets a new task
  const canMove = useCanMove()
  const [all, setAll] = useState(false)
  const active = sprints.find((s) => s.state === 'active')
  const closed = new Set(sprints.filter((s) => s.state === 'closed').map((s) => s.id))
  // Without a running sprint the board shows everything, except what was finished in an earlier sprint.
  const current = (t: Task) => (active ? t.sprint_id === active.id : !(t.status === 'done' && closed.has(t.sprint_id!)))
  const matches = (text: string) => text.toLowerCase().includes(search.trim().toLowerCase())
  // A search looks through every project and sprint.
  const inView = loaded.data?.filter((t) => search.trim() || ((all || current(t)) && (!project || t.project_id === project.id))) ?? []
  const labels = [...new Set(inView.flatMap((t) => t.labels))].sort()
  const tasks = loaded.data && inView.filter((t) => (quick.show !== 'overdue' || isOverdue(t)) && (quick.show !== 'blocked' || t.blocked) && (quick.show !== 'high' || t.priority === 'high')
    && (!labels.includes(quick.label) || t.labels.includes(quick.label)) && (person === null || t.micro_tasks.some((m) => m.assignee_id === person))
    && [`TB-${t.id}`, t.title, ...t.labels, ...t.micro_tasks.map((m) => m.title)].some(matches))
  const open = loaded.data?.find((t) => t.id === openId)
  const [drop, setDrop] = useState<number | null>(null) // the card that a dragged one would land in front of
  const move = (id: number, body: { status?: Status; before_id: number | null }) => save('PATCH', `/tasks/${id}`, body, loaded.reload)
  return (
    <main>
      <ProjectTop current="Board" />
      <div className="toolbar" role="group" aria-label="Filters">
        <Pick icon="filter" label="Which tasks" value={quick.show} onChange={(e) => setQuick((q) => ({ ...q, show: e.target.value }))}>
          <option value="">All Tasks</option><option value="overdue">Overdue</option><option value="blocked">Blocked</option><option value="high">High priority</option>
        </Pick>
        <PersonFilter />
        <Pick icon="tag" label="Label" value={labels.includes(quick.label) ? quick.label : ''} onChange={(e) => setQuick((q) => ({ ...q, label: e.target.value }))}>
          <option value="">Label</option>
          {labels.map((label) => <option key={label}>{label}</option>)}
        </Pick>
        {sprints.some((s) => s.state !== 'planned') && (
          <div className="views" role="group" aria-label="Which sprint">
            <button aria-pressed={!all} onClick={() => setAll(false)}>{active ? active.name : 'Current'}</button>
            <button aria-pressed={all} onClick={() => setAll(true)}>All work</button>
          </div>
        )}
        {active && !all && loaded.data && <SprintProgress sprint={active} tasks={inView} />}
        <ViewSwitch current="Board" />
      </div>
      <LoadState loaded={loaded} />
      {loaded.data?.length === 0 && (
        <section className="welcome" aria-label="Getting started">
          <h2>Welcome, {me.name}</h2>
          {me.role === 'admin' ? (
            <ol>
              <li>Click <strong>Add Task</strong> and write what needs to be done.</li>
              <li>Split it into micro tasks and choose a person for each.</li>
              <li>Move the card to the right as the work goes on.</li>
            </ol>
          ) : <p>There are no tasks yet. They show here as soon as an admin adds them.</p>}
        </section>
      )}
      {tasks && (
        <div className="board">
          <div className="columns">
            {columns.map(([status, name]) => {
              const cards = tasks.filter((t) => t.status === status)
              const max = limits.data?.[status]
              const total = inView.filter((t) => t.status === status).length // the filters do not change a limit
              const over = max !== undefined && total > max
              return (
                <section key={status} aria-label={name} className={`column ${status}${over ? ' over' : ''}`} onDragLeave={() => setDrop(null)} onDragOver={(e) => {
                  e.preventDefault()
                  setDrop(dropBefore(e))
                }} onDrop={(e) => {
                  e.preventDefault()
                  setDrop(null)
                  const before_id = dropBefore(e)
                  const task = tasks.find((t) => String(t.id) === e.dataTransfer.getData('text/plain'))
                  if (task && canMove(task) && before_id !== task.id) move(task.id, { before_id, ...(task.status !== status && { status }) })
                }}>
                  <div className="column-top">
                    <h2><Icon>{status}</Icon> {name}</h2>
                    <Limit name={name} count={max === undefined ? cards.length : total} max={max} set={me.role === 'admin' && limits.data && status !== 'done'
                      ? (value) => save('PUT', `/limits/${status}`, { max: value }, limits.reload) : undefined} />
                    {me.role === 'admin' && <button className="add" aria-label={`Add a task to ${name}`} title="Add a task" onClick={() => setAdding(status)}>+</button>}
                  </div>
                  {over && <p className="late">Too many tasks here. Finish some first.</p>}
                  {cards.map((t) => <Card key={t.id} task={t} open={t.id === openId} draggable={canMove(t)} drop={t.id === drop} setDone={canMove(t) ? (done) => save('PATCH', `/tasks/${t.id}`, { status: done ? 'done' : 'in_progress' }, loaded.reload) : undefined} />)}
                  {!cards.length && <p className="note">{total ? 'No tasks match' : emptyHints[status]}</p>}
                </section>
              )
            })}
          </div>
          <OpenTask id={openId} task={open} reload={loaded.reload} first={loaded.data?.[0]?.id} back="/" />
        </div>
      )}
      {adding && <NewTaskDialog status={adding} close={() => setAdding(null)} />}
    </main>
  )
}

function SprintProgress({ sprint, tasks }: { sprint: Sprint; tasks: Task[] }) {
  const done = tasks.filter((t) => t.status === 'done').length
  const left = sprint.end_date && Math.round((Date.parse(sprint.end_date) - Date.parse(today())) / 86_400_000)
  return (
      <p className="note">
        {sprint.start_date && sprint.end_date && `${shortDay(sprint.start_date)} to ${shortDay(sprint.end_date)}, `}
        {done} of {count(tasks.length, 'task')} done
        {typeof left === 'number' && <>, {left > 0 ? `${count(left, 'day')} left` : left === 0 ? 'ends today' : <strong>{count(-left, 'day')} over</strong>}</>}
      </p>
  )
}

const isOverdue = (t: Task) => t.status !== 'done' && t.due_date !== null && t.due_date < today()

/** The number of tasks in a column. Admins click it to set how many it should have at most, going over only warns. */
function Limit({ name, count, max, set }: { name: string; count: number; max?: number; set?: (max: number | null) => void }) {
  const [editing, setEditing] = useState(false)
  const text = max === undefined ? count : `${count} of ${max}`
  if (!set) return <span className="count">{text}</span>
  if (!editing) return <button className="count" aria-label={`${text} tasks. Set the limit for ${name}`} title="Set a limit" onClick={() => setEditing(true)}>{text}</button>
  return (
    <input type="number" min={1} max={99} autoFocus defaultValue={max} placeholder="None" aria-label={`Most tasks in ${name}`}
      onKeyDown={(e) => {
        if (e.key === 'Escape') e.currentTarget.value = String(max ?? '')
        if (e.key === 'Enter' || e.key === 'Escape') e.currentTarget.blur()
      }}
      onBlur={(e) => {
        const value = e.target.value ? Number(e.target.value) : null
        setEditing(false)
        if (value !== (max ?? null)) set(value)
      }} />
  )
}

/** The panel for the task in the address, if there is one. */
export function OpenTask({ id, task, ...props }: { id: number | null; task?: Task; first?: number; reload: () => void; back: string }) {
  if (id === null) return null
  if (task) return <Details key={id} task={task} {...props} />
  return <aside className="details"><p>TB-{id} does not exist or was deleted.</p><button onClick={() => navigate(props.back)}>Close</button></aside>
}

function Progress({ task }: { task: Task }) {
  return <progress max={task.micro_tasks.length || 1} value={doneCount(task)} aria-label="Micro tasks done" />
}

export function Assignees({ task }: { task: Task }) {
  const people = [...new Map(task.micro_tasks.map((m) => [m.assignee_id, m])).values()]
  return (
    <span className="avatars">
      {people.map((m) => <Avatar key={m.assignee_id} name={m.assignee_name} colour={m.assignee_colour} />)}
      <span className="hidden">{people.map((m) => m.assignee_name).join(', ')}</span>
    </span>
  )
}

function Card({ task, open, draggable, drop, setDone }: { task: Task; open: boolean; draggable: boolean; drop: boolean; setDone?: (done: boolean) => void }) {
  const part = task.micro_tasks.length ? Math.round((doneCount(task) / task.micro_tasks.length) * 100) : null
  return (
    <article className={`card ${task.priority}${open ? ' open' : ''}${task.blocked ? ' blocked' : ''}${drop ? ' drop' : ''}`} data-task={task.id} draggable={draggable}
      style={task.status === 'todo' && task.priority !== 'high' && task.labels[0] ? { '--side': labelColour(task.labels[0]) } as React.CSSProperties : undefined}
      onDragStart={(e) => e.dataTransfer.setData('text/plain', String(task.id))}
      onClick={(e) => !(e.target as Element).closest('a, input') && navigate(`/tasks/${task.id}`)}>
      <div className="card-title">
        <input type="checkbox" aria-label={`${task.title}: done`} checked={task.status === 'done'} disabled={!setDone} onChange={(e) => setDone!(e.target.checked)} />
        <h3><Link to={`/tasks/${task.id}`} aria-current={open || undefined}>{task.title}</Link></h3>
      </div>
      {task.blocked && <p className="late"><Icon>blocked</Icon> Blocked: {task.blocked}</p>}
      <div className="chips"><Labels task={task} />{task.priority === 'high' && <PriorityIcon priority="high" />}</div>
      <footer>
        {task.due_date && <span className={isOverdue(task) ? 'chip late' : `when ${task.status}`}><Icon>{task.status === 'done' ? 'check' : 'calendar'}</Icon> {isOverdue(task) ? 'Overdue ' : <span className="hidden">Due </span>}{shortDay(task.due_date)}</span>}
        {task.status !== 'done' && part !== null && (part > 0 || task.status === 'in_progress') && <span className="done-bar" title={`${doneCount(task)} of ${task.micro_tasks.length} micro tasks done`}><Progress task={task} />{part}%</span>}
        <Assignees task={task} />
      </footer>
    </article>
  )
}

function Details({ task, reload: reloadTasks, first, back }: { task: Task; reload: () => void; first?: number; back: string }) {
  const { me, people, loggedOut, save } = useApp()
  const activity = useLoad<Activity[]>(`/tasks/${task.id}/activity`, loggedOut)
  const reload = () => {
    reloadTasks()
    activity.reload()
  }
  // The task can also be changed beside this panel, by dragging it.
  const { reload: reloadActivity } = activity
  useEffect(() => void reloadActivity(), [reloadActivity, task.updated_at])
  const change = (body: object) => save('PATCH', `/tasks/${task.id}`, body, reload)
  const canMove = useCanMove()
  const isAdmin = me.role === 'admin'
  // What is being edited: the task, why it is blocked, a new micro task, or the micro task with this id. One form at a time.
  const [editing, setEditing] = useState<'task' | 'new' | 'blocked' | number | null>(null)
  const panel = useRef<HTMLElement>(null)
  useEffect(() => panel.current!.focus(), [])
  const close = () => setEditing(null)

  async function deleteTask() {
    if (!confirm(`Delete TB-${task.id} "${task.title}" and its ${task.micro_tasks.length} micro tasks? This cannot be undone.`)) return
    if (await save('DELETE', `/tasks/${task.id}`, undefined, reloadTasks)) navigate(back)
  }
  async function copyTask() {
    if (!okToLeave()) return
    const body = {
      title: `${task.title} (copy)`, description: task.description, type: task.type, priority: task.priority, labels: task.labels, project_id: task.project_id,
      // Work of someone who left goes to the admin who makes the copy.
      micro_tasks: task.micro_tasks.map((m) => ({ title: m.title, assignee_email: people.find((p) => canWork(p) && p.id === m.assignee_id)?.email ?? people.find((p) => p.id === me.id)?.email })),
    }
    let copy = 0
    const made = await save('POST', '/tasks', { tasks: [body] }, () => {}, (answer) => (copy = answer.tasks[0].id))
    if (!made) return
    await reloadTasks()
    navigate(`${back === '/' ? '/tasks' : back}/${copy}`)
  }
  const microForm = (micro?: Micro) => (
    <Form submit="Save" cancel={close} onSave={async (form) => {
      const [body] = readMicros(form, people)
      await (micro ? api('PATCH', `/micro-tasks/${micro.id}`, body) : api('POST', `/tasks/${task.id}/micro-tasks`, body))
      close()
      reload()
    }}>
      <MicroFields micro={micro} autoFocus />
    </Form>
  )

  return (
    <aside className={`details ${task.status}`} ref={panel} tabIndex={-1} aria-label={`TB-${task.id} details`}>
      <div className="details-top"><span className="who"><TypeIcon type={task.type} /> <small>TB-{task.id}</small> <PriorityIcon priority={task.priority} /></span><button onClick={() => navigate(back)}>Close</button></div>
      {editing === 'task' ? (
        <Form submit="Save" cancel={close} onSave={async (form) => {
          await api('PATCH', `/tasks/${task.id}`, readTask(form))
          close()
          reload()
        }}>
          <TaskFields {...task} />
        </Form>
      ) : (
        <>
          <h2>{task.title}</h2>
          {task.labels.length > 0 && <div><Labels task={task} /></div>}
          <p className="description">{task.description}</p>
          {isAdmin && editing === null && (
            <div className="actions">
              <button onClick={() => setEditing('task')}>Edit task</button>
              <button onClick={copyTask}>Copy</button>
              <button className="danger" onClick={deleteTask}>Delete task</button>
            </div>
          )}
        </>
      )}
      <label className="status">Status
        <select className={task.status} value={task.status} disabled={!canMove(task)} onChange={(e) => change({ status: e.target.value })}>
          {columns.map(([status, name]) => <option key={status} value={status}>{name}</option>)}
        </select>
      </label>
      {canMove(task) && first !== undefined && first !== task.id && <button onClick={() => change({ before_id: first })}>Move to the top of the list</button>}
      <label className="status">Project <ProjectSelect value={task.project_id} disabled={!isAdmin} onChange={(e) => change({ project_id: Number(e.target.value) || null })} /></label>
      <label className="status">Sprint <SprintSelect value={task.sprint_id} disabled={!isAdmin} onChange={(e) => change({ sprint_id: Number(e.target.value) || null })} /></label>
      {editing !== 'task' && <p className="due">Due <strong>{task.due_date ? shortDay(task.due_date) : 'No date'}</strong></p>}

      {task.blocked && (
        <div className="error">
          <strong>Blocked:</strong> {task.blocked}
          {canMove(task) && editing === null && <div><button onClick={() => change({ blocked: null })}>Not blocked any more</button></div>}
        </div>
      )}
      {!task.blocked && task.status !== 'done' && canMove(task) && editing === null && <button onClick={() => setEditing('blocked')}>Mark as blocked</button>}
      {editing === 'blocked' && (
        <Form submit="Save" cancel={close} onSave={async (form) => {
          await api('PATCH', `/tasks/${task.id}`, { blocked: form.get('blocked') })
          close()
          reload()
        }}>
          <label>Why is it stuck? <input name="blocked" required autoFocus maxLength={300} /></label>
        </Form>
      )}

      <h3>Micro tasks: {doneCount(task)} of {task.micro_tasks.length} done</h3>
      <Progress task={task} />
      <ul className="micros">
        {task.micro_tasks.map((m) => (
          <li key={m.id}>
            {editing === m.id ? microForm(m) : (
              <>
                <Tick micro={m} reload={reload} />
                <div className="grow">
                  <span className={m.done_at ? 'ticked' : ''}>{m.title}</span>
                  <small>
                    {m.planned_date ? weekdayDay(m.planned_date) : 'Not planned'} <Late micro={m} />
                  </small>
                  {isAdmin && editing === null && (
                    <span className="row-actions">
                      <button className="link" aria-label={`Edit ${m.title}`} onClick={() => setEditing(m.id)}>Edit</button>
                      <button className="link danger" aria-label={`Delete ${m.title}`} onClick={() => {
                        if (confirm(`Delete "${m.title}"? This cannot be undone.`)) save('DELETE', `/micro-tasks/${m.id}`, undefined, reload)
                      }}>Delete</button>
                    </span>
                  )}
                </div>
                <span className="who"><Avatar name={m.assignee_name} colour={m.assignee_colour} /> {m.assignee_name}</span>
              </>
            )}
          </li>
        ))}
      </ul>
      {editing === 'new' && microForm()}
      {isAdmin && editing === null && <button className="link" onClick={() => setEditing('new')}>+ Add micro task</button>}
      <ActivityList task={task} activity={activity} />
    </aside>
  )
}

function ActivityList({ task, activity }: { task: Task; activity: Loaded<Activity[]> }) {
  const { me, save } = useApp()
  const [kind, setKind] = useState<Activity['kind']>('comment')
  const shown = activity.data?.filter((a) => a.kind === kind)
  return (
    <section className="activity" aria-label="Activity">
      <div className="views" role="group" aria-label="Activity">
        <button aria-pressed={kind === 'comment'} onClick={() => okToLeave() && setKind('comment')}>Comments</button>
        <button aria-pressed={kind === 'history'} onClick={() => okToLeave() && setKind('history')}>History</button>
      </div>
      {kind === 'comment' && me.role !== 'viewer' && (
        <WriteBox submit="Comment" label="Add a comment" send={async (body) => {
          await api('POST', `/tasks/${task.id}/comments`, { body })
          activity.reload()
        }} />
      )}
      <LoadState loaded={activity} />
      <ul className="micros">
        {shown?.map((a) => (
          <li key={a.id}>
            <Avatar name={a.user_name ?? 'Claude'} colour={a.user_colour ?? '#44546f'} />
            <div className="grow">
              <strong>{a.user_name ?? 'Claude'}</strong> {kind === 'history' && a.body}
              <small>{moment(a.created_at)}</small>
              {kind === 'comment' && <p className="description">{a.body}</p>}
              {kind === 'comment' && (me.role === 'admin' || (me.role === 'member' && a.user_id === me.id)) && (
                <button className="link danger" onClick={() => confirm('Delete this comment? This cannot be undone.') && save('DELETE', `/comments/${a.id}`, undefined, activity.reload)}>Delete</button>
              )}
            </div>
          </li>
        ))}
      </ul>
      {shown?.length === 0 && <p className="note">{kind === 'comment' ? 'No comments yet' : 'No changes recorded yet'}</p>}
    </section>
  )
}
