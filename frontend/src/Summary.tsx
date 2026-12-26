import { count, isLate, shortDay, type Task, today, useLoad } from './api.ts'
import { columns } from './Board.tsx'
import { Avatar, Icon, Link, LoadState, Tick, useApp } from './ui.tsx'

/** One bar per row, longest = the full width. The numbers are always written beside the bars. */
function Bars({ title, icon, kind, note, faces, rows }: { title: string; icon: string; kind: string; note: string; faces?: boolean; rows: [name: string, value: number, colour: string][] }) {
  const max = Math.max(1, ...rows.map(([, value]) => value))
  return (
    <section className={`panel ${kind}`}>
      <h2><Icon>{icon}</Icon> {title}</h2>
      <small>{note}</small>
      <table className="bars">
        <tbody>
          {rows.map(([name, value, colour], i) => (
            <tr key={i}>
              <th scope="row"><span className="who">{faces ? <Avatar name={name} colour={colour} /> : <span className="dot" style={{ background: colour }} />} {name}</span></th>
              <td aria-hidden="true"><div className="track">{value > 0 && <div className="bar" style={{ width: `${(value / max) * 100}%`, background: colour }} />}</div></td>
              <td><strong>{value}</strong></td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  )
}

const day = (date: string | null) => (date === null ? 'No date' : date === today() ? 'Today' : shortDay(date))
const byDate = (a: string | null, b: string | null) => (a ?? '9').localeCompare(b ?? '9') // no date goes last

function greeting() {
  const hour = new Date().getHours()
  return hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening'
}

export function Summary() {
  const { me, people, loggedOut } = useApp()
  const loaded = useLoad<Task[]>('/tasks', loggedOut)
  const tasks = loaded.data ?? []
  const open = tasks.filter((t) => t.status !== 'done')
  const micros = tasks.flatMap((t) => t.micro_tasks).filter((m) => !m.done_at)
  const mine = tasks.flatMap((task) => task.micro_tasks.filter((m) => !m.done_at && m.assignee_id === me.id).map((micro) => ({ micro, task })))
    .sort((a, b) => byDate(a.micro.planned_date, b.micro.planned_date))
  const late = mine.filter(({ micro }) => isLate(micro)).length
  const due = open.filter((t) => t.due_date).sort((a, b) => byDate(a.due_date, b.due_date))
  const done = tasks.length - open.length
  const tiles: [name: string, value: number, icon: string, kind: string][] = [
    ['Open tasks', open.length, '📋', 'in_progress'],
    ['Overdue tasks', open.filter((t) => t.due_date && t.due_date < today()).length, '⌛', 'review'],
    ['Late micro tasks', micros.filter(isLate).length, '⚠️', 'todo'],
    ['Done tasks', done, '✅', 'done'],
  ]
  const names = new Map([...people.map((p) => [p.id, p] as const), ...micros.map((m) => [m.assignee_id, { name: m.assignee_name, colour: m.assignee_colour }] as const)])
  return (
    <main>
      <LoadState loaded={loaded} />
      {loaded.data && (
        <>
          <section className="hero" aria-label="Today">
            <h1>{greeting()}, {me.name.split(' ')[0]}</h1>
            <p>{mine.length ? `You have ${count(mine.length, 'micro task')} to do${late ? `, and ${late} of them ${late === 1 ? 'is' : 'are'} late` : ''}.` : 'You have nothing left to do right now.'}</p>
            {tasks.length > 0 && (
              <>
                <progress max={tasks.length} value={done} aria-label="Tasks done by the team" />
                <p>The team finished {done} of {count(tasks.length, 'task')}</p>
              </>
            )}
          </section>
          <dl className="tiles">{tiles.map(([name, value, icon, kind]) => <div key={name} className={kind}><dt><Icon>{icon}</Icon> {name}</dt><dd>{value}</dd></div>)}</dl>
          <div className="panels">
            <section className="panel todo">
              <h2><Icon>🙋</Icon> My work</h2>
              {mine.length ? (
                <ul className="micros">
                  {mine.slice(0, 5).map(({ micro, task }) => (
                    <li key={micro.id}>
                      <Tick micro={micro} reload={loaded.reload} />
                      <div className="grow">{micro.title}<small><Link to={`/tasks/${task.id}`}>TB-{task.id} {task.title}</Link></small></div>
                      <span className={isLate(micro) ? 'late' : ''}>{isLate(micro) && 'Late, '}{day(micro.planned_date)}</span>
                    </li>
                  ))}
                </ul>
              ) : <div className="empty"><p>🎉 All done! You have no work waiting.</p><Link to="/" className="button">Open the board</Link></div>}
              {mine.length > 5 && <p className="note">and {mine.length - 5} more</p>}
            </section>
            <section className="panel dates">
              <h2><Icon>📅</Icon> Next due dates</h2>
              {due.length ? (
                <ul className="micros">
                  {due.slice(0, 5).map((t) => (
                    <li key={t.id}>
                      <div className="grow"><Link to={`/tasks/${t.id}`}>{t.title}</Link></div>
                      <span className={t.due_date! < today() ? 'late' : ''}>{t.due_date! < today() && 'Overdue, '}{day(t.due_date)}</span>
                    </li>
                  ))}
                </ul>
              ) : <div className="empty"><p>No dates yet. Give a task a due date and it shows here.</p><Link to="/plan" className="button">Open the plan</Link></div>}
            </section>
            <Bars title="Tasks by status" icon="📋" kind="in_progress" note="All tasks" rows={columns.map(([status, name]) => [name, tasks.filter((t) => t.status === status).length, `var(--${status})`])} />
            <Bars title="Work per person" icon="👥" kind="done" faces note="Micro tasks still open" rows={[...names].map(([id, p]) => [p.name, micros.filter((m) => m.assignee_id === id).length, p.colour])} />
            <Bars title="Open tasks by priority" icon="⚡" kind="review" note="Without finished tasks" rows={[['High', 'high'], ['Medium', 'medium'], ['Low', 'low']].map(([name, key]) => [name, open.filter((t) => t.priority === key).length, `var(--${key})`])} />
          </div>
        </>
      )}
    </main>
  )
}
