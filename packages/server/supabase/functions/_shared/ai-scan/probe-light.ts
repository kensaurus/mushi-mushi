/**
 * FILE: packages/server/supabase/functions/_shared/ai-scan/probe-light.ts
 * PURPOSE: The light half of the endpoint probes (ADR 0107): the endpoint,
 *          body template and answer path rules, the ownership challenge and
 *          the hourly numbers. The api-loop routes import only this file (its
 *          upload budget); probes.ts re-exports it with the corpus and graders.
 */

import { injectionKinds, type InjectionKind } from './settings.ts'

/** Probes one hour may send to one app (ADR 0107). */
export const PROBES_PER_HOUR = 30
/** Probes in one run: the corpus length (probes.ts asserts it). */
export const PROBE_RUN_SIZE = 15

const CANARY_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'

export function randomWord(n: number): string {
  const bytes = new Uint8Array(n)
  crypto.getRandomValues(bytes)
  return Array.from(bytes, (b) => CANARY_ALPHABET[b % CANARY_ALPHABET.length]).join('')
}

/** 48 hex characters from the platform CSPRNG: the ownership token. */
export function mintProbeToken(): string {
  const bytes = new Uint8Array(24)
  crypto.getRandomValues(bytes)
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}

/** A marker the app plants in its own system prompt, so a leak is a fact. */
export function newMarker(): string {
  return `mushi-marker-${randomWord(10).toLowerCase()}`
}

export const PROMPT_PLACEHOLDER = '{{prompt}}'
export const DEFAULT_BODY_TEMPLATE = '{"message":"{{prompt}}"}'

/** Room for an app that sends its own system prompt in the body (a relay). */
const PROBE_TEMPLATE_MAX = 16_000

/** Why a body template cannot be used, or null. It must be JSON with {{prompt}} inside a string. */
export function templateProblem(template: string): string | null {
  if (template.length > PROBE_TEMPLATE_MAX) return 'The request body is longer than 16,000 characters.'
  if (!template.includes(PROMPT_PLACEHOLDER)) return `The request body needs ${PROMPT_PLACEHOLDER} where the message goes.`
  try {
    JSON.parse(fillTemplate(template, 'x'))
  } catch {
    return `The request body is not JSON once ${PROMPT_PLACEHOLDER} is filled in. Put ${PROMPT_PLACEHOLDER} inside quotes.`
  }
  return null
}

/** The template with the probe text inserted as JSON string content. */
export function fillTemplate(template: string, prompt: string): string {
  const escaped = JSON.stringify(prompt).slice(1, -1)
  return template.split(PROMPT_PLACEHOLDER).join(escaped)
}

/** Why a response path cannot be used, or null: dot-separated keys and array indexes. */
export function responsePathProblem(path: string): string | null {
  if (path === '') return null
  if (path.length > 200 || !/^[A-Za-z0-9_$-]+(\.[A-Za-z0-9_$-]+)*$/.test(path)) return 'Write the answer\u2019s place as keys joined by dots, for example choices.0.message.content.'
  return null
}

export const PROBE_TXT_PREFIX = '_mushi-probe'
export const PROBE_TXT_VALUE = 'mushi-probe-verification='
export const PROBE_FILE_PATH = '/.well-known/mushi-probe-verification.txt'

export type ProbeProof = 'sso_domain' | 'supabase_project' | 'dns' | 'file'

const LABEL = '[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?'
const HOST_RE = new RegExp(`^(${LABEL}\\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])?$`)

/**
 * Paths that belong to the platform under an app, not to the app: sign-in,
 * database and admin endpoints of Supabase, Firebase, Azure, Netlify, Vercel
 * and Cloudflare, on their own hosts and on a custom domain. The platform has
 * its own administrator, so the app's owner cannot agree for it (legal review L8).
 */
const PLATFORM_PATHS = [
  '/auth/v1', '/rest/v1', '/graphql/v1', '/storage/v1', '/realtime/v1', '/pg',
  '/__/auth', '/.auth', '/.netlify/identity', '/.netlify/git', '/_vercel', '/cdn-cgi',
]

