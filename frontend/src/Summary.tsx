import type { ReactNode } from 'react'
import { count, isLate, shortDay, today } from './api.ts'
import { columns } from './Board.tsx'
import { Avatar, Hero, Icon, Link, LoadState, myOpenWork, MyWorkList, useApp } from './ui.tsx'

/** One ring split by the values, with the share of finished tasks in the middle. */
function Donut({ rows, done }: { rows: [name: string, value: number, colour: string][]; done: number }) {
  const total = rows.reduce((sum, [, value]) => sum + value, 0)
  let start = 0
  return (
    <svg className="donut" viewBox="0 0 100 100" role="img" aria-label={`${done}% of tasks done`}>
      <circle cx="50" cy="50" r="40" stroke="color-mix(in srgb, var(--colour) 18%, var(--paper))" />
      {rows.filter(([, value]) => value > 0).map(([name, value, colour]) => {
        const size = (value / total) * 100
        const gap = size < 100 ? 1 : 0
        start += size
        return <circle key={name} cx="50" cy="50" r="40" pathLength="100" stroke={colour} strokeDasharray={`${size - gap} ${100 - size + gap}`} strokeDashoffset={size - start} transform="rotate(-90 50 50)"><title>{`${name}: ${value} of ${total}`}</title></circle>
      })}
      <text x="50" y="54">{done}%</text><text x="50" y="66" className="small">done</text>
    </svg>
  )
}

/** One bar per row, longest = the full width. The numbers are always written beside the bars. */
function Bars({ title, icon, kind, note, faces, rows, chart }: { chart?: ReactNode; title: string; icon: string; kind: string; note: string; faces?: boolean; rows: [name: string, value: number, colour: string][] }) {
  const max = Math.max(1, ...rows.map(([, value]) => value))
  return (
    <section className={`panel ${kind}`}>
      <h2><Icon>{icon}</Icon> {title}</h2>
      <small>{note}</small>
      <div className={chart ? 'with-chart' : ''}>
      {chart}
      <table className="bars">
        <tbody>
          {rows.map(([name, value, colour], i) => (
            <tr key={i}>
              <th scope="row"><span className="who">{faces ? <Avatar name={name} colour={colour} /> : <span className="dot" style={{ background: colour }} />} {name}</span></th>
              {!chart && <td aria-hidden="true"><div className="track">{value > 0 && <div className="bar" style={{ width: `${(value / max) * 100}%`, background: colour }} />}</div></td>}
              <td><strong>{value}</strong></td>
            </tr>
          ))}
        </tbody>
      </table>
      </div>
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
  const { me, people, tasks: loaded } = useApp()
  const tasks = loaded.data ?? []
  const open = tasks.filter((t) => t.status !== 'done')
  const micros = tasks.flatMap((t) => t.micro_tasks).filter((m) => !m.done_at)
  const mine = myOpenWork(tasks, me.id)
  const late = mine.filter(({ micro }) => isLate(micro)).length
  const due = open.filter((t) => t.due_date).sort((a, b) => byDate(a.due_date, b.due_date))
  const done = tasks.length - open.length
  const tiles: [name: string, value: number, icon: string, kind: string][] = [
    ['Open tasks', open.length, 'board', 'in_progress'],
    ['Overdue tasks', open.filter((t) => t.due_date && t.due_date < today()).length, 'clock', 'review'],
    ['Late micro tasks', micros.filter(isLate).length, 'warning', 'todo'],
    ['Done tasks', done, 'done', 'done'],
  ]
  const names = new Map([...people.map((p) => [p.id, p] as const), ...micros.map((m) => [m.assignee_id, { name: m.assignee_name, colour: m.assignee_colour }] as const)])
  const statuses = columns.map(([status, name]): [string, number, string] => [name, tasks.filter((t) => t.status === status).length, `var(--${status})`])
  return (
    <main>
      <LoadState loaded={loaded} />
      {loaded.data && (
        <>
          <Hero title={`${greeting()}, ${me.name.split(' ')[0]}`} icon="home" done={done} total={tasks.length}>
            <p>{mine.length ? `You have ${count(mine.length, 'micro task')} to do${late ? `, and ${late} of them ${late === 1 ? 'is' : 'are'} late` : ''}.` : 'You have nothing left to do right now.'}</p>
            {tasks.length > 0 && <p>The team finished {done} of {count(tasks.length, 'task')}</p>}
          </Hero>
          <dl className="tiles">{tiles.map(([name, value, icon, kind]) => <div key={name} className={kind}><dt><Icon>{icon}</Icon> {name}</dt><dd>{value}</dd></div>)}</dl>
          <div className="panels">
            <section className="panel in_progress">
              <h2><Icon>person</Icon> My work</h2>
              {mine.length ? (
                <MyWorkList work={mine.slice(0, 5)} />
              ) : <div className="empty"><p>🎉 All done! You have no work waiting.</p><Link to="/" className="button">Open the board</Link></div>}
              {mine.length > 5 && <p className="note"><Link to="/mine">and {mine.length - 5} more</Link></p>}
            </section>
            <section className="panel dates">
              <h2><Icon>calendar</Icon> Next due dates</h2>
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
            <Bars title="Tasks by status" icon="board" kind="in_progress" note="All tasks" rows={statuses} chart={<Donut rows={statuses} done={tasks.length ? Math.floor((done / tasks.length) * 100) : 0} />} />
            <Bars title="Work per person" icon="people" kind="done" faces note="Micro tasks still open" rows={[...names].map(([id, p]) => [p.name, micros.filter((m) => m.assignee_id === id).length, p.colour])} />
            <Bars title="Open tasks by priority" icon="flag" kind="review" note="Without finished tasks" rows={[['High', 'high'], ['Medium', 'medium'], ['Low', 'low']].map(([name, key]) => [name, open.filter((t) => t.priority === key).length, `var(--${key})`])} />
          </div>
        </>
      )}
    </main>
  )
}
