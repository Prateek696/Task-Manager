import { addDays, count, dayMonth, fullDay, monday, monthYear, type Person, type PlanItem, shortDay, today, useLoad, weekdayNumber } from './api.ts'
import { Avatar, canWork, Icon, Late, Link, LoadState, PersonFilter, ProjectTop, Tick, useApp, ViewSwitch } from './ui.tsx'

export type PlanView = { view: 'day' | 'week' | 'month'; day: string }
const views = ['day', 'week', 'month'] as const

const range = (first: string, length: number) => Array.from({ length }, (_, i) => addDays(first, i))
const sameMonth = (a: string, b: string) => a.slice(0, 7) === b.slice(0, 7)

function daysIn({ view, day }: PlanView) {
  if (view === 'day') return [day]
  if (view === 'week') return range(monday(day), 7)
  const first = monday(`${day.slice(0, 7)}-01`)
  return range(first, 42).filter((d, i) => i < 7 || sameMonth(addDays(first, i - (i % 7)), day))
}

function step({ view, day }: PlanView, direction: 1 | -1) {
  if (view !== 'month') return addDays(day, direction * (view === 'week' ? 7 : 1))
  const first = `${day.slice(0, 7)}-01`
  return direction === 1 ? `${addDays(first, 31).slice(0, 7)}-01` : `${addDays(first, -1).slice(0, 7)}-01`
}

function heading({ view, day }: PlanView, days: string[]) {
  if (view === 'day') return fullDay(day)
  if (view === 'month') return monthYear(day)
  const last = days[6]
  return `${sameMonth(days[0], last) ? Number(days[0].slice(8)) : dayMonth(days[0])} to ${dayMonth(last)}`
}

export function Plan({ plan, setPlan }: { plan: PlanView; setPlan: (plan: PlanView) => void }) {
  const { people, person, project, loggedOut } = useApp()
  const days = daysIn(plan)
  const loaded = useLoad<PlanItem[]>(`/plan?from=${days[0]}&to=${days.at(-1)}`, loggedOut)
  const items = loaded.data?.filter((m) => (person === null || m.assignee_id === person) && (!project || m.project_id === project.id)) ?? []
  const planned = items.filter((m) => m.planned_date)

  // Inactive people keep a row while they still have work in these days.
  const rows = new Map<number, Person>(people.filter((p) => person === null || p.id === person).map((p) => [p.id, p]))
  for (const m of planned) if (!rows.has(m.assignee_id)) rows.set(m.assignee_id, { id: m.assignee_id, name: m.assignee_name, colour: m.assignee_colour })

  const props = { days, items, rows: [...rows.values()], reload: loaded.reload }
  return (
    <main>
      <ProjectTop current="Timeline" reload={loaded.reload} />
      <div className="toolbar">
        <PersonFilter />
        <div className="views" role="group" aria-label="View">
          {views.map((view) => (
            <button key={view} aria-pressed={view === plan.view} onClick={() => setPlan({ ...plan, view })}>{view[0].toUpperCase() + view.slice(1)}</button>
          ))}
        </div>
        <div className="filter">
          <button onClick={() => setPlan({ ...plan, day: step(plan, -1) })}>Previous</button>
          <button onClick={() => setPlan({ ...plan, day: step(plan, 1) })}>Next</button>
        </div>
        <h2>{heading(plan, days)}</h2>
        <ViewSwitch current="Timeline" />
      </div>
      <LoadState loaded={loaded} />
      {loaded.data && (
        <>
          {plan.view !== 'day' && !planned.length && <p className="note">Nothing planned</p>}
          {plan.view === 'day' && <Day {...props} />}
          {plan.view === 'week' && <Week {...props} />}
          {plan.view === 'month' && <Month {...props} month={plan.day} openDay={(day) => setPlan({ view: 'day', day })} />}
        </>
      )}
    </main>
  )
}

const colour = (value: string) => ({ '--colour': value }) as React.CSSProperties

type ViewProps = { days: string[]; items: PlanItem[]; rows: Person[]; reload: () => void }

