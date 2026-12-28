type Rule = (value: unknown) => string | false
type Rules = Record<string, Rule>

export const fail = (status: number, message: string) => Object.assign(new Error(message), { status })

// Postgres cannot store the zero character in text.
const isText = (v: unknown): v is string => typeof v === 'string' && !v.includes('\0')
const text: Rule = (v) => (!isText(v) || !v.trim()) && 'must be text and not empty'
const optional = (rule: Rule): Rule => (v) => v !== null && rule(v)

export function isDate(v: unknown): v is string {
  if (typeof v !== 'string' || !/^[12]\d{3}-\d\d-\d\d$/.test(v)) return false
  const date = new Date(`${v}T00:00:00Z`)
  return !isNaN(date.getTime()) && date.toISOString().startsWith(v) // rejects 30 February
}
const date: Rule = (v) => !isDate(v) && 'must be a real date like 2027-01-08'

const idOf = (thing: string): Rule => (v) => !(Number.isInteger(v) && Number(v) > 0 && Number(v) < 1e9) && `must be the number of ${thing}`
const oneOf = (...allowed: string[]): Rule => (v) => !allowed.includes(v as string) && `must be one of: ${allowed.join(', ')}`

const status: Rule = (v) => !['todo', 'in_progress', 'review', 'done'].includes(v as string) && 'must be todo, in_progress, review or done'
const taskFields: Rules = {
  title: text,
  type: oneOf('task', 'bug', 'story'),
  priority: oneOf('high', 'medium', 'low'),
  labels: (v) => !(Array.isArray(v) && v.length <= 10 && v.every((l) => !text(l) && l.length <= 30 && !l.includes(','))) &&
    'must be a list of at most 10 labels, each at most 30 characters and without commas',
  sprint_id: optional(idOf('a sprint')),
  project_id: optional(idOf('a project')),
  description: optional((v) => !isText(v) && 'must be text'),
  due_date: optional(date),
}
export const newTaskRules: Rules = {
  ...taskFields,
  status,
  discussion_id: optional(idOf('a discussion group')),
  external_ref: optional(text),
  micro_tasks: optional((v) => (!Array.isArray(v) || v.length > 50) && 'must be a list of at most 50 micro tasks'),
}
export const editTaskRules: Rules = {
  ...taskFields,
  before_id: optional(idOf('a task')), // where to put it in the order, null for the end
  blocked: optional((v) => text(v) || ((v as string).length > 300 && 'must be at most 300 characters')),
  status,
}

export const projectRules: Rules = {
  name: (v) => text(v) || ((v as string).length > 60 && 'must be at most 60 characters'),
  description: (v) => !(isText(v) && v.length <= 200) && 'must be text of at most 200 characters',
}
export const newSprintRules: Rules = { name: text }
export const editSprintRules: Rules = {
  name: text,
  start_date: optional(date),
  end_date: optional(date),
  state: oneOf('active', 'closed'),
}
export const limitRules: Rules = {
  max: optional((v) => !(Number.isInteger(v) && Number(v) >= 1 && Number(v) <= 99) && 'must be a whole number from 1 to 99'),
}
export const discussionRules: Rules = { name: projectRules.name, topic: projectRules.description, members: (v) => !(Array.isArray(v) && v.length <= 500 && v.every((id) => !idOf('a person')(id))) && 'must be a list of the numbers of people' }
export const commentRules: Rules = {
  body: (v) => text(v) || ((v as string).length > 5000 && 'must be at most 5000 characters'),
}
export const newPostRules: Rules = { ...commentRules, parent_id: idOf('a message'), discussion_id: idOf('a discussion group') }

export const emailKey = (v: unknown) => (typeof v === 'string' ? v.trim().toLowerCase() : '')

export const newMicroRules = (people: Map<string, number>): Rules => ({
  title: text,
  assignee_email: (v) => !people.has(emailKey(v)) && 'no active person with this email',
  planned_date: optional(date),
  estimate_hours: optional((v) => !(typeof v === 'number' && v > 0 && v <= 24) && 'must be more than 0 and at most 24'),
})
export const editMicroRules = (people: Map<string, number>): Rules => ({
  ...newMicroRules(people),
  done: (v) => typeof v !== 'boolean' && 'must be true or false',
})

// bcrypt ignores everything after 72 bytes.
export const passwordProblem = (v: unknown) =>
  (typeof v !== 'string' || v.length < 10 || Buffer.byteLength(v) > 72) && 'must be 10 to 72 characters'

export const newPersonRules: Rules = {
  name: text,
  email: (v) => !(isText(v) && /^\S+@\S+$/.test(v.trim())) && 'must be an email address',
  role: (v) => v !== 'admin' && v !== 'member' && 'must be admin or member',
  password: passwordProblem,
}
export const editPersonRules: Rules = {
  ...newPersonRules,
  active: (v) => typeof v !== 'boolean' && 'must be true or false',
}

/** Returns every problem in `body`, each starting with the path of the wrong field. */
export function findProblems(body: unknown, rules: Rules, required: string[], path = ''): string[] {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return [`${path || 'body'}: must be an object`]
  const at = path && `${path}.`
  const problems = required.filter((key) => !(key in body)).map((key) => `${at}${key}: is required`)
  for (const [key, value] of Object.entries(body)) {
    const problem = Object.hasOwn(rules, key) ? rules[key](value) : 'unknown field'
    if (problem) problems.push(`${at}${key}: ${problem}`)
  }
  return problems
}

export function check(problems: string[]) {
  if (problems.length) throw fail(400, problems.join('\n'))
}
