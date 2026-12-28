import { type Loaded, moment, type Update } from './api.ts'
import { Avatar, Icon, Link, LoadState, ProjectTop, useApp } from './ui.tsx'

const said = { comment: 'commented: ', question: 'wrote: ', reply: 'replied: ', history: '' }

export function Updates({ loaded }: { loaded: Loaded<Update[]> }) {
  const { save } = useApp()
  return (
    <main>
      <ProjectTop current="Updates" />
      <div className="toolbar">
        <p className="note">What others did on tasks where you have work, and new messages in Discussion</p>
        {loaded.data?.some((u) => u.unread) && (
          <button className="new-task" onClick={() => save('POST', '/updates/seen', undefined, loaded.reload)}>Mark all as read</button>
        )}
      </div>
      <LoadState loaded={loaded} />
      <div className="panels">
        <section className="panel in_progress">
      <h2><Icon>bell</Icon> Latest changes</h2>
      <ul className="micros">
        {loaded.data?.map((u) => (
          <li key={`${u.kind}${u.id}`} className={u.unread ? 'unread' : ''}>
            <Avatar name={u.user_name ?? 'Claude'} colour={u.user_colour ?? '#44546f'} />
            <div className="grow">
              <strong>{u.user_name ?? 'Claude'}</strong> {u.mentioned && <span className="lozenge in_progress">Mentioned you</span>} {said[u.kind]}{u.body}
              <small>{u.task_id ? <Link to={`/tasks/${u.task_id}`}>TB-{u.task_id} {u.task_title}</Link> : <Link to={u.discussion_id ? `/discussion/${u.discussion_id}` : '/discussion'}>Discussion: {u.discussion_name ?? 'General'}</Link>}, {moment(u.created_at)}{u.unread && ', new'}</small>
            </div>
          </li>
        ))}
      </ul>
      {loaded.data?.length === 0 && <p className="note">Nothing new yet</p>}
        </section>
      </div>
    </main>
  )
}