function Item({ item, reload, draggable, person }: { item: PlanItem; reload: () => void; draggable?: boolean; person?: boolean }) {
  return (
    <div className="item" style={colour(item.assignee_colour)} draggable={draggable} onDragStart={(e) => e.dataTransfer.setData('text/plain', String(item.id))}>
      <Tick micro={item} reload={reload} />
      <div className="grow">
        <Link to={`/tasks/${item.task_id}`} className={item.done_at ? 'ticked' : ''}>{item.title}</Link>
        <small>TB-{item.task_id} <span className="task-title">{item.task_title}</span> {person && item.assignee_name} <Late micro={item} /></small>
      </div>
    </div>
  )
}

function Day({ items, rows, reload }: ViewProps) {
  const planned = items.filter((m) => m.planned_date)
  return (
    <div className="columns day">
      {rows.map((p) => {
        const mine = planned.filter((m) => m.assignee_id === p.id)
        return (
          <section key={p.id} className="column" style={colour(p.colour)} aria-label={p.name}>
            <h2>{p.name} <span>{mine.length}</span></h2>
            {mine.map((m) => <Item key={m.id} item={m} reload={reload} />)}
            {!mine.length && <p className="note">Nothing planned</p>}
          </section>
        )
      })}
    </div>
  )
}

function Week({ days, items, rows, reload }: ViewProps) {
  const { me, save } = useApp()
  const isAdmin = me.role === 'admin'
  const now = today()
  const unplanned = items.filter((m) => !m.planned_date)

  /** Makes a place that accepts a dragged micro task. Without a person, only the day changes. */
  const dropOn = (day: string | null, person?: Person) => isAdmin && {
    onDragOver: (e: React.DragEvent) => e.preventDefault(),
    onDrop: (e: React.DragEvent) => {
      e.preventDefault()
      const item = items.find((m) => String(m.id) === e.dataTransfer.getData('text/plain'))
      if (!item) return
      const newPerson = person && person.id !== item.assignee_id
      if (newPerson && (!person.email || !canWork(person))) return // inactive and view-only people cannot get new work
      if (!newPerson && item.planned_date === day) return
      save('PATCH', `/micro-tasks/${item.id}`, { planned_date: day, ...(newPerson && { assignee_email: person.email }) }, reload)
    },
  }
  return (
    <>
      <div className="scroll">
        <table className="week">
          <thead>
            <tr><th scope="col">Person</th>{days.map((d) => <th key={d} scope="col" className={d === now ? 'today' : ''}>{weekdayNumber(d)}{d === now && ' (today)'}</th>)}</tr>
          </thead>
          <tbody>
            {rows.map((p) => {
              const mine = items.filter((m) => m.planned_date && m.assignee_id === p.id)
              return (
                <tr key={p.id}>
                  <th scope="row"><Avatar {...p} /> {p.name}<small>{count(mine.length, 'micro task')}</small></th>
                  {days.map((d) => (
                    <td key={d} className={d === now ? 'today' : ''} {...dropOn(d, p)}>
                      {mine.filter((m) => m.planned_date === d).map((m) => <Item key={m.id} item={m} reload={reload} draggable={isAdmin} />)}
                    </td>
                  ))}
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      <section className="unplanned review" {...dropOn(null)}>
        <h2><Icon>inbox</Icon> Not planned</h2>
        {unplanned.map((m) => <Item key={m.id} item={m} reload={reload} draggable={isAdmin} person />)}
        {!unplanned.length && <p className="note">Every micro task has a day</p>}
      </section>
    </>
  )
}

function Month({ days, items, rows, month, openDay }: ViewProps & { month: string; openDay: (day: string) => void }) {
  const now = today()
  return (
    <div className="scroll">
      <div className="month">
        {days.slice(0, 7).map((d) => <div key={d} className="weekday" aria-hidden="true">{weekdayNumber(d).split(' ')[0]}</div>)}
        {days.map((d) => (
          <button key={d} className={d === now ? 'today' : ''} onClick={() => openDay(d)}>
            <span className="hidden">{fullDay(d)}</span>
            <span aria-hidden="true">{sameMonth(d, month) ? Number(d.slice(8)) : shortDay(d)}</span>
            {rows.map((p) => {
              const mine = items.filter((m) => m.planned_date === d && m.assignee_id === p.id)
              return mine.length > 0 && (
                <span key={p.id} className="total"><Avatar {...p} /><span className="hidden">{p.name}: </span>{count(mine.length, 'task')}</span>
              )
            })}
          </button>
        ))}
      </div>
    </div>
  )
}
