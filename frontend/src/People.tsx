import { useState } from 'react'
import { api, type User, useLoad } from './api.ts'
import { Avatar, Form, Hero, Icon, LoadState, okToLeave, PasswordField, roleNames, useApp } from './ui.tsx'

/** Members do not see this page, view-only admins cannot change it. The server checks that too. */
export function People() {
  const { me, loggedOut, refresh } = useApp()
  const isAdmin = me.role === 'admin'
  const loaded = useLoad<User[]>('/users', loggedOut)
  const [editing, setEditing] = useState<'new' | number | null>(null)
  const edit = (next: typeof editing) => okToLeave() && setEditing(next)

  const personForm = (user?: User) => (
    <Form submit={user ? 'Save' : 'Add person'} cancel={() => setEditing(null)} onSave={async (form) => {
      const { password, ...fields } = Object.fromEntries(form)
      const body = { ...fields, ...(password && { password }), ...(user && { active: fields.active === 'yes' }) }
      await (user ? api('PATCH', `/users/${user.id}`, body) : api('POST', '/users', body))
      setEditing(null)
      loaded.reload()
      refresh()
    }}>
      <label>Name <input name="name" required autoFocus defaultValue={user?.name} autoComplete="off" /></label>
      <label>Email <input name="email" type="email" required defaultValue={user?.email} autoComplete="off" /></label>
      <label>Role
        <select name="role" defaultValue={user?.role ?? 'member'}>
          <option value="member">Member: sees all work, updates their own</option>
          <optgroup label="Administrator">
            <option value="admin">Admin: can change everything</option>
            <option value="viewer">View-only Admin: sees everything, changes nothing</option>
          </optgroup>
        </select>
      </label>
      {user && (
        <label>Access
          <select name="active" defaultValue={user.active ? 'yes' : 'no'}>
            <option value="yes">Active</option>
            <option value="no">Inactive: cannot log in or get new work</option>
          </select>
        </label>
      )}
      <PasswordField label={user ? 'New password (leave empty to keep the current one)' : 'Password'}
        minLength={10} required={!user} autoComplete="new-password" />
    </Form>
  )

  return (
    <main>
      <Hero title="Team" icon="people"><p>Who is on the board, and what they may do</p></Hero>
      {isAdmin && <div className="toolbar"><button className="primary new-task" onClick={() => edit('new')}>Add person</button></div>}
      <LoadState loaded={loaded} />
      {loaded.data && (
        <div className="panels"><section className="panel done">
        <h2><Icon>people</Icon> Team</h2>
        <ul className="people">
          {editing === 'new' && <li>{personForm()}</li>}
          {loaded.data.map((user) => (
            <li key={user.id}>
              {editing === user.id ? personForm(user) : (
                <>
                  <Avatar {...user} />
                  <div className="grow">
                    <strong>{user.name}</strong>{user.id === me.id && ' (you)'}
                    <small>{user.email}</small>
                    </div>
                  <span className={`lozenge ${!user.active ? 'off' : user.role === 'admin' ? 'todo' : user.role === 'viewer' ? 'dates' : 'in_progress'}`}>{roleNames[user.role]}{!user.active && ', inactive'}</span>
                  {isAdmin && <button aria-label={`Edit ${user.name}`} onClick={() => edit(user.id)}>Edit</button>}
                </>
              )}
            </li>
          ))}
        </ul>
        </section></div>
      )}
    </main>
  )
}
