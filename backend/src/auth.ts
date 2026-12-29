import { createHash, timingSafeEqual } from 'node:crypto'
import bcrypt from 'bcryptjs'
import type { CookieOptions, Request, RequestHandler, Response } from 'express'
import { pool } from './db.ts'
import { emailKey, fail } from './validate.ts'

export type User = { id: number; name: string; role: 'admin' | 'member'; colour: string }

const WEEK = 7 * 24 * 60 * 60 * 1000
const BLOCK = 15 * 60 * 1000
// Browsers refuse a Secure cookie on plain http, so it is off only when APP_URL says http:// (local network use).
const secure = !process.env.APP_URL?.startsWith('http://')
const cookie: CookieOptions = { httpOnly: true, secure, sameSite: 'lax', signed: true }

const sha256 = (value: string) => createHash('sha256').update(value).digest()
// Part of the session, so a password reset ends the old sessions.
const fingerprint = (passwordHash: string) => sha256(passwordHash).toString('hex').slice(0, 16)

export function startSession(res: Response, id: number, passwordHash: string) {
  res.cookie('session', `${id}.${Date.now() + WEEK}.${fingerprint(passwordHash)}`, { ...cookie, maxAge: WEEK })
}

// shortcut: kept in memory, move to the database when more than one copy of the app runs
const failures = new Map<string, { count: number; until: number }>()
const unknownUserHash = bcrypt.hashSync('no such user', 12)

export const login: RequestHandler = async (req, res) => {
  const email = emailKey(req.body?.email)
  const password = req.body?.password
  if (!email || email.includes('\0') || typeof password !== 'string') throw fail(400, 'Enter your email and password')

  const now = Date.now()
  for (const [key, entry] of failures) if (entry.until < now) failures.delete(key)
  const key = `${email} ${req.ip}`
  const entry = failures.get(key) ?? { count: 0, until: 0 }
  if (entry.count >= 10) throw fail(429, 'Too many failed logins. Try again in 15 minutes.')
  // Counted before the slow check, so guesses sent at the same time cannot slip past the limit.
  failures.set(key, { count: entry.count + 1, until: now + BLOCK })

  const { rows } = await pool.query('select * from users where email = $1 and active', [email])
  // Always compare, so the response time does not reveal which emails exist.
  const correct = await bcrypt.compare(password, rows[0]?.password_hash ?? unknownUserHash)
  if (!rows[0] || !correct) {
    // Shows whether TRUST_PROXY is right: ip must be the visitor's own address.
    console.warn('Failed login', { ip: req.ip, forwardedFor: req.get('x-forwarded-for') })
    throw fail(401, 'Wrong email or password')
  }

  failures.delete(key)
  startSession(res, rows[0].id, rows[0].password_hash)
  res.json(publicUser(rows[0]))
}

// shortcut: a copied cookie still works until it expires, add a sessions table if that matters
export const logout: RequestHandler = (_req, res) => {
  res.clearCookie('session', cookie).status(204).end()
}

const publicUser = ({ id, name, role, colour }: User): User => ({ id, name, role, colour })

/** Finds out who is calling: a logged-in user, or the Claude token. */
export const identify: RequestHandler = async (req, res, next) => {
  const header = req.get('authorization')
  if (header) {
    if (!timingSafeEqual(sha256(header), sha256(`Bearer ${process.env.CLAUDE_API_TOKEN}`))) throw fail(401, 'Wrong token')
    res.locals.role = 'token'
    return next()
  }
  const [id, expires, print] = String(req.signedCookies.session || '').split('.')
  if (Number(expires) > Date.now()) {
    const { rows } = await pool.query('select * from users where id = $1 and active', [id])
    if (rows[0] && fingerprint(rows[0].password_hash) === print) {
      res.locals.user = publicUser(rows[0])
      res.locals.role = rows[0].role
      return next()
    }
  }
  throw fail(401, 'You are not logged in')
}

/** A view-only admin may read whatever an admin may read. Anything that writes must name them. */
export const allow = (...roles: ('admin' | 'member' | 'token' | 'viewer')[]): RequestHandler => (req, res, next) => {
  if (res.locals.role === 'viewer' && req.method === 'GET' && roles.includes('admin')) return next()
  if (!roles.includes(res.locals.role)) throw fail(403, 'You are not allowed to do this')
  next()
}

/** A member may send only these fields. */
export function memberMaySendOnly(fields: string[], req: Request, res: Response) {
  if (res.locals.role === 'member' && Object.keys(req.body ?? {}).some((key) => !fields.includes(key))) {
    throw fail(403, `Members can change only: ${fields.join(', ')}`)
  }
}