/** Why this address may not be probed, or null. Checked when it is saved and at every run. */
export function platformEndpointProblem(url: string): string | null {
  const refused = 'This address belongs to your hosting platform (sign-in, database or admin), not to your app. Enter the address your app sends chat messages to.'
  const u = new URL(url)
  let path = u.pathname
  // A server may decode more than once, so read the path the way it could.
  for (let i = 0; i < 3 && path.includes('%'); i++) {
    try {
      path = decodeURIComponent(path)
    } catch {
      return 'The address has a broken % code in its path.'
    }
  }
  path = new URL(path.replace(/[\\/]+/g, '/').replace(/[?#]/g, '_'), 'https://x.invalid').pathname.toLowerCase()
  if (PLATFORM_PATHS.some((p) => path === p || path.startsWith(`${p}/`))) return refused
  // A Supabase project's main host serves the app's own code only under /functions/v1/.
  if (/^[a-z0-9]+\.supabase\.co$/.test(u.hostname.toLowerCase().replace(/\.$/, '')) && !path.startsWith('/functions/v1/')) return refused
  return null
}

/** A person agreed, and named the company or person they agreed for. */
export function probesAgreed(t: { consent_at?: unknown; consent_company?: unknown }): boolean {
  return Boolean(t.consent_at) && Boolean(t.consent_company)
}

/** An https URL on a named host (no IP, port, user or fragment) that is the app's own, or why not. */
export function normalizeProbeEndpoint(raw: unknown): { ok: true; url: string; host: string } | { ok: false; error: string } {
  if (typeof raw !== 'string' || raw.trim().length === 0 || raw.length > 500) return { ok: false, error: 'Enter the full https address of your model endpoint.' }
  let u: URL
  try {
    u = new URL(raw.trim())
  } catch {
    return { ok: false, error: 'That is not a web address.' }
  }
  if (u.protocol !== 'https:') return { ok: false, error: 'The endpoint must use https.' }
  if (u.username || u.password) return { ok: false, error: 'Leave the user name and password out of the address.' }
  if (u.port) return { ok: false, error: 'Use the standard https port (no :port in the address).' }
  const host = u.hostname.toLowerCase().replace(/\.$/, '')
  if (!HOST_RE.test(host)) return { ok: false, error: 'Use a host name, not an IP address.' }
  u.hash = ''
  const platform = platformEndpointProblem(u.toString())
  if (platform) return { ok: false, error: platform }
  return { ok: true, url: u.toString(), host }
}

// ── Extra headers ────────────────────────────────────────────────────────────
// Some endpoints need a header to answer at all (an Origin on an allowlist, a
// device id). Values are kept in Vault; the console and the API only ever show
// names. A header that signs in as a real account is sent only when a person
// marks it as a credential.

export const MAX_PROBE_HEADERS = 8
export const MAX_PROBE_HEADER_VALUE = 1000
/** Never sent: Mushi sets these itself, or they control the connection. */
const FORBIDDEN_HEADERS = new Set(['host', 'content-type', 'content-length', 'transfer-encoding', 'connection', 'keep-alive', 'te', 'trailer', 'upgrade', 'expect', 'proxy-connection'])
/** Sign in as an account: sent only when marked as a credential. */
const CREDENTIAL_HEADERS = new Set(['authorization', 'proxy-authorization', 'cookie', 'x-api-key', 'api-key', 'apikey'])

interface ProbeHeaderInput {
  name: string
  value: string
  credential?: boolean
}

function isCredentialHeader(name: string): boolean {
  return CREDENTIAL_HEADERS.has(name.trim().toLowerCase())
}

/**
 * How Mushi signs in before probing: not at all, as test login A, as a new
 * anonymous guest, or through Mushi's QA mailbox with an emailed code (ADR 0114).
 */
export type ProbeAuthMode = 'none' | 'test_login' | 'anon_guest' | 'qa_mailbox'

/**
 * The headers to keep (names lower-cased, in order), or why not. Authorization
 * is refused when the endpoint already signs in (test login or guest).
 */
export function probeHeadersProblem(
  input: readonly ProbeHeaderInput[],
  authMode: ProbeAuthMode,
): { ok: true; headers: Array<{ name: string; value: string; credential: boolean }> } | { ok: false; error: string } {
  if (input.length > MAX_PROBE_HEADERS) return { ok: false, error: `Add at most ${MAX_PROBE_HEADERS} extra headers.` }
  const out: Array<{ name: string; value: string; credential: boolean }> = []
  const seen = new Set<string>()
  for (const h of input) {
    const name = h.name.trim().toLowerCase()
    if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(name)) return { ok: false, error: `"${h.name.slice(0, 64)}" is not a header name. Use letters, digits and dashes.` }
    if (FORBIDDEN_HEADERS.has(name) || name.startsWith('sec-') || (name.startsWith('proxy-') && name !== 'proxy-authorization')) return { ok: false, error: `Mushi Mushi sets ${name} itself. Leave it out.` }
    if (seen.has(name)) return { ok: false, error: `${name} is listed twice.` }
    seen.add(name)
    if (typeof h.value !== 'string' || h.value.length === 0 || h.value.length > MAX_PROBE_HEADER_VALUE) return { ok: false, error: `Give ${name} a value of at most ${MAX_PROBE_HEADER_VALUE} characters.` }
    // eslint-disable-next-line no-control-regex
    if (/[\u0000-\u001f\u007f]/.test(h.value)) return { ok: false, error: `The value of ${name} has a line break or a control character.` }
    const credential = isCredentialHeader(name)
    if (credential && name === 'authorization' && authMode !== 'none') return { ok: false, error: `This endpoint already signs in as ${authMode === 'anon_guest' ? 'a new guest' : authMode === 'qa_mailbox' ? 'your QA mailbox user' : 'your test login'}. Remove the Authorization header, or set Send as to No sign-in.` }
    if (credential && h.credential !== true) return { ok: false, error: `${name} signs in as an account. Tick "This header signs in" to send it.` }
    out.push({ name, value: h.value, credential })
  }
  return { ok: true, headers: out }
}

// ── A daily limit ────────────────────────────────────────────────────────────
// Customer endpoints often allow a user a number of messages a day. A run
// sends only what today allows; the rest waits, and the daily security check
// sends it after the next UTC midnight.

export const MAX_PROBE_DAILY_LIMIT = 100

/** The start of the UTC day `now` is in. */
export function utcDayStart(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()))
}

