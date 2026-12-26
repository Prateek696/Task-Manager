import { useState } from 'react'
import { api, count, moment, type Post, useLoad } from './api.ts'
import { Avatar, Hero, Icon, LoadState, okToLeave, useApp, WriteBox } from './ui.tsx'

export function Discussion() {
  const { me, loggedOut, save } = useApp()
  const loaded = useLoad<Post[]>('/posts', loggedOut)
  const [replyTo, setReplyTo] = useState<number | null>(null)
  const posts = loaded.data ?? []
  const questions = posts.filter((p) => !p.parent_id).reverse().sort((a, b) => Number(a.solved) - Number(b.solved))
  const send = async (body: string, parent_id?: number) => {
    await api('POST', '/posts', { body, parent_id })
    loaded.reload()
  }
  const remove = (post: Post, replies: number) =>
    confirm(`Delete this ${post.parent_id ? 'reply' : `question and its ${count(replies, 'reply', 'replies')}`}? This cannot be undone.`) &&
    save('DELETE', `/posts/${post.id}`, undefined, loaded.reload)
  const mayChange = (post: Post) => me.role === 'admin' || post.user_id === me.id
  const text = (post: Post) => (
    <>
      <strong>{post.user_name}</strong>
      {post.solved && <> <span className="lozenge done">Solved</span></>}
      <small>{moment(post.created_at)}</small>
      <p className="description">{post.body}</p>
    </>
  )
  return (
    <main className="discussion">
      <Hero title="Discussion" icon="chat"><p>Stuck on something? Ask here. Everyone on the board can see it and reply.</p></Hero>
      <div className="panels">
        <section className="panel activity dates">
          <h2><Icon>edit</Icon> Ask a question</h2>
          <WriteBox submit="Ask" label="What are you having difficulty with?" send={send} />
        </section>
      </div>
      <LoadState loaded={loaded} />
      {questions.map((q) => {
        const replies = posts.filter((p) => p.parent_id === q.id)
        return (
          <article key={q.id} className={`panel activity question ${q.solved ? 'done' : 'todo'}`}>
            <div className="post">
              <Avatar name={q.user_name} colour={q.user_colour} />
              <div className="grow">{text(q)}</div>
            </div>
            {replies.length > 0 && (
              <ul className="micros">
                {replies.map((r) => (
                  <li key={r.id}>
                    <Avatar name={r.user_name} colour={r.user_colour} />
                    <div className="grow">
                      {text(r)}
                      {mayChange(r) && <button className="link danger" onClick={() => remove(r, 0)}>Delete</button>}
                    </div>
                  </li>
                ))}
              </ul>
            )}
            {replyTo === q.id ? (
              <WriteBox submit="Reply" label="Write a reply" autoFocus send={(body) => send(body, q.id)} cancel={() => setReplyTo(null)} />
            ) : (
              <div className="actions">
                <button onClick={() => okToLeave() && setReplyTo(q.id)}>Reply</button>
                {mayChange(q) && <button onClick={() => save('PATCH', `/posts/${q.id}`, { solved: !q.solved }, loaded.reload)}>{q.solved ? 'Not solved yet' : 'Mark as solved'}</button>}
                {mayChange(q) && <button className="danger" onClick={() => remove(q, replies.length)}>Delete</button>}
              </div>
            )}
          </article>
        )
      })}
      {loaded.data && !questions.length && <p className="note">No questions yet</p>}
    </main>
  )
}
