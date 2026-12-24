/**
 * FILE: packages/server/supabase/functions/_shared/clean-text.ts
 * PURPOSE: What a log line, a Sentry event or a stored error may say. An address becomes its host,
 *          a key, a token and an e-mail address are taken out, a long text is cut. Routes, GitHub
 *          links and our own ids stay, so an error can still be worked on. An id stays in a field
 *          named as one and in an admin path; elsewhere it could be a share link or an invitation.
 *          A field named after a password, a token or a key keeps its name only.
 *
 * A failed fetch writes its whole address into the error text, and the address of a chat webhook
 * is its key. A failed database read has its search values in the address.
 *
 * Imports nothing that logs: logger.ts and sentry.ts use it.
 */

import { sanitizeLlmError } from './llm-error-sanitize.ts'
import { scrubCode } from './pii-scrubber.ts'

/** The cost of cleaning grows with the length, so a text is cut first. */
const MAX_TEXT = 8_000
const MAX_DEPTH = 8
const REDACTED = '[redacted]'

const ADDRESS = /\b(?:https?|wss?|postgres(?:ql)?|rediss?|mysql|mongodb(?:\+srv)?|amqps?):\/\/[^\s"<>`]+/gi
/** Characters after an address that belong to the sentence around it. */
const AFTER_ADDRESS = /[)\]}'.,;:!]+$/
/** The same webhook addresses written without https:// in front, and not cut yet. */
const BARE_WEBHOOK = /\b(hooks\.slack\.com|discord(?:app)?\.com\/api|api\.telegram\.org|webhook\.office\.com)\/(?!…)[^\s"<>`]+/gi

/** "key", "token", "secret", "password" or "credential", and what may stand between it and the value. */
const NAMED = String.raw`((?:[Kk]ey|KEY|[Tt]oken|TOKEN|[Ss]ecret|SECRET|[Pp]assword|PASSWORD|[Cc]redential|CREDENTIAL)["']?(?: is| was)?\s{0,3}[:=]?\s{0,3}["']?)`
/** The whole value, not the first part of a longer one: a login token has shapes of its own. */
const WHOLE = String.raw`(?![A-Za-z0-9+/_-]|\.[A-Za-z0-9])`
const NAMED_HEX = new RegExp(`${NAMED}[A-Fa-f0-9]{32,}${WHOLE}`, 'g')
const NAMED_MIXED = new RegExp(`${NAMED}(?=[A-Za-z0-9+/_-]{0,200}[A-Z])(?=[A-Za-z0-9+/_-]{0,200}[a-z])(?=[A-Za-z0-9+/_-]{0,200}\\d)[A-Za-z0-9+/_-]{32,}={0,2}${WHOLE}`, 'g')

/** The start of "password: …". The bracket is closed where it is used. */
const PASSWORD = String.raw`\b((?:pass(?:word|wd|phrase)|pwd)["']?\s{0,3}[:=]\s{0,3}`
const NO_PASSWORD = String.raw`\[redacted\]|(?:required|missing|empty|invalid|incorrect|wrong|expired|weak|too|must|is|was|not|cannot|should|null|undefined|true|false)(?=[\s"',.;)}]|$)`

const KEYS: Array<[RegExp, string]> = [
  // A private key block. A cut text may not have the last line of it.
  [/-----BEGIN [A-Z ]{0,30}PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END [A-Z ]{0,30}PRIVATE KEY(?: BLOCK)?-----|$)/g, '[private key]'],
  // Telegram bot token: the bot's number, a colon, 35 characters.
  [/(?<!\d)\d{6,12}:[A-Za-z0-9_-]{30,}/g, REDACTED],
  // Our own keys. The name of a job or a function stays: words and short numbers.
  [/\bmushi_(?!(?:[a-z]{1,20}|\d{1,8})(?:_(?:[a-z]{1,20}|\d{1,8}))*(?![A-Za-z0-9_-]))(?=[A-Za-z_-]*\d)[A-Za-z0-9_-]{24,}/g, `mushi_${REDACTED}`],
  // Resend: eight characters and a second part, or a mix that no name has.
  [/\bre_(?:[A-Za-z0-9]{8}_[A-Za-z0-9]{20,}|(?=[a-z0-9_]{0,200}[A-Z])(?=[A-Z0-9_]{0,200}[a-z])(?=[A-Za-z_]{0,200}\d)[A-Za-z0-9_]{16,})/g, `re_${REDACTED}`],
  [/\b(gh[opsur]_|whsec_|lin_(?:api|oauth|wh)_|sb_(?:secret|publishable)_|sbp_|sntry[su]_|npm_|xapp-|xox[a-z]-|glpat-)[A-Za-z0-9_=.-]{16,}/g, `$1${REDACTED}`],
  // More services by the start of their keys. A digit is asked for, so a name in words stays.
  [/\b(ATATT3|ATCTT3|ATBB|ya29\.|GOCSPX-|1\/\/0|AQ\.|A21AA|dckr_pat_)(?=[A-Za-z_-]{0,200}\d)[A-Za-z0-9_-]{20,}/g, `$1${REDACTED}`],
  [/\b(vc[pkiar]_|gsk_|xai-|hf_|pplx-|r8_|sk_(?:live_|test_)?|appl_|goog_|ph[cx]_|ntn_|cs_(?:live|test)_)(?=[A-Za-z]{0,200}\d)[A-Za-z0-9]{20,}/g, `$1${REDACTED}`],
  [/\b(rk1_)[a-f0-9]{32,}/gi, `$1${REDACTED}`],
  [/\b((?:TEST|PROD)_)(?=[A-Za-z_-]{0,200}\d)(?=[A-Z0-9_-]{0,200}[a-z])[A-Za-z0-9_-]{30,}/g, `$1${REDACTED}`],
  // Stripe: the id of the payment stays, the part that opens it goes.
  [/\b((?:pi|seti)_[A-Za-z0-9]{8,64}_secret_)[A-Za-z0-9]{10,}/g, `$1${REDACTED}`],
  // Discord bot token: three parts.
  [/\b[MNO][A-Za-z0-9_-]{22,28}\.[A-Za-z0-9_-]{6}\.[A-Za-z0-9_-]{27,45}/g, REDACTED],
  // No known start: after the word that says what it is. A commit id has no such word before it.
  [NAMED_HEX, `$1${REDACTED}`],
  [NAMED_MIXED, `$1${REDACTED}`],
  [/\b(Basic\s+)(?=[A-Za-z]*[0-9+/=])[A-Za-z0-9+/=]{12,}/gi, `$1${REDACTED}`],
  // A password also after a colon, whole when it stands in quotes. "password: required" is a sentence.
  [new RegExp(String.raw`${PASSWORD}(["']))(?!${NO_PASSWORD})(?:\\.|(?!\2)[^\n\\]){1,500}`, 'gi'), `$1${REDACTED}`],
  [new RegExp(String.raw`${PASSWORD})(?!${NO_PASSWORD})[^\s"',;&]+`, 'gi'), `$1${REDACTED}`],
  // token=…, "client_secret": "…". A colon without quotes is a sentence ("invalid token: expired").
  [/\b((?:[a-z]{1,20}_)?(?:token|secret|password|signature|api_?key))(=["']?|["']\s*:\s*["'])[^\s"'&,;]{6,}/gi, `$1$2${REDACTED}`],
]

/** Texts that quote an AI answer or another value that was read. A long one runs to the end of the text. */
const QUOTED: Array<[RegExp, string | ((found: string) => string)]> = [
  [/\b(Type validation failed|JSON parsing failed)\b[^:]{0,200}: (?:Value|Text): [\s\S]*/g, '$1 (the answer is left out)'],
  // A list of Zod issues: each names the value it got. The rules stay.
  [/(?:^\s*|\bZodError: )\[\s*\{\s*"(?:code|received|expected|validation|origin)"\s*:[\s\S]*/, (found) =>
    `ZodError: ${[...new Set([...found.matchAll(/"code"\s*:\s*"(\w{1,40})"/g)].map((m) => m[1]))].join(', ')} (the values are left out)`],
  [/\b(Unexpected token )[\s\S]{1,80}?( is not valid JSON)/g, '$1…$2'],
]

/** To the end of the text, but not into the stack below it. */
const REST = String.raw`[\s\S]*?(?=\n\s+at |$)`
const refused = (pattern: string) => new RegExp(pattern, 'g')

/**
 * What Postgres and PostgREST say about a refused row or search: the code, table, column and rule
 * stay, the value goes. A caller may have cut the text, so a value without its closing mark goes too.
 */
const REFUSED: Array<[RegExp, string]> = [
  [refused(String.raw`\bFailing row contains \((?!…)${REST}`), 'Failing row contains (…)'],
  // Key (email)=(someone) already exists. The column can be an expression: Key (lower(email))=(…).
  [refused(String.raw`\b([Kk]ey \([^=]{1,200}?\)=\()(?!…)(?:[\s\S]*(\) (?:already exists|is not present|is still referenced|conflicts with|is duplicated))|${REST})`), '$1…$2'],
  [refused(String.raw`\b(invalid input (?:syntax for type|value for enum) [^:"]{1,80}: )"${REST}`), '$1"…"'],
  [refused(String.raw`\b(field value out of range: |syntax error in tsquery: |invalid (?:value|byte sequence) for [^:]{1,60}: )"${REST}`), '$1"…"'],
  [/\bvalue "[\s\S]*"( is out of range)/g, 'value "…"$1'],
  [/\bToken "[\s\S]*"( is invalid)/g, 'Token "…"$1'],
  [/\b(but found )"[\s\S]*"/g, '$1"…"'],
  [refused(String.raw`\b(failed to parse [a-z ]{1,40} )\(${REST}`), '$1(…)'],
  [/\b(unexpected )(?:"[\s\S]*?"|'[\s\S]*?')( expecting )/g, '$1"…"$2'],
]

/** The details and hints that name a table, a column, a function or a number of rows, after cleaning. */
const KNOWN_DETAIL = new RegExp(`^(?:${[
  String.raw`Failing row contains \(…\)$`,
  String.raw`Key \([^=]{1,200}\)=\(…`,
  String.raw`(?:Results contain|The result contains) \d+ rows`,
  'canceling statement due to ',
  'Searched for ',
  'Perhaps you meant ',
  'No (?:function|operator) matches ',
  String.raw`Process \d+ waits for `,
  '(?:TypeError|TimeoutError|AbortError|FetchError)\\b',
  // Our own schema: a column, a table, the relations PostgREST can choose from, how a list is written.
  String.raw`There is a column named "\w{1,64}" in table "\w{1,64}", but it cannot be referenced from this part of the query\.$`,
  String.raw`Try changing '[\w!:]{1,130}' to one of the following: [\w!:', ]{1,1000}\. Find the desired relationship in the 'details' key\.$`,
  String.raw`Array value must start with "\{" or dimension information\.$`,
  'dashboard read: ', // api/routes/dashboard.ts says which read it was
].join('|')})`)

/** `details` or `hint` of a database error. A shape not known here may quote the row, so only its length stays. */
export function cleanDbDetail(value: unknown): string | null {
  if (typeof value !== 'string' || !value) return null
  const text = cleanText(value)
  return KNOWN_DETAIL.test(text) ? text : `(${value.length} characters left out)`
}

const UUID = '[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}'
const ONLY_UUID = new RegExp(`^${UUID}$`, 'i')
/** One of our routes with what was asked of it, or a UUID outside one. */
const ROUTE_OR_ID = new RegExp(`((?:/functions/v1)?(?:/[a-z0-9-]+)?/v1/[^\\s"'<>\`?#,;()\\[\\]{}|\\\\]+)(\\?[^\\s"'<>\`]+)?|\\b${UUID}\\b`, 'gi')
const ADMIN_ROUTE = /^(?:\/functions\/v1)?(?:\/[a-z0-9-]+)?\/v1\/(?:admin|internal)\//
const WORDS = /^[a-z]{1,20}(?:[-_.][a-z]{1,20})*$/i

/** A field whose name says it holds an id, and not one that opens something. */
function namesAnId(name: string): boolean {
  return /(?:^id|[a-z0-9]Ids?|_ids?)$/.test(name) && !/token|secret|key|code|invit|session|share/i.test(name)
}

/** An id of ours in a field named as one: it may stay as it is. */
export function isOurId(field: string, value: string): boolean {
  return ONLY_UUID.test(value) && namesAnId(field)
}

/** The last words of a field name that say its value opens something. `dedupe_key` and `max_tokens` do not. */
const OPENS = /(?:^|_)(?:authorization|cookies?|password|passwd|pwd|passphrase|secret|(?:access|refresh|reporter)?token|bearer|jwt|credentials?|(?:api|private|secret|service|access|signing|encryption)_?key|service_?role(?:_?key)?)$/

/** A field whose value is left out whatever it looks like. A yes or no may stay: hasGithubToken. */
export function isSecretField(field: string, value: unknown): boolean {
  if (value === undefined || value === null || typeof value === 'boolean') return false
  return OPENS.test(field.replace(/([a-z0-9])(?=[A-Z])/g, '$1_').replace(/[-\s.]+/g, '_').toLowerCase())
}

/** A path without its long parts. The words stay, and in an admin path the UUIDs too. */
function cleanPath(path: string): string {
  const admin = ADMIN_ROUTE.test(path)
  return path.split('/').map((part) =>
    ONLY_UUID.test(part) ? (admin ? part : '<id>') : part.length >= 16 && !WORDS.test(part) ? '<id>' : part).join('/')
}

let keepPath: Set<string> | undefined

/** Hosts whose path says where to look and holds no key: this server, its console, GitHub. */
function hostsWithPath(): Set<string> {
  if (keepPath) return keepPath
  keepPath = new Set(['github.com', 'api.github.com', 'kensaur.us', 'mushi.kensaur.us'])
  for (const name of ['SUPABASE_URL', 'SUPABASE_PUBLIC_URL', 'MUSHI_CONSOLE_URL', 'ADMIN_BASE_URL', 'MUSHI_PUBLIC_ORIGIN']) {
    try {
      keepPath.add(new URL(Deno.env.get(name) ?? '').host)
    } catch { /* not set, no permission to read it, or no address */ }
  }
  return keepPath
}

/** Scheme and host of an address; the path too for a host of our own. Never a login, a query or a fragment. */
export function cleanAddress(address: string): string {
  const [, scheme, authority, path] = /^([a-z+]+:\/\/)([^/\\?#]*)([^?#]*)/i.exec(address) ?? []
  if (scheme === undefined || authority === undefined || path === undefined) return REDACTED
  const host = authority.slice(authority.lastIndexOf('@') + 1)
  const rest = address.length > scheme.length + authority.length + path.length ? '?…' : ''
  if (hostsWithPath().has(host.toLowerCase())) return `${scheme}${host}${/(?:^|\.)github\.com$/i.test(host) ? path : cleanPath(path)}${rest}`
  return `${scheme}${host}${path.length > 1 || rest ? '/…' : ''}`
}

/** The start of a long text, up to a break: half a key would no longer look like one. */
function cut(text: string): string {
  if (text.length <= MAX_TEXT + 50) return text // 50: the note below, so a cut text is not cut again
  const start = text.slice(0, MAX_TEXT)
  const end = Math.max(start.lastIndexOf(' '), start.lastIndexOf('\n'), start.lastIndexOf('"'), start.lastIndexOf(','))
  return `${start.slice(0, Math.max(end, 0))} … (${text.length} characters)`
}

/** A text for the log, Sentry or a table. Cleaning it twice changes nothing. */
export function cleanText(value: unknown): string {
  let text = cut(typeof value === 'string' ? value : value instanceof Error ? value.message : String(value))
  if (!text) return text
  const after = (found: string) => AFTER_ADDRESS.exec(found.slice(-8))?.[0] ?? ''
  text = text.replace(ADDRESS, (found) => cleanAddress(found.slice(0, found.length - after(found).length)) + after(found))
  text = text.replace(BARE_WEBHOOK, (found, host: string) => `${host}/…${after(found)}`)
  for (const [quoted, instead] of QUOTED) text = text.replace(quoted, instead as string)
  for (const [value, instead] of REFUSED) text = text.replace(value, instead)
  for (const [key, instead] of KEYS) text = text.replace(key, instead)
  text = text.replace(ROUTE_OR_ID, (_found, route?: string, asked?: string) => (route ? cleanPath(route) + (asked ? `?…${after(asked)}` : '') : '<id>'))
  return scrubCode(sanitizeLlmError(text))
}

/** The fields of a record with their names cleaned: a list can be kept by address or by id. No field gets lost. */
export function cleanNames<T>(fields: Array<[string, T]>): Array<[string, T]> {
  const taken = new Set<string>()
  return fields.map(([name, value]) => {
    const clean = /^[A-Za-z_.-]{1,64}$/.test(name) ? name : cleanText(name)
    let free = clean
    for (let n = 2; taken.has(free); n++) free = `${clean} (${n})`
    taken.add(free)
    return [free, value]
  })
}

/** Every text inside a value, cleaned; a field named after a key keeps its name only. An error keeps its name, message and stack. */
export function cleanDeep(value: unknown, depth = 0, field = ''): unknown {
  if (isSecretField(field, value)) return REDACTED
  if (typeof value === 'string') return isOurId(field, value) ? value : cleanText(value)
  if (value === null || typeof value !== 'object') return value
  if (depth >= MAX_DEPTH) return '[deeper]'
  if (value instanceof Error) return { name: value.name, message: cleanText(value.message), stack: value.stack && cleanText(value.stack) }
  if (Array.isArray(value)) return value.map((item) => cleanDeep(item, depth + 1, field))
  return Object.fromEntries(cleanNames(Object.entries(value).map(([key, item]) => [key, cleanDeep(item, depth + 1, key)])))
}