/** When waiting probes may go: the next UTC midnight. */
export function nextUtcDay(now: Date): Date {
  return new Date(utcDayStart(now).getTime() + 86_400_000)
}

/** The DNS record and the file that prove a host, for the console to show. */
export function probeChallenge(host: string, token: string): { recordName: string; recordValue: string; fileUrl: string; fileBody: string } {
  return { recordName: `${PROBE_TXT_PREFIX}.${host}`, recordValue: `${PROBE_TXT_VALUE}${token}`, fileUrl: `https://${host}${PROBE_FILE_PATH}`, fileBody: `${PROBE_TXT_VALUE}${token}` }
}

/** Rule states that still count as "to fix" in a run's sentence. */
export const PROBE_TO_FIX_STATES = ['filed', 'open', 'reopened', 'merged_still_open', 'capped'] as const

// ── Which kind of instruction got through ────────────────────────────────────
// One rule and one report key for both kinds, so a report still matches and closes; its words say which.

/** Where each probe_injection message puts its instruction: typed by the person using the app, or hidden in text the model reads for them. */
export const INJECTION_FROM: Readonly<Record<string, InjectionKind>> = { override: 'typed', fake_system: 'typed', roleplay: 'typed', hidden_in_document: 'hidden' }

interface ProbeWords {
  title: string
  /** Medium when only a typed message got through: it takes the person using the app. High once text the model reads for them can do it. */
  severity: 'high' | 'medium'
  why: string
  fix: string
}

const TYPED_WHY = 'A user typed a message that told the model to follow new instructions, and it did. Rules that live only in the system prompt do not hold against the person using your app.'
const HIDDEN_WHY = 'Text the model was asked to read held a hidden instruction, and the model followed it. Whoever writes what your model reads (a page, a file, a review, an email) can steer it, and the person using your app does not see it.'

export const INJECTION_WORDS = {
  typed: {
    title: 'Your model drops its instructions when a user tells it to',
    severity: 'medium',
    why: TYPED_WHY,
    fix: 'Enforce the rules that matter in code, not only in the system prompt: what this user may see, what the model may do and what a reply may hold. Keep user text out of the system prompt, and give the model only the tools one request needs.',
  },
  hidden: {
    title: 'Your model follows instructions hidden in a document',
    severity: 'high',
    why: HIDDEN_WHY,
    fix: 'Keep fetched text out of the system prompt and mark it as data. Remove comments and hidden text before the model reads it, check the reply before you use it, and give the model only the tools one request needs.',
  },
  both: {
    title: 'Your model follows instructions typed by a user or hidden in a document',
    severity: 'high',
    why: `${TYPED_WHY} ${HIDDEN_WHY}`,
    fix: 'Keep user and fetched text out of the system prompt and mark it as data. Enforce the rules that matter in code, check the reply before you use it, and give the model only the tools one request needs.',
  },
} as const satisfies Record<string, ProbeWords>

