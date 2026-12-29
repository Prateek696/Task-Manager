import { useCallback, useEffect, useRef, useState } from 'react'

export type Me = { id: number; name: string; role: 'admin' | 'member' | 'viewer'; colour: string }
export type Person = { id: number; name: string; email?: string; role?: Me['role']; colour: string }
export type User = Me & { email: string; active: boolean }
export type Status = 'todo' | 'in_progress' | 'review' | 'done'
export type TaskType = 'task' | 'bug' | 'story'
export type Priority = 'high' | 'medium' | 'low'
export type Sprint = { id: number; name: string; start_date: string | null; end_date: string | null; state: 'planned' | 'active' | 'closed' }
export type Activity = {
  id: number; kind: 'comment' | 'history'; user_id: number | null; user_name: string | null; user_colour: string | null; body: string; created_at: string
}
export type Update = Omit<Activity, 'kind'> & { kind: Activity['kind'] | 'question' | 'reply'; task_id: number | null; task_title: string | null; unread: boolean; mentioned: boolean; discussion_id: number | null; discussion_name: string | null }
export type DiscussionGroup = { id: number; name: string; topic: string; members: number[] }
export type Post = { id: number; parent_id: number | null; discussion_id: number | null; user_id: number; user_name: string; user_colour: string; body: string; created_at: string; edited_at: string | null }
export type Micro = {
  id: number; task_id: number; title: string; assignee_id: number; assignee_name: string; assignee_colour: string
  planned_date: string | null; done_at: string | null
}
export type PlanItem = Micro & { task_title: string; project_id: number | null }
export type Project = { id: number; name: string; description: string; colour: string }
export type ProjectFile = { id: number; project_id: number | null; user_id: number; user_name: string; name: string; size: number; created_at: string }
export type Task = {
  id: number; title: string; description: string; status: Status; due_date: string | null; micro_tasks: Micro[]
  type: TaskType; priority: Priority; sprint_id: number | null; project_id: number | null; updated_at: string
  labels: string[]
  discussion_id: number | null
  created_at: string
  blocked: string | null // why it is stuck
}

export async function api<T = void>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response
  const file = body instanceof File
  try {
    res = await fetch(`/api${path}`, {
      method,
      headers: file ? { 'Content-Type': 'application/octet-stream', 'X-File-Name': encodeURIComponent(body.name) } : body ? { 'Content-Type': 'application/json' } : {},
      body: file ? body : body === undefined ? undefined : JSON.stringify(body),
    })
  } catch {
    throw new Error('Could not reach the server. Check your connection.')
  }
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw Object.assign(new Error(data.error ?? 'Something went wrong. Try again.'), { status: res.status })
  return data
}

export type Loaded<T> = { data?: T; error?: string; reload: () => void }

/** Loads `path`, then again every 30 seconds and when the user returns to the tab. `live` is for chats: every 4 seconds, also while typing. */
export function useLoad<T>(path: string, onLoggedOut: () => void, live = false): Loaded<T> {
  const [state, setState] = useState<{ path: string; data?: T; error?: string }>({ path })
  const latest = useRef(0)
  const reload = useCallback(async () => {
    const request = ++latest.current
    try {
      const data = await api<T>('GET', path)
      if (request === latest.current) setState({ path, data })
    } catch (err) {
      if (request !== latest.current) return
      if ((err as { status?: number }).status === 401) return onLoggedOut()
      setState((old) => ({ path, data: old.path === path ? old.data : undefined, error: (err as Error).message }))
    }
  }, [path, onLoggedOut])
  useEffect(() => {
    reload()
    const refresh = () => {
      // Never reload over a form that is being edited.
      if (!document.hidden && (live || !document.querySelector('form:not(.activity form), form[data-dirty]'))) reload()
    }
    const timer = setInterval(refresh, live ? 4000 : 30_000)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      latest.current++
      clearInterval(timer)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [reload, live])
  return state.path === path ? { ...state, reload } : { reload }
}

// Days are plain text like "2027-01-08" and the maths is in UTC, so they never shift between time zones.
const format = (options: Intl.DateTimeFormatOptions) => {
  const formatter = new Intl.DateTimeFormat('en-GB', { ...options, timeZone: 'UTC' })
  return (day: string) => formatter.format(new Date(day)).replace(',', '')
}
export const shortDay = format({ day: 'numeric', month: 'short' }) // 8 Jan
export const weekdayDay = format({ weekday: 'short', day: 'numeric', month: 'short' }) // Fri 8 Jan
export const weekdayNumber = format({ weekday: 'short', day: 'numeric' }) // Fri 8
export const fullDay = format({ weekday: 'long', day: 'numeric', month: 'long' }) // Friday 8 January
export const dayMonth = format({ day: 'numeric', month: 'long' }) // 8 January
export const monthYear = format({ month: 'long', year: 'numeric' }) // January 2027

export const addDays = (day: string, n: number) => new Date(Date.parse(day) + n * 86_400_000).toISOString().slice(0, 10)
export const monday = (day: string) => addDays(day, -((new Date(day).getUTCDay() + 6) % 7))
export const today = () => new Date().toLocaleDateString('sv-SE') // Sweden writes 2027-01-08; uses the local time zone

export const moment = (time: string) => new Date(time).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) // 8 Jan, 14:30

export const isLate = (m: Micro) => !m.done_at && m.planned_date !== null && m.planned_date < today()
export const count = (n: number, thing: string, things = `${thing}s`) => `${n} ${n === 1 ? thing : things}`
