import { useEffect, useRef, useState } from 'react'
import { api, type Micro, shortDay, type Status, type Task, useLoad, weekdayDay } from './api.ts'
import { Avatar, Form, Late, Link, LoadState, MicroFields, navigate, NewTask, PersonFilter, readMicros, readTask, TaskFields, Tick, useApp } from './ui.tsx'

const columns: [Status, string][] = [['todo', 'To do'], ['in_progress', 'In progress'], ['review', 'Review'], ['done', 'Done']]

const doneCount = (task: Task) => task.micro_tasks.filter((m) => m.done_at).length

function useCanMove() {
  const { me } = useApp()
  return (task: Task) => me.role === 'admin' || task.micro_tasks.some((m) => m.assignee_id === me.id)
}

export function Board({ openId }: { openId: number | null }) {
  const { person, loggedOut, save } = useApp()
  const loaded = useLoad<Task[]>('/tasks', loggedOut)
  const canMove = useCanMove()
  const tasks = loaded.data?.filter((t) => person === null || t.micro_tasks.some((m) => m.assignee_id === person))
  const open = loaded.data?.find((t) => t.id === openId)
  const move = (id: number, status: Status) => save('PATCH', `/tasks/${id}`, { status }, loaded.reload)
  return (
    <main>
      <div className="toolbar"><h1>All work</h1><PersonFilter /><NewTask reload={loaded.reload} /></div>
      <LoadState loaded={loaded} />
      {tasks && (
        <div className="board">
          <div className="columns">
            {columns.map(([status, name]) => {
              const cards = tasks.filter((t) => t.status === status)
              return (
                <section key={status} aria-label={name} className="column" onDragOver={(e) => e.preventDefault()} onDrop={(e) => {
                  e.preventDefault()
                  const task = tasks.find((t) => String(t.id) === e.dataTransfer.getData('text/plain'))
                  if (task && task.status !== status) move(task.id, status)
                }}>
                  <h2>{name} <span>{cards.length}</span></h2>
                  {cards.map((t) => <Card key={t.id} task={t} open={t.id === openId} draggable={canMove(t)} />)}
                  {!cards.length && <p className="note">No tasks</p>}
                </section>
              )
            })}
          </div>
          {open && <Details key={open.id} task={open} reload={loaded.reload} move={move} />}
          {openId !== null && !open && (
            <aside className="details"><p>TB-{openId} does not exist or was deleted.</p><button onClick={() => navigate('/')}>Close</button></aside>
          )}
        </div>
      )}
    </main>
  )
}

function Progress({ task }: { task: Task }) {
  return <progress max={task.micro_tasks.length || 1} value={doneCount(task)} aria-label="Micro tasks done" />
}

function Card({ task, open, draggable }: { task: Task; open: boolean; draggable: boolean }) {
  const people = new Map(task.micro_tasks.map((m) => [m.assignee_id, m]))
  return (
    <article className={open ? 'card open' : 'card'} draggable={draggable}
      onDragStart={(e) => e.dataTransfer.setData('text/plain', String(task.id))}
      onClick={(e) => !(e.target as Element).closest('a') && navigate(`/tasks/${task.id}`)}>
      <small>TB-{task.id}</small>
      <h3><Link to={`/tasks/${task.id}`} aria-current={open || undefined}>{task.title}</Link></h3>
      <Progress task={task} />
      <footer>
        <span>{doneCount(task)} of {task.micro_tasks.length} done</span>
        {task.due_date && <span><span className="hidden">Due </span>{shortDay(task.due_date)}</span>}
        <span className="avatars">
          {[...people.values()].map((m) => <Avatar key={m.assignee_id} name={m.assignee_name} colour={m.assignee_colour} />)}
          <span className="hidden">{[...people.values()].map((m) => m.assignee_name).join(', ')}</span>
        </span>
      </footer>
    </article>
  )
}

function Details({ task, reload, move }: { task: Task; reload: () => void; move: (id: number, status: Status) => void }) {
  const { me, people, save } = useApp()
  const canMove = useCanMove()
  const isAdmin = me.role === 'admin'
  // What is being edited: the task, a new micro task, or the micro task with this id. One form at a time.
  const [editing, setEditing] = useState<'task' | 'new' | number | null>(null)
  const panel = useRef<HTMLElement>(null)
  useEffect(() => panel.current!.focus(), [])
  const close = () => setEditing(null)

  async function deleteTask() {
    if (!confirm(`Delete TB-${task.id} "${task.title}" and its ${task.micro_tasks.length} micro tasks? This cannot be undone.`)) return
    if (await save('DELETE', `/tasks/${task.id}`, undefined, reload)) navigate('/')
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
    <aside className="details" ref={panel} tabIndex={-1} aria-label={`TB-${task.id} details`}>
      <div className="details-top"><small>TB-{task.id}</small><button onClick={() => navigate('/')}>Close</button></div>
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
          <p className="description">{task.description}</p>
          {isAdmin && editing === null && (
            <div className="actions">
              <button onClick={() => setEditing('task')}>Edit task</button>
              <button className="danger" onClick={deleteTask}>Delete task</button>
            </div>
          )}
        </>
      )}
      <label className="status">Status
        <select value={task.status} disabled={!canMove(task)} onChange={(e) => move(task.id, e.target.value as Status)}>
          {columns.map(([status, name]) => <option key={status} value={status}>{name}</option>)}
        </select>
      </label>
      {editing !== 'task' && <p className="due">Due <strong>{task.due_date ? shortDay(task.due_date) : 'No date'}</strong></p>}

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
    </aside>
  )
}