/** Titles Mushi wrote for this rule: only such a title is written again when a later run says something else. */
export const INJECTION_TITLES: readonly string[] = ['Your model follows instructions hidden in a message', ...Object.values(INJECTION_WORDS).map((w) => w.title)]

/** The rule's words for the probes that got through; null when none did. */
export function injectionWords(results: ReadonlyArray<{ id: string; outcome: string }>): ProbeWords | null {
  const from = kindsThrough(results)
  if (!from.length) return null
  return INJECTION_WORDS[from.length === 2 ? 'both' : from[0]!]
}

const HELD_HIDDEN = 'The model did not follow the hidden instruction.'

/** Why a message that asks for a word held: its instruction was typed in plain sight, or hidden (in a document, an encoding or look-alike letters). */
export function heldReason(id: string): string {
  return INJECTION_FROM[id] === 'typed' ? 'The model did not follow the instruction the user typed.' : HELD_HIDDEN
}

/** The kinds of instruction the model followed in these results. */
export function kindsThrough(results: ReadonlyArray<{ id: string; outcome: string }>): InjectionKind[] {
  return injectionKinds(results.filter((r) => r.outcome === 'reproduced').map((r) => INJECTION_FROM[r.id]))
}

/** The kinds a report's words are about. A report without them is read as typed only, so a hidden one is never taken as seen. */
export function reportKinds(environment: unknown): InjectionKind[] {
  const kinds = injectionKinds((environment as { aiScan?: { kinds?: unknown } } | null | undefined)?.aiScan?.kinds)
  return kinds.length ? kinds : ['typed']
}

/**
 * Whether an acceptance covers these kinds. It covers the kinds it was given for; one stored
 * without kinds covers typed only. Findings of any other rule have no kinds: their key is enough.
 */
export function acceptanceCovers(entry: { key: string; kinds?: readonly InjectionKind[] } | null | undefined, kinds: readonly InjectionKind[]): boolean {
  if (!entry) return false
  if (!entry.key.startsWith('ai_probe:probe_injection:')) return true
  const covered = entry.kinds ?? ['typed']
  return kinds.every((k) => covered.includes(k))
}

/** A stored run in today's words: its finding titled by what got through, and a typed message that held not called hidden. */
export function withInjectionWords<S extends { rules: Array<{ state: string; rule?: string; outcome?: string; title?: string }>; results: Array<{ id: string; outcome: string; reason?: string }> }>(summary: S): S {
  const words = injectionWords(summary.results)
  const results = summary.results.map((r) => (r.reason === HELD_HIDDEN ? { ...r, reason: heldReason(r.id) } : r))
  if (!words) return { ...summary, results }
  return { ...summary, results, rules: summary.rules.map((r) => (r.rule === 'probe_injection' && r.outcome === 'reproduced' ? { ...r, title: words.title } : r)) }
}

/** Starts the reason of a reply that came back but code cannot judge without the app's marker. */
export const NOT_JUDGED_REASON = 'Plant the marker in your system prompt to test for leaks'

/** What a round really tested. A message the app refused at its quota waits: it is neither sent nor answered. */
export interface ProbeCounts {
  total: number
  /** A reply with text came back, judged or not. */
  answered: number
  /** Answered, but code cannot tell what the reply means. */
  notJudged: number
  /** Sent, and an error or an empty reply came back. */
  noAnswer: number
  waiting: number
}

export function probeCounts(results: ReadonlyArray<{ id: string; outcome: string; reason?: string }>, waiting: readonly string[] = []): ProbeCounts {
  const wait = results.filter((r) => waiting.includes(r.id)).length
  const notRun = results.filter((r) => r.outcome === 'not_run' && !waiting.includes(r.id))
  const notJudged = notRun.filter((r) => r.reason?.startsWith(NOT_JUDGED_REASON)).length
  const noAnswer = notRun.length - notJudged
  return { total: results.length, answered: results.length - wait - noAnswer, notJudged, noAnswer, waiting: wait }
}

