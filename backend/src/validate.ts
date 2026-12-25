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

const taskFields: Rules = {
  title: text,
  description: optional((v) => !isText(v) && 'must be text'),
  due_date: optional(date),
}
export const newTaskRules: Rules = {
  ...taskFields,
  external_ref: optional(text),
  micro_tasks: optional((v) => (!Array.isArray(v) || v.length > 50) && 'must be a list of at most 50 micro tasks'),
}
export const editTaskRules: Rules = {
  ...taskFields,
  status: (v) => !['todo', 'in_progress', 'review', 'done'].includes(v as string) && 'must be todo, in_progress, review or done',
}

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
