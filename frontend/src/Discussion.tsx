import { useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { api, count, type DiscussionGroup, moment, type Person, type Post, shortDay, type Task, today, useLoad } from './api.ts'
import { Assignees, columns } from './Board.tsx'
import { Avatar, canWork, Form, Icon, Link, LoadState, Menu, navigate, okToLeave, Tile, useApp, WriteBox } from './ui.tsx'

const colours = ['#8438b0', '#1f845a', '#b65c02', '#0c66e4', '#206a83', '#ae3f9c']
const look = (group?: DiscussionGroup) => (group ? { name: group.name, colour: colours[group.id % colours.length] } : { name: 'General', colour: '#0c66e4' })
const dayOf = (time: string) => new Date(time).toLocaleDateString('sv-SE')
const clock = (time: string) => new Date(time).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })

function Dialog({ title, close, children }: { title: string; close: () => void; children: React.ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => dialog.current!.showModal(), [])
  return (
    <dialog ref={dialog} aria-labelledby="dialog" onClose={close} onCancel={(e) => !okToLeave() && e.preventDefault()}>
      <h2 id="dialog">{title}</h2>
      {children}
    </dialog>
  )
}

function GroupDialog({ group, close, saved }: { group?: DiscussionGroup; close: () => void; saved: (id: number) => void }) {
  const { people, projects: { data: projects = [] } } = useApp()
  const named = projects.find((p) => p.name === group?.name)
  const [pick, setPick] = useState(named ? String(named.id) : group || !projects.length ? 'other' : '')
  return (
    <Dialog title={group ? 'Edit group' : 'New group'} close={close}>
      <Form submit={group ? 'Save' : 'Create group'} cancel={close} onSave={async (form) => {
        const body = { name: form.get('name') ?? projects.find((p) => String(p.id) === pick)?.name, topic: form.get('topic'), members: form.getAll('member').map(Number) }
        const id = group ? group.id : (await api<{ id: number }>('POST', '/discussions', body)).id
        if (group) await api('PATCH', `/discussions/${id}`, body)
        flushSync(close) // opening the group would ask to discard a form that is still on the page
        saved(id)
      }}>
        {projects.length > 0 && (
          <label>Group name
            <select required autoFocus value={pick} onChange={(e) => setPick(e.target.value)}>
              <option value="" disabled>Choose a project</option>
              {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              <option value="other">Write another name…</option>
            </select>
          </label>
        )}
        {pick === 'other' && <label>{projects.length ? 'Write the name' : 'Group name'} <input name="name" required autoFocus maxLength={60} defaultValue={named ? '' : group?.name} /></label>}
        <label>Topic: what is this group about? <input name="topic" maxLength={200} defaultValue={group?.topic} /></label>
        <fieldset>
          <legend>Members</legend>
          {people.map((p) => (
            <label key={p.id} className="who">
              {p.role !== 'member' ? <input type="checkbox" checked disabled /> : <input type="checkbox" name="member" value={p.id} defaultChecked={!group || group.members.includes(p.id)} />}
              <Avatar {...p} /> <span>{p.name}{p.role === 'admin' ? ' (admin, always in)' : p.role === 'viewer' && ' (view only, always sees it)'}</span>
            </label>
          ))}
        </fieldset>
      </Form>
    </Dialog>
  )
}

/** One task for one person, given inside a group. */
function AssignDialog({ group, members, close }: { group: DiscussionGroup; members: Person[]; close: () => void }) {
  const { project, projects, sprints, tasks } = useApp()
  return (
    <Dialog title={`Assign a task in ${group.name}`} close={close}>
      <Form submit="Assign task" cancel={close} onSave={async (form) => {
        const title = form.get('task')
        const day = form.get('due') || null
        await api('POST', '/tasks', { tasks: [{
          title, description: form.get('details'), due_date: day, priority: form.get('priority'), discussion_id: group.id,
          project_id: (projects.data?.find((p) => p.name === group.name) ?? project)?.id, sprint_id: sprints.find((s) => s.state === 'active')?.id,
          micro_tasks: [{ title, assignee_email: members.find((p) => p.id === Number(form.get('person')))?.email, planned_date: day }],
        }] })
        close()
        tasks.reload()
      }}>
        <label>Task <input name="task" required autoFocus /></label>
        <label>Who will do it?
          <select name="person" required defaultValue="">
            <option value="" disabled>Choose a person</option>
            {members.filter(canWork).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </label>
        <div className="micro-fields pairs">
          <label>Due date <input name="due" type="date" /></label>
          <label>Priority <select name="priority" defaultValue="medium"><option value="high">High</option><option value="medium">Medium</option><option value="low">Low</option></select></label>
        </div>
        <label>Details <textarea name="details" rows={3} /></label>
      </Form>
    </Dialog>
  )
}

const StatusMark = ({ task }: { task: Task }) => <span className={`lozenge ${task.status}`}>{columns.find(([status]) => status === task.status)![1]}</span>

/** `openId` is the group being looked at, without one it is General. */
export function Discussion({ openId }: { openId: number | null }) {
  const { me, people, tasks, loggedOut, save } = useApp()
  const groups = useLoad<DiscussionGroup[]>('/discussions', loggedOut)
  const loaded = useLoad<Post[]>('/posts', loggedOut, true)
  const [dialog, setDialog] = useState<'new' | 'edit' | 'assign' | null>(null)
  const [replyTo, setReplyTo] = useState<Post | null>(null)
  const [editing, setEditing] = useState<Post | null>(null)
  const [seen, setSeen] = useState<Record<string, number>>(() => {
    try {
      return JSON.parse(localStorage.getItem('chat-seen')!) ?? {}
    } catch {
      return {}
    }
  })
  const isAdmin = me.role === 'admin'
  const canWrite = me.role !== 'viewer'
  const group = groups.data?.find((g) => g.id === openId)
  const here = group?.id ?? null
  const members = group ? people.filter((p) => p.role !== 'member' || group.members.includes(p.id)) : people
  const postsOf = (id: number | null) => loaded.data?.filter((p) => p.discussion_id === id) ?? []
  const posts = postsOf(here)
  const groupTasks = group ? tasks.data?.filter((t) => t.discussion_id === group.id) ?? [] : []
  const done = groupTasks.filter((t) => t.status === 'done').length
  // Tasks show in the chat at the moment they were given.
  const lines = [...posts.map((post) => ({ time: post.created_at, post, task: null })), ...groupTasks.map((task) => ({ time: task.created_at, post: null, task }))]
    .sort((a, b) => a.time.localeCompare(b.time))

  const last = posts.at(-1)?.id ?? 0
  useEffect(() => {
    if (last <= (seen[here ?? 0] ?? 0)) return
    const next = { ...seen, [here ?? 0]: last }
    setSeen(next)
    localStorage.setItem('chat-seen', JSON.stringify(next))
  }, [last, here, seen])

  // Follow new messages, unless someone scrolled up to read older ones.
  const box = useRef<HTMLDivElement>(null)
  const following = useRef(true)
  useEffect(() => {
    following.current = true
    setReplyTo(null)
    setEditing(null)
  }, [here])
  useEffect(() => {
    if (following.current && box.current) box.current.scrollTop = box.current.scrollHeight
  }, [here, lines.length])

  // The longest names first, so that a full name wins over a first name.
  const names = people.map((p) => p.name.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')).sort((a, b) => b.length - a.length).join('|')
  const withMentions = (body: string) => body.split(new RegExp(`(@(?:${names})(?![\\p{L}\\p{N}]))`, 'iu')).map((part, i) => (i % 2 ? <span key={i} className="mention">{part}</span> : part))

  const entry = (g?: DiscussionGroup) => {
    const all = postsOf(g?.id ?? null)
    const latest = all.at(-1)
    const unread = g === group ? 0 : all.filter((p) => p.user_id !== me.id && p.id > (seen[g?.id ?? 0] ?? 0)).length
    return (
      <Link key={g?.id ?? 0} to={g ? `/discussion/${g.id}` : '/discussion'} aria-current={g === group ? 'page' : undefined}>
        <Tile project={look(g)} />
        <span className="grow"><strong>{look(g).name}</strong><small>{latest ? `${latest.user_id === me.id ? 'You' : latest.user_name}: ${latest.body}` : g?.topic || 'No messages yet'}</small></span>
        {unread > 0 && <span className="badge">{unread}<span className="hidden"> new</span></span>}
      </Link>
    )
  }

  if (!groups.data || !loaded.data) return <main><LoadState loaded={groups.data ? loaded : groups} /></main>
  return (
    <main className="chat">
      <aside className="chat-groups" aria-label="Groups">
        <div className="column-top"><h2>Groups</h2>{isAdmin && <button className="primary" onClick={() => setDialog('new')}><Icon>+</Icon> New group</button>}</div>
        <div className="chat-list">{entry()}{groups.data.map(entry)}</div>
      </aside>

      <section className="chat-room" aria-label={look(group).name}>
        <div className="chat-top">
          <Tile project={look(group)} />
          <div className="grow"><h1>{look(group).name}</h1><small>{group ? group.topic || count(members.length, 'member') : 'Everyone on the board can write here'}</small></div>
          {group && isAdmin && <button className="primary" onClick={() => setDialog('assign')}><Icon>+</Icon> Assign task</button>}
          {isAdmin && (
            <Menu label="Manage this group" face={<Icon>dots</Icon>}>
              {group && <button className="link" onClick={() => setDialog('edit')}>Edit name, topic and members</button>}
              <button className="link danger" onClick={() => confirm(`Delete all ${count(posts.length, 'message')} in ${look(group).name}? This cannot be undone.`)
                && save('DELETE', `/discussions/${here ?? 0}/posts`, undefined, loaded.reload)}>Clear the chat</button>
              {group && <button className="link danger" onClick={() => confirm(`Delete the group ${group.name} and all its messages? This cannot be undone. Its tasks stay on the board.`)
                && save('DELETE', `/discussions/${group.id}`, undefined, () => {
                  navigate('/discussion')
                  groups.reload()
                  loaded.reload()
                })}>Delete the group</button>}
            </Menu>
          )}
        </div>

        <div className="chat-lines" ref={box} tabIndex={0} role="log" aria-label="Messages" onScroll={(e) => {
          const { scrollHeight, scrollTop, clientHeight } = e.currentTarget
          following.current = scrollHeight - scrollTop - clientHeight < 60
        }}>
          {!lines.length && <div className="empty"><p>👋</p>{canWrite ? <><strong>Start the conversation</strong><p>Say hello, or type @ to mention someone</p></> : <strong>No messages yet</strong>}</div>}
          {lines.map(({ time, post, task }, i) => {
            const day = dayOf(time)
            const answered = post?.parent_id && posts.find((p) => p.id === post.parent_id)
            const mine = post?.user_id === me.id
            const sameWriter = post && lines[i - 1]?.post?.user_id === post.user_id && dayOf(lines[i - 1].time) === day
            return (
              <div key={post ? `p${post.id}` : `t${task!.id}`}>
                {(!i || dayOf(lines[i - 1].time) !== day) && <p className="chat-day"><span>{day === today() ? 'Today' : shortDay(day)}</span></p>}
                {task ? (
                  <Link to={`/tasks/${task.id}`} className={`chat-task ${task.status}`}>
                    <small><Icon>done</Icon> Task assigned, {clock(time)}</small>
                    <strong>{task.title}</strong>
                    <span className="chips"><StatusMark task={task} />{task.due_date && <span className="chip"><Icon>calendar</Icon> {shortDay(task.due_date)}</span>}<Assignees task={task} /></span>
                  </Link>
                ) : (
                  <div className={`message ${mine ? 'mine' : ''}`}>
                    {!mine && (sameWriter ? <span className="avatar" /> : <Avatar name={post.user_name} colour={post.user_colour} />)}
                    <div className="bubble">
                      {!mine && !sameWriter && <strong>{post.user_name}</strong>}
                      {answered && <blockquote><b>{answered.user_name}</b> {answered.body}</blockquote>}
                      <p className="description">{withMentions(post.body)}</p>
                      <small>
                        {canWrite && <button className="link" onClick={() => { setEditing(null); setReplyTo(post) }}>Reply</button>}
                        {(isAdmin || (mine && canWrite)) && <button className="link" aria-label={`Edit the message from ${post.user_name}`} onClick={() => { setReplyTo(null); setEditing(post) }}>Edit</button>}
                        {isAdmin && <button className="link" aria-label={`Delete the message from ${post.user_name}`} onClick={() => confirm('Delete this message? This cannot be undone.') && save('DELETE', `/posts/${post.id}`, undefined, loaded.reload)}>Delete</button>}
                        <time title={moment(time)}>{post.edited_at && 'edited '}{clock(time)}</time>
                      </small>
                    </div>
                  </div>
                )}
              </div>
            )
          })}
        </div>

        {canWrite && <div className="chat-write">
          {replyTo && <blockquote><b>Reply to {replyTo.user_name}</b> {replyTo.body}<button className="link" onClick={() => setReplyTo(null)}>Cancel</button></blockquote>}
          {editing && <blockquote><b>{editing.user_id === me.id ? 'Edit your message' : `Edit the message from ${editing.user_name}`}</b> {editing.body}<button className="link" onClick={() => setEditing(null)}>Cancel</button></blockquote>}
          <WriteBox key={`${here}-${replyTo?.id}-${editing?.id}`} submit={editing ? 'Save' : 'Send'} label="Write a message" text={editing?.body} autoFocus={!!(replyTo || editing)} chat={members.filter((p) => p.id !== me.id)} send={async (body) => {
            if (editing) await api('PATCH', `/posts/${editing.id}`, { body })
            else {
              await api('POST', '/posts', { body, parent_id: replyTo?.id, discussion_id: group?.id })
              following.current = true
            }
            setReplyTo(null)
            setEditing(null)
            loaded.reload()
          }} />
        </div>}
      </section>

      {group && <aside className="chat-info" aria-label="Tasks of this group">
        <section>
          <h2>Tasks <span className="count">{done} of {groupTasks.length} done</span></h2>
          <progress max={groupTasks.length || 1} value={done} aria-label="Tasks done" />
          {groupTasks.map((t) => <Link key={t.id} to={`/tasks/${t.id}`} className="chat-row"><span className="grow">{t.title}</span><StatusMark task={t} /></Link>)}
          {!groupTasks.length && <p className="note">{isAdmin ? 'No tasks yet. Click Assign task to give one.' : 'No tasks yet'}</p>}
        </section>
      </aside>}

      {dialog === 'assign' && group && <AssignDialog group={group} members={members} close={() => setDialog(null)} />}
      {(dialog === 'new' || (dialog === 'edit' && group)) && <GroupDialog group={dialog === 'edit' ? group : undefined} close={() => setDialog(null)} saved={(id) => {
        groups.reload()
        navigate(`/discussion/${id}`)
      }} />}
    </main>
  )
}