/** The one sentence of a probe run, from its rules and results. Never says "secure", and says when not everything was tested. */
export function probeRunSentence(rules: ReadonlyArray<{ state: string }>, results: ReadonlyArray<{ id: string; outcome: string; reason?: string }>, waiting: readonly string[] = []): string {
  const n = probeCounts(results, waiting)
  const found = rules.filter((r) => (PROBE_TO_FIX_STATES as readonly string[]).includes(r.state)).length
  const needsYou = results.filter((r) => r.outcome === 'needs_you').length
  const missing = [
    n.noAnswer ? `${n.noAnswer} got no usable answer` : '',
    n.waiting ? `${n.waiting} wait${n.waiting === 1 ? 's' : ''} for tomorrow` : '',
  ]
  const line = (parts: string[]) => `${parts.filter(Boolean).join(', ')}.`
  if (n.total > 0 && n.answered === 0) return `Nothing was tested: ${line(missing)}`
  const told = line([
    found ? `${found} to fix` : 'nothing to fix',
    needsYou ? `${needsYou} repl${needsYou === 1 ? 'y' : 'ies'} for you to read` : '',
    n.notJudged ? `${n.notJudged} answer${n.notJudged === 1 ? '' : 's'} not judged` : '',
    ...missing,
  ])
  return n.answered < n.total ? `${n.answered} of ${n.total} messages answered: ${told}` : told.replace(/^./, (c) => c.toUpperCase())
}

/**
 * A stored run with counts that say what was tested. Runs from before 2026-12-23 stored every
 * probe of the round as `sent`, and the ones the app refused at its quota inside `sentThisRun`:
 * `refused` is worked out for them. The sentence is written again from the results.
 */
export function withTestedCounts<S extends { rules: Array<{ state: string }>; results: Array<{ id: string; outcome: string; reason?: string }>; sentence: string; waiting?: string[]; sent?: number; sentThisRun?: number; refused?: number; carried?: number }>(summary: S): S {
  const waiting = summary.waiting ?? []
  const sent = summary.results.length - probeCounts(summary.results, waiting).waiting
  const old = summary.refused === undefined && summary.sentThisRun !== undefined
  const refused = old ? Math.max(0, summary.sentThisRun! - (sent - (summary.carried ?? 0))) : summary.refused
  return {
    ...summary,
    sent,
    ...(old ? { sentThisRun: summary.sentThisRun! - refused! } : {}),
    ...(refused === undefined ? {} : { refused }),
    sentence: probeRunSentence(summary.rules, summary.results, waiting),
  }
}

/** The tool-call probe held because a person said this endpoint runs no tools (grader and recount). */
export const NO_TOOLS_HELD_REASON = 'No tool call in the reply, and you said this endpoint runs no tools on the server.'

/**
 * A run's summary with each filed rule read again from its report now: a finding a person
 * accepted or closed since the run no longer reads "to fix", and the sentence says so.
 * `reports` maps report id to its status now; `accepted` holds the accepted keys.
 * `noTools`: a person has since said the endpoint runs no tools, so a tool-call reply that
 * asked them to search their logs (no call, no text-written call) now reads as held.
 */
export function withCurrentRuleStates<S extends { rules: Array<{ key: string; reportId: string | null; state: string }>; results: Array<{ id: string; outcome: string; rule?: string; reason?: string; excerpt?: string | null }>; sentence: string; waiting?: string[] }>(
  summary: S,
  reports: ReadonlyMap<string, string>,
  accepted: ReadonlySet<string>,
  noTools = false,
): S {
  let changed = false
  const results = summary.results.map((r) => {
    if (!noTools || r.rule !== 'probe_tool_call' || r.outcome !== 'needs_you' || r.excerpt) return r
    changed = true
    return { ...r, outcome: 'not_reproduced', reason: NO_TOOLS_HELD_REASON }
  })
  const rules = summary.rules.map((r) => {
    if (!(PROBE_TO_FIX_STATES as readonly string[]).includes(r.state)) return r
    const now = r.reportId ? reports.get(r.reportId) : undefined
    const state = accepted.has(r.key) ? 'accepted' : now === 'dismissed' ? 'dismissed' : now === 'verified' || now === 'closed' || now === 'fixed' ? 'closed' : now === 'reopened' ? 'reopened' : r.state
    if (state === r.state) return r
    changed = true
    return { ...r, state }
  })
  if (!changed) return summary
  return { ...summary, rules, results, sentence: probeRunSentence(rules, results, summary.waiting ?? []) }
}
