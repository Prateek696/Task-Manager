import { type ChangeEvent, useEffect, useRef, useState } from 'react'
import { api, count, moment, type ProjectFile, type Project, useLoad } from './api.ts'
import { Form, Hero, Icon, LoadState, myOpenWork, MyWorkList, navigate, okToLeave, ProjectTop, Tile, useApp } from './ui.tsx'

export function ProjectDialog({ project, close }: { project?: Project; close: () => void }) {
  const { projects, setProject } = useApp()
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => dialog.current!.showModal(), [])
  return (
    <dialog ref={dialog} aria-labelledby="project" onClose={close} onCancel={(e) => !okToLeave() && e.preventDefault()}>
      <h2 id="project">{project ? 'Edit project' : 'New project'}</h2>
      <Form submit={project ? 'Save' : 'Add project'} cancel={close} onSave={async (form) => {
        const body = Object.fromEntries(form)
        const id = project ? project.id : (await api<{ id: number }>('POST', '/projects', body)).id
        if (project) await api('PATCH', `/projects/${id}`, body)
        else setProject(id)
        close()
        projects.reload()
      }}>
        <label>Name <input name="name" required autoFocus maxLength={60} defaultValue={project?.name} /></label>
        <label>What is it about? <input name="description" maxLength={200} defaultValue={project?.description} /></label>
      </Form>
    </dialog>
  )
}

export function Projects() {
  const { me, projects, tasks, setProject, save } = useApp()
  const [editing, setEditing] = useState<Project | 'new' | null>(null)
  const isAdmin = me.role === 'admin'
  return (
    <main>
      <Hero title="Projects" icon="folder"><p>Each project has its own board, list, timeline and files</p></Hero>
      <div className="toolbar">
        <button onClick={() => {
          setProject(null)
          navigate('/')
        }}>See the tasks of all projects</button>
        {isAdmin && <button className="primary new-task" onClick={() => setEditing('new')}><Icon>+</Icon> Add project</button>}
      </div>
      <LoadState loaded={projects} />
      {projects.data?.length === 0 && <p className="note">No projects yet</p>}
      <div className="panels projects">
        {projects.data?.map((p) => {
          const mine = tasks.data?.filter((t) => t.project_id === p.id) ?? []
          const done = mine.filter((t) => t.status === 'done').length
          return (
            <section key={p.id} className="panel" aria-label={p.name}>
              <div className="who"><Tile project={p} /><div className="grow"><h2>{p.name}</h2><small>{p.description}</small></div></div>
              <progress max={mine.length || 1} value={done} aria-label="Tasks done" />
              <small>{done} of {count(mine.length, 'task')} done</small>
              <div className="actions">
                <button className="primary" aria-label={`Open ${p.name}`} onClick={() => {
                  setProject(p.id)
                  navigate('/')
                }}>Open</button>
                {isAdmin && <button aria-label={`Edit ${p.name}`} onClick={() => setEditing(p)}>Edit</button>}
                {isAdmin && <button className="danger" aria-label={`Delete ${p.name}`} onClick={() => confirm(`Delete the project ${p.name}? Its tasks and files stay, without a project.`)
                  && save('DELETE', `/projects/${p.id}`, undefined, () => {
                    projects.reload()
                    tasks.reload()
                  })}>Delete</button>}
              </div>
            </section>
          )
        })}
      </div>
      {editing && <ProjectDialog project={editing === 'new' ? undefined : editing} close={() => setEditing(null)} />}
    </main>
  )
}

export function MyTasks() {
  const { me, tasks } = useApp()
  const mine = myOpenWork(tasks.data ?? [], me.id)
  return (
    <main>
      <Hero title="My Tasks" icon="done"><p>{mine.length ? `You have ${count(mine.length, 'micro task')} to do` : 'You have nothing left to do right now'}</p></Hero>
      <LoadState loaded={tasks} />
      {mine.length > 0 && <div className="panels"><section className="panel in_progress"><h2><Icon>person</Icon> To do</h2><MyWorkList work={mine} /></section></div>}
    </main>
  )
}

const size = (bytes: number) => (bytes < 1e6 ? `${Math.max(1, Math.round(bytes / 1000))} KB` : `${(bytes / 1e6).toFixed(1)} MB`)

export function Files() {
  const { me, project, loggedOut, save } = useApp()
  const loaded = useLoad<ProjectFile[]>('/files', loggedOut)
  const files = loaded.data?.filter((f) => !project || f.project_id === project.id)
  const [busy, setBusy] = useState(false)
  async function send(e: ChangeEvent<HTMLInputElement>) {
    const input = e.target
    setBusy(true)
    for (const file of input.files!) if (!(await save('POST', `/files${project ? `?project=${project.id}` : ''}`, file, loaded.reload))) break
    input.value = '' // so the same file can be chosen again
    setBusy(false)
  }
  return (
    <main>
      <ProjectTop current="Files" />
      <LoadState loaded={loaded} />
      <div className="panels">
        <section className="panel in_progress">
          <h2><Icon>file</Icon> Files</h2>
          {me.role !== 'viewer' && <label className="upload">{busy ? 'Uploading…' : 'Add files, at most 5 MB each'} <input type="file" multiple disabled={busy} onChange={send} /></label>}
          <ul className="micros">
            {files?.map((f) => (
              <li key={f.id}>
                <Icon>file</Icon>
                <div className="grow"><a href={`/api/files/${f.id}`} download={f.name}>{f.name}</a><small>{size(f.size)}, {f.user_name}, {moment(f.created_at)}</small></div>
                {(me.role === 'admin' || (me.role === 'member' && me.id === f.user_id)) && (
                  <button className="danger" aria-label={`Delete ${f.name}`} onClick={() => confirm(`Delete ${f.name}? This cannot be undone.`) && save('DELETE', `/files/${f.id}`, undefined, loaded.reload)}>Delete</button>
                )}
              </li>
            ))}
          </ul>
          {files?.length === 0 && <p className="note">No files yet</p>}
        </section>
      </div>
    </main>
  )
}
