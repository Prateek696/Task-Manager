import { type DragEvent, useState } from 'react'
import { addDays, api, count, shortDay, type Sprint, type Task, today } from './api.ts'
import { Assignees, columns, OpenTask } from './Board.tsx'
import { dropBefore, Form, Labels, Link, LoadState, okToLeave, PersonFilter, PriorityIcon, QuickAdd, SprintSelect, TypeIcon, useApp, ProjectTop, ViewSwitch } from './ui.tsx'

export function Backlog({ openId }: { openId: number | null }) {
  const { me, person, project, sprints, reloadSprints, tasks: loaded, save } = useApp()
  const isAdmin = me.role === 'admin'
  const [form, setForm] = useState<{ id: number; start: boolean } | null>(null)
  const [drop, setDrop] = useState<number | null>(null)
  const closeForm = () => setForm(null)
  const reload = () => {
    reloadSprints()
    loaded.reload()
  }
  const open = sprints.filter((s) => s.state !== 'closed').sort((a, b) => Number(b.state === 'active') - Number(a.state === 'active'))
  const nextNumber = Math.max(0, ...sprints.map((s) => Number(s.name.match(/^Sprint (\d{1,6})$/)?.[1] ?? 0))) + 1
  const ids = new Set(open.map((s) => s.id))
  const tasksIn = (sprint: number | null) => (loaded.data ?? []).filter((t) =>
    // A completed sprint keeps its finished work. Anything reopened since is in the backlog again.
    (sprint ? t.sprint_id === sprint : t.status !== 'done' && !ids.has(t.sprint_id!)))
  const inProject = (tasks: Task[]) => tasks.filter((t) => !project || t.project_id === project.id)
  const shown = (tasks: Task[]) => inProject(tasks).filter((t) => person === null || t.micro_tasks.some((m) => m.assignee_id === person))
  const plan = (task: Task, body: { sprint_id?: number | null; before_id?: number | null }) => save('PATCH', `/tasks/${task.id}`, body, loaded.reload)

  const list = (sprint: number | null, empty: string) => {
    const tasks = shown(tasksIn(sprint))
    return (
      <>
        {tasks.map((t) => (
          <div key={t.id} data-task={t.id} className={`row ${t.priority}${t.id === openId ? ' open' : ''}${t.id === drop ? ' drop' : ''}`} draggable={isAdmin} onDragStart={(e) => e.dataTransfer.setData('text/plain', String(t.id))}>
            <TypeIcon type={t.type} />
            <small className="key">TB-{t.id}</small>
            <Link className="grow" to={`/backlog/${t.id}`} aria-current={t.id === openId || undefined}>{t.title}</Link>
            {t.blocked && <strong className="late" title={t.blocked}>Blocked</strong>}
            <Labels task={t} />
            {t.due_date && <small>{shortDay(t.due_date)}</small>}
            <span className={`lozenge ${t.status}`}>{columns.find(([status]) => status === t.status)![1]}</span>
            <PriorityIcon priority={t.priority} />
            <Assignees task={t} />
            {isAdmin && open.length > 0 && <SprintSelect aria-label={`Sprint for ${t.title}`} value={sprint} onChange={(e) => plan(t, { sprint_id: Number(e.target.value) || null })} />}
          </div>
        ))}
        {!tasks.length && <p className="note">{empty}</p>}
        {person === null && <QuickAdd sprint={sprint} reload={loaded.reload} />}
      </>
    )
  }
  const dropOn = (sprint: number | null) => isAdmin && {
    onDragLeave: () => setDrop(null),
    onDragOver: (e: DragEvent) => {
      e.preventDefault()
      setDrop(dropBefore(e))
    },
    onDrop: (e: DragEvent) => {
      e.preventDefault()
      setDrop(null)
      const before_id = dropBefore(e)
      const task = loaded.data?.find((t) => String(t.id) === e.dataTransfer.getData('text/plain'))
      if (task && before_id !== task.id) plan(task, { before_id, ...(!tasksIn(sprint).includes(task) && { sprint_id: sprint }) })
    },
  }
  function complete(sprint: Sprint) {
    const unfinished = tasksIn(sprint.id).filter((t) => t.status !== 'done').length
    if (confirm(`Complete ${sprint.name}? ${count(unfinished, 'open task')} will go back to the backlog. This cannot be undone.`)) {
      save('PATCH', `/sprints/${sprint.id}`, { state: 'closed' }, reload)
    }
  }
  const sprintForm = (sprint: Sprint, start: boolean) => (
    <Form submit={start ? 'Start' : 'Save'} cancel={closeForm} onSave={async (data) => {
      await api('PATCH', `/sprints/${sprint.id}`, {
        name: data.get('name'), start_date: data.get('start') || null, end_date: data.get('end') || null, ...(start && { state: 'active' }),
      })
      closeForm()
      reload()
    }}>
      <label>Sprint name <input name="name" required autoFocus defaultValue={sprint.name} /></label>
      <div className="micro-fields pairs">
        <label>Starts <input name="start" type="date" defaultValue={sprint.start_date ?? (start ? today() : '')} /></label>
        <label>Ends <input name="end" type="date" defaultValue={sprint.end_date ?? (start ? addDays(today(), 14) : '')} /></label>
      </div>
    </Form>
  )

  return (
    <main>
      <ProjectTop current="List" />
      <div className="toolbar"><PersonFilter /><ViewSwitch current="List" /></div>
      <LoadState loaded={loaded} />
      {loaded.data && (
        <div className="board">
          <div className="backlog">
            {open.map((s) => {
              const tasks = tasksIn(s.id)
              const edit = (start: boolean) => okToLeave() && setForm({ id: s.id, start })
              return (
                <section key={s.id} className={`sprint ${s.state === 'active' ? 'in_progress' : 'todo'}`} aria-label={s.name} {...dropOn(s.id)}>
                  <div className="sprint-top">
                    <h2>{s.name}</h2>
                    {s.state === 'active' && <span className="lozenge in_progress">Running</span>}
                    <small>{s.start_date && s.end_date && `${shortDay(s.start_date)} to ${shortDay(s.end_date)}, `}{inProject(tasks).length ? `${inProject(tasks).filter((t) => t.status === 'done').length} of ${count(inProject(tasks).length, 'task')} done` : 'No tasks yet'}</small>
                    {isAdmin && form?.id !== s.id && (
                      <div className="actions">
                        <button aria-label={`Edit ${s.name}`} onClick={() => edit(false)}>Edit</button>
                        {s.state === 'planned' && (
                          <button aria-label={`Delete ${s.name}`} onClick={() => confirm(`Delete ${s.name}? Its tasks go back to the backlog.`) && save('DELETE', `/sprints/${s.id}`, undefined, reload)}>Delete</button>
                        )}
                        {s.state === 'active' ? <button className="primary" onClick={() => complete(s)}>Complete sprint</button>
                          : open[0].state === 'planned' && <button className="primary" aria-label={`Start ${s.name}`} disabled={!tasks.length} onClick={() => edit(true)}>Start sprint</button>}
                      </div>
                    )}
                  </div>
                  {form?.id === s.id && sprintForm(s, form.start)}
                  {list(s.id, isAdmin ? 'Drag tasks here, or choose this sprint on a task' : 'No tasks')}
                </section>
              )
            })}
            <section className="sprint dates" aria-label="Backlog" {...dropOn(null)}>
              <div className="sprint-top">
                <h2>Backlog</h2>
                <small>{count(inProject(tasksIn(null)).length, 'task')}</small>
                {isAdmin && (
                  <div className="actions">
                    <button onClick={() => save('POST', '/sprints', { name: `Sprint ${nextNumber}` }, reload)}>Create sprint</button>
                  </div>
                )}
              </div>
              {list(null, 'The backlog is empty')}
            </section>
          </div>
          <OpenTask id={openId} task={loaded.data.find((t) => t.id === openId)} reload={loaded.reload} first={loaded.data[0]?.id} back="/backlog" />
        </div>
      )}
    </main>
  )
}
