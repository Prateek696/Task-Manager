import { isLate, type Task, today, useLoad } from './api.ts'
import { columns } from './Board.tsx'
import { LoadState, useApp } from './ui.tsx'

/** One bar per row, longest = the full width. The numbers are always written beside the bars. */
function Bars({ title, note, rows }: { title: string; note: string; rows: [name: string, value: number][] }) {
  const max = Math.max(1, ...rows.map(([, value]) => value))
  return (
    <section className="panel">
      <h2>{title}</h2>
      <small>{note}</small>
      <table className="bars">
        <tbody>
          {rows.map(([name, value], i) => (
            <tr key={i}>
              <th scope="row">{name}</th>
              <td aria-hidden="true">{value > 0 && <div className="bar" style={{ width: `${(value / max) * 100}%` }} />}</td>
              <td>{value}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  )
}

export function Summary() {
  const { people, loggedOut } = useApp()
  const loaded = useLoad<Task[]>('/tasks', loggedOut)
  const tasks = loaded.data ?? []
  const open = tasks.filter((t) => t.status !== 'done')
  const micros = tasks.flatMap((t) => t.micro_tasks).filter((m) => !m.done_at)
  const tiles: [string, number][] = [
    ['Open tasks', open.length],
    ['Overdue tasks', open.filter((t) => t.due_date && t.due_date < today()).length],
    ['Late micro tasks', micros.filter(isLate).length],
    ['Done tasks', tasks.length - open.length],
  ]
  const names = new Map([...people.map((p) => [p.id, p.name] as const), ...micros.map((m) => [m.assignee_id, m.assignee_name] as const)])
  return (
    <main>
      <h1>Summary</h1>
      <LoadState loaded={loaded} />
      {loaded.data && (
        <>
          <dl className="tiles">{tiles.map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}</dl>
          <div className="panels">
            <Bars title="Tasks by status" note="All tasks" rows={columns.map(([status, name]) => [name, tasks.filter((t) => t.status === status).length])} />
            <Bars title="Work per person" note="Micro tasks still open" rows={[...names].map(([id, name]) => [name, micros.filter((m) => m.assignee_id === id).length])} />
            <Bars title="Open tasks by priority" note="Without finished tasks" rows={[['High', 'high'], ['Medium', 'medium'], ['Low', 'low']].map(([name, key]) => [name, open.filter((t) => t.priority === key).length])} />
          </div>
        </>
      )}
    </main>
  )
}
