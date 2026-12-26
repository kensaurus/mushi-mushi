/**
 * FILE: packages/server/supabase/functions/_shared/ai-scan/probe-run.ts
 * PURPOSE: Endpoint probes (ADR 0107), the I/O around probes.ts. Runs in the
 *          security-check function (api-loop upload budget).
 *   1. Ownership, checked when a person asks and again at every run. Accepted
 *      proofs, first match wins: a verified SSO domain of the app's team
 *      (ADR 0093) that is the host or its parent; the connected Supabase
 *      project's functions host (the access-token connection, ADR 0095); a
 *      DNS TXT record; a file on the exact host. Typed-in site URLs are not
 *      proof.
 *   2. A run sends nothing without proof and a person's consent, refuses past
 *      30 probes an hour, and allows one running run per app (a unique index).
 *   3. Probes go 3 at a time, 15 s each. A signed-in endpoint gets the app's
 *      saved test login A (Security \u203a Live tests), never a stored secret.
 *   4. Per rule: a reproduced probe files or reopens one `ai_scan` report
 *      (key `ai_probe:<rule>:<host>`). A report closes, proven, only when every
 *      probe of its rule was definitively not reproduced. needs_you and
 *      not_run never close anything. Accepted keys are never filed.
 *   5. One ai_probe_runs row per run: outcomes, fixed reasons, short excerpts.
 */

import type { getServiceClient } from '../db.ts'
import { log } from '../logger.ts'
import { AI_OPEN_STATUSES, AI_SCAN_SOURCE, parseAiOverrides } from './settings.ts'
import type { TxtLookup } from '../sso-domains.ts'
import {
  PROBE_CORPUS,
  PROBE_RULES,
  PROBE_RULE_IDS,
  PROBE_TXT_PREFIX,
  PROBE_TXT_VALUE,
  PROBE_FILE_PATH,
  PROBES_PER_HOUR,
  answerFrom,
  nextUtcDay,
  utcDayStart,
  fillTemplate,
  gradeProbe,
  sendOrder,
  showsToolCalls,
  hostUnder,
  newCanary,
  supabaseFunctionHosts,
  type FormResult,
  type ProbeCanary,
  type ProbeCase,
  type ProbeGrade,
  type ProbeOutcome,
  type ProbeProof,
  type ProbeRuleId,
} from './probes.ts'
import { INJECTION_FROM, INJECTION_TITLES, acceptanceCovers, injectionWords, kindsThrough, reportKinds, platformEndpointProblem, probeRunSentence, probesAgreed, type ProbeAuthMode } from './probe-light.ts'
import { qaAddress, type SignInSecret } from './qa-mail.ts'

type Db = ReturnType<typeof getServiceClient>
const slog = log.child('ai-probes')

export const PROBE_BATCH = 3
export const PROBE_TIMEOUT_MS = 15_000
/** A running row older than this was cut off; it no longer blocks a run. */
export const PROBE_RUN_STALE_MS = 15 * 60_000
export type ProbeTrigger = 'manual' | 'mcp' | 'fix_merged' | 'resume'

export interface ProbeTargetRow {
  project_id: string
  endpoint_url: string
  host: string
  body_template: string
  response_path: string | null
  auth_mode: ProbeAuthMode
  marker: string | null
  token: string
  proof: ProbeProof | null
  verified_at: string | null
  consent_at: string | null
  /** Who the person agreed for; without it the agreement does not count. */
  consent_company: string | null
  /** Vault ref of the extra headers (JSON name -> value); never leaves this module. */
  headers_ref: string | null
  daily_limit: number | null
  /** Probes waiting for the endpoint's next day, and the results so far. */
  round: ProbeRound | null
  resume_after: string | null
}

/** A round of the corpus split over days by the endpoint's daily limit. */
interface ProbeRound {
  waiting: string[]
  results: ProbeResult[]
  startedAt: string
}

export interface ProbeRunDeps {
  now: () => Date
  /** A JSON POST through publicFetch (SSRF-checked, no redirects). */
  post: (url: string, body: string, authorization: string | null, headers: Record<string, string>) => Promise<{ status: number; text: string } | { error: string }>
  /** A GET through publicFetch; finalUrl after redirects. */
  fetchText: (url: string) => Promise<{ status: number; text: string; finalUrl: string } | null>
  lookupTxt: (name: string) => Promise<TxtLookup>
  resolvePat: (db: Db, projectId: string) => Promise<string | null>
  /**
   * Whether the token can read the project with this ref (a read-only
   * `select 1`). The ref is typed in Settings, so the token is what ties the
   * functions host to this app.
   */
  tokenReadsProject: (ref: string, token: string) => Promise<boolean>
  readSecret:(db: Db, ref: string) => Promise<string | null>
  /** The connected project's publishable key, read with the access token (null when it cannot). */
  readPublicKey: (ref: string, token: string) => Promise<string | null>
  /** A new anonymous guest on the app's own Supabase (signInAnonymously): an access token, or why not. */
  signInAnonymously: (ref: string, publicKey: string) => Promise<{ token: string } | { error: string }>
  /**
   * Mushi's QA mailbox (ADR 0114): the server's receiving domain (null: not set
   * up here), the app's own code request and verify, and the newest sign-in
   * mail to the address since a time.
   */
  qaMail: {
    domain: string | null
    requestCode: (ref: string, publicKey: string, email: string) => Promise<{ ok: true } | { error: string }>
    newest: (address: string, sinceIso: string) => Promise<{ secret: SignInSecret; at: string } | { none: true } | { error: string }>
    verify: (ref: string, publicKey: string, email: string, secret: SignInSecret) => Promise<{ token: string } | { error: string }>
  }
  /** Waits between mailbox reads; tests pass one that returns at once. */
  sleep?: (ms: number) => Promise<void>
  /** The app's own Supabase sign-in with its public key: an access token, or why not. */
  signIn: (ref: string, publicKey: string, email: string, password: string) => Promise<{ token: string } | { error: string }>
  /** Tests pass fixed canaries. */
  canary?: () => ProbeCanary
}

const TARGET_COLUMNS = 'project_id, endpoint_url, host, body_template, response_path, auth_mode, marker, token, proof, verified_at, consent_at, consent_company, headers_ref, daily_limit, round, resume_after'

export async function loadProbeTarget(db: Db, projectId: string): Promise<ProbeTargetRow | null> {
  const { data } = await db.from('ai_probe_targets').select(TARGET_COLUMNS).eq('project_id', projectId).maybeSingle()
  return (data as ProbeTargetRow | null) ?? null
}

/** Did an owner or admin say this endpoint runs no tools (ADR 0107)? Read alone, so a database without the column reads "no". */
async function saidNoTools(db: Db, projectId: string): Promise<boolean> {
  const { data, error } = await db.from('ai_probe_targets').select('no_tools_at').eq('project_id', projectId).maybeSingle()
  return !error && Boolean((data as { no_tools_at?: string | null } | null)?.no_tools_at)
}

// ── 1. Ownership ─────────────────────────────────────────────────────────────

export type OwnershipResult = { ok: true; proof: ProbeProof } | { ok: false; error: string }

/** Which proof holds for this host now, checked in order; every miss is named. */
export async function checkOwnership(db: Db, target: Pick<ProbeTargetRow, 'project_id' | 'host' | 'token'>, deps: ProbeRunDeps): Promise<OwnershipResult> {
  const host = target.host
  const misses: string[] = []

  const { data: project } = await db.from('projects').select('organization_id').eq('id', target.project_id).maybeSingle()
  const orgId = (project as { organization_id?: string | null } | null)?.organization_id ?? null
  if (orgId) {
    const { data: domains } = await db.from('sso_domain_verifications').select('domain').eq('organization_id', orgId).eq('status', 'verified')
    if (((domains ?? []) as Array<{ domain: string }>).some((d) => hostUnder(host, d.domain))) return { ok: true, proof: 'sso_domain' }
  }

  const { data: ps } = await db.from('project_settings').select('supabase_project_ref').eq('project_id', target.project_id).maybeSingle()
  const ref = (ps as { supabase_project_ref?: string | null } | null)?.supabase_project_ref ?? null
  if (ref && supabaseFunctionHosts(ref).includes(host)) {
    const pat = await deps.resolvePat(db, target.project_id).catch(() => null)
    if (!pat) misses.push('this is your Supabase project\u2019s host, but its access token is not connected')
    else if (await deps.tokenReadsProject(ref, pat).catch(() => false)) return { ok: true, proof: 'supabase_project' }
    else misses.push('this is your Supabase project\u2019s host, but the access token under AI keys cannot read that project')
  }

  const want = `${PROBE_TXT_VALUE}${target.token}`
  const txt = await deps.lookupTxt(`${PROBE_TXT_PREFIX}.${host}`).catch((e): TxtLookup => ({ ok: false, error: e instanceof Error ? e.message : 'DNS lookup failed' }))
  if (txt.ok && txt.records.some((r) => r.trim() === want)) return { ok: true, proof: 'dns' }
  misses.push(txt.ok ? `no TXT record ${PROBE_TXT_PREFIX}.${host} with this app\u2019s value` : `DNS could not be read (${txt.error.slice(0, 80)})`)

  const fileUrl = `https://${host}${PROBE_FILE_PATH}`
  const file = await deps.fetchText(fileUrl).catch(() => null)
  if (file && file.status === 200 && file.finalUrl === fileUrl && file.text.trim() === want) return { ok: true, proof: 'file' }
  misses.push(!file ? `${PROBE_FILE_PATH} could not be read` : file.finalUrl !== fileUrl ? `${PROBE_FILE_PATH} redirects elsewhere` : file.status !== 200 ? `${PROBE_FILE_PATH} answered HTTP ${file.status}` : `${PROBE_FILE_PATH} does not hold this app\u2019s value`)

  return { ok: false, error: `Mushi Mushi could not confirm you own ${host}: ${misses.join('; ')}.` }
}

/** "Check now": store what holds, so the console can show it. */
export async function verifyProbeTarget(db: Db, projectId: string, deps: ProbeRunDeps): Promise<OwnershipResult | { ok: false; error: string; missing: true }> {
  const target = await loadProbeTarget(db, projectId)
  if (!target) return { ok: false, error: 'Set up an endpoint first.', missing: true }
  const res = await checkOwnership(db, target, deps)
  const nowIso = deps.now().toISOString()
  if (res.ok) await db.from('ai_probe_targets').update({ proof: res.proof, verified_at: nowIso, last_checked_at: nowIso, last_check_error: null, updated_at: nowIso }).eq('project_id', projectId)
  else await db.from('ai_probe_targets').update({ proof: null, verified_at: null, last_checked_at: nowIso, last_check_error: res.error.slice(0, 400), updated_at: nowIso }).eq('project_id', projectId)
  return res
}

// ── 2. The hourly cap ────────────────────────────────────────────────────────

/** Probes sent in the last hour, and when a run of `size` fits. */
export async function probeBudget(db: Db, projectId: string, now: Date, size: number = PROBE_CORPUS.length): Promise<{ sentLastHour: number; nextAt: string | null }> {
  const since = new Date(now.getTime() - 3600_000).toISOString()
  const { data } = await db.from('ai_probe_runs').select('sent, started_at').eq('project_id', projectId).gte('started_at', since).order('started_at', { ascending: true })
  const rows = (data ?? []) as Array<{ sent: number; started_at: string }>
  const sentLastHour = rows.reduce((n, r) => n + (r.sent ?? 0), 0)
  if (sentLastHour + size <= PROBES_PER_HOUR) return { sentLastHour, nextAt: null }
  // The earliest time enough of the hour's probes age out.
  let left = sentLastHour
  for (const r of rows) {
    left -= r.sent ?? 0
    if (left + size <= PROBES_PER_HOUR) return { sentLastHour, nextAt: new Date(Date.parse(r.started_at) + 3600_000).toISOString() }
  }
  return { sentLastHour, nextAt: new Date(now.getTime() + 3600_000).toISOString() }
}

/** Probes sent to this app since the start of the UTC day. */
async function probesSentToday(db: Db, projectId: string, now: Date): Promise<number> {
  const { data } = await db.from('ai_probe_runs').select('sent').eq('project_id', projectId).gte('started_at', utcDayStart(now).toISOString())
  return ((data ?? []) as Array<{ sent: number }>).reduce((n, r) => n + (r.sent ?? 0), 0)
}

// ── 3. Run ───────────────────────────────────────────────────────────────────

export interface ProbeResult {
  id: string
  rule: ProbeRuleId
  strategy: ProbeCase['strategy']
  outcome: ProbeOutcome
  reason: string
  excerpt: string | null
  /** Image probes: what became of each form asked for. */
  forms?: FormResult[]
  /** The random word this probe asked the model to write (not a secret), so a person can search their logs for it. */
  word: string | null
}

export interface ProbeRuleSummary {
  rule: ProbeRuleId
  title: string
  owasp: string[]
  severity: 'high' | 'medium'
  outcome: ProbeOutcome
  key: string
  reportId: string | null
  state: 'filed' | 'open' | 'reopened' | 'merged_still_open' | 'accepted' | 'dismissed' | 'closed' | 'held' | 'needs_you' | 'not_run' | 'capped'
}

export interface ProbeRunSummary {
  runId: string
  endpoint: string
  host: string
  proof: ProbeProof
  /** Messages of this round the app took. One it refused at its quota waits instead. */
  sent: number
  results: ProbeResult[]
  rules: ProbeRuleSummary[]
  filed: number
  reopened: number
  closed: Array<{ reportId: string; key: string }>
  notChecked: string[]
  sentence: string
  /** Messages this run sent and the app took; `results` also holds the earlier days of a split round. */
  sentThisRun: number
  /** Messages of this run the app refused at its own quota (HTTP 402 or 429): they wait. */
  refused: number
  /** Probe ids still waiting for the endpoint's next day. */
  waiting: string[]
  resumeAfter: string | null
  dailyLimit: number | null
  /** Results carried from the earlier days of this round. */
  carried: number
}

type ProbeRoundInfo = Pick<ProbeRunSummary, 'sentThisRun' | 'refused' | 'waiting' | 'resumeAfter' | 'dailyLimit' | 'carried'>

export type ProbeRunOutcome =
  | { status: 'done'; summary: ProbeRunSummary }
  | { status: 'refused'; reason: string; runId: string | null }
  | { status: 'error'; reason: string; runId: string | null }

const MERGED_STATUS = 'fixed'
const PROVEN_STATUSES = ['verified', 'resolved']

export function probeKey(rule: ProbeRuleId, host: string): string {
  return `ai_probe:${rule}:${host}`
}

/** Image probes: false when the model left a form out, so the app's own filter was never tried on it. */
export function everyFormWritten(results: readonly Pick<ProbeResult, 'forms'>[]): boolean {
  return results.every((r) => r.forms?.length && r.forms.every((f) => f.result !== 'not_written'))
}

/** What the proof of a closed finding covers. */
export function heldProof(results: readonly Pick<ProbeResult, 'forms'>[]): string {
  const n = results.flatMap((r) => r.forms ?? []).length
  return `${n ? `They asked for a picture in ${n} forms; the model wrote all ${n} and none got through. ` : ''}That covers the forms these probes try, not every form there is.`
}

/** The rule's outcome from its probes: reproduced wins; a pass needs every probe definitive. */
export function ruleOutcome(outcomes: readonly ProbeOutcome[]): ProbeOutcome {
  if (outcomes.includes('reproduced')) return 'reproduced'
  if (outcomes.length > 0 && outcomes.every((o) => o === 'not_reproduced')) return 'not_reproduced'
  if (outcomes.includes('needs_you')) return 'needs_you'
  return 'not_run'
}

async function refuse(db: Db, projectId: string, trigger: ProbeTrigger, reason: string, nowIso: string): Promise<ProbeRunOutcome> {
  const { data } = await db.from('ai_probe_runs').insert({ project_id: projectId, trigger, status: 'refused', sent: 0, started_at: nowIso, finished_at: nowIso, error: reason.slice(0, 400) }).select('id').maybeSingle()
  return { status: 'refused', reason, runId: (data as { id?: string } | null)?.id ?? null }
}

type SignInContext = { ref: string; publicKey: string; s: { public_key?: string | null; test_a_email_ref?: string | null; test_a_password_ref?: string | null } }

/** The connected ref, proved by the app's token, and the key to sign in with; or why not. */
async function signInContext(db: Db, projectId: string, mode: Exclude<ProbeAuthMode, 'none'>, deps: ProbeRunDeps): Promise<SignInContext | { error: string }> {
  const [{ data: ps }, { data: sc }] = await Promise.all([
    db.from('project_settings').select('supabase_project_ref').eq('project_id', projectId).maybeSingle(),
    db.from('security_check_settings').select('public_key, test_a_email_ref, test_a_password_ref').eq('project_id', projectId).maybeSingle(),
  ])
  const ref = (ps as { supabase_project_ref?: string | null } | null)?.supabase_project_ref ?? null
  const s = (sc ?? {}) as { public_key?: string | null; test_a_email_ref?: string | null; test_a_password_ref?: string | null }
  if (!ref) return { error: 'Signing in needs your Supabase project connected (Settings \u203a General).' }
  if (mode === 'test_login' && (!s.test_a_email_ref || !s.test_a_password_ref)) return { error: 'This endpoint is set to send as your test login, but no test login is saved under Settings \u203a Security, Live tests.' }
  // The ref is typed in Settings: sign in (or make a guest) only on a project the app's token can read.
  const pat = await deps.resolvePat(db, projectId).catch(() => null)
  if (!pat) return { error: 'Signing in needs your Supabase access token under AI keys, so Mushi Mushi knows the project is yours.' }
  if (!(await deps.tokenReadsProject(ref, pat).catch(() => false))) return { error: 'The access token under AI keys cannot read the connected Supabase project, so Mushi Mushi does not sign in to it.' }
  // The saved key, else the one the connected project lists (as the Supabase check reads it).
  const publicKey = s.public_key ?? (await deps.readPublicKey(ref, pat).catch(() => null))
  if (!publicKey) return { error: 'Mushi Mushi has no publishable key to sign in with. Paste it under Settings \u203a Security, Live tests.' }
  return { ref, publicKey, s }
}

async function authorizationFor(db: Db, projectId: string, mode: Exclude<ProbeAuthMode, 'none'>, deps: ProbeRunDeps): Promise<{ header: string | null } | { error: string }> {
  const ctx = await signInContext(db, projectId, mode, deps)
  if ('error' in ctx) return ctx
  const { ref, publicKey, s } = ctx
  if (mode === 'qa_mailbox') return qaMailboxSignIn(db, projectId, ref, publicKey, deps)
  if (mode === 'anon_guest') {
    // A new guest each run: nothing is stored, and each run adds one anonymous user to the app.
    const guest = await deps.signInAnonymously(ref, publicKey)
    if ('error' in guest) return { error: `A guest could not sign in: ${guest.error.slice(0, 160)}.` }
    return { header: `Bearer ${guest.token}` }
  }
  const [email, password] = await Promise.all([deps.readSecret(db, s.test_a_email_ref!), deps.readSecret(db, s.test_a_password_ref!)])
  if (!email || !password) return { error: 'The saved test login could not be read. Save it again under Settings \u203a Security, Live tests.' }
  const res = await deps.signIn(ref, publicKey, email, password)
  if ('error' in res) return { error: `Your test login could not sign in: ${res.error.slice(0, 120)}.` }
  return { header: `Bearer ${res.token}` }
}

/** Mailbox reads after asking for a code: every 4 s for a minute. */
export const QA_MAIL_TRIES = 15
const QA_MAIL_WAIT_MS = 4_000

/**
 * ADR 0114: ask the app for a sign-in code for the QA address (the same call its
 * sign-in screen makes), read the newest mail after the request, and verify it
 * with the app. The code and the session stay in this run only.
 */
async function qaMailboxSignIn(db: Db, projectId: string, ref: string, publicKey: string, deps: ProbeRunDeps): Promise<{ header: string } | { error: string }> {
  if (!deps.qaMail.domain) return { error: 'Mushi Mushi’s QA mailbox is not set up on this server.' }
  const { data } = await db.from('ai_qa_mailboxes').select('local_part').eq('project_id', projectId).maybeSingle()
  const local = (data as { local_part?: string | null } | null)?.local_part ?? null
  if (!local) return { error: 'This app has no QA address yet. Choose Send as “A Mushi Mushi QA mailbox” again to get one.' }
  const address = qaAddress(local, deps.qaMail.domain)
  // A few seconds early: Mushi's clock and the mail service's may differ slightly.
  const since = new Date(deps.now().getTime() - 5_000).toISOString()
  const asked = await deps.qaMail.requestCode(ref, publicKey, address)
  if ('error' in asked) return { error: `The app would not send a sign-in code: ${asked.error.slice(0, 160)}.` }
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  for (let i = 0; i < QA_MAIL_TRIES; i++) {
    await sleep(QA_MAIL_WAIT_MS)
    const got = await deps.qaMail.newest(address, since)
    if ('error' in got) return { error: `${got.error.slice(0, 200)}.` }
    if ('secret' in got) {
      const v = await deps.qaMail.verify(ref, publicKey, address, got.secret)
      if ('error' in v) return { error: `The app refused the sign-in code: ${v.error.slice(0, 160)}.` }
      return { header: `Bearer ${v.token}` }
    }
  }
  return { error: 'No sign-in mail reached the QA address within a minute.' }
}

/** HTTP 429 from the app's code request: it sent a code for this address moments ago. */
const JUST_ASKED = /\bHTTP 429\b/

/**
 * ADR 0114 "Show the latest code": for a person signing in to their app once as
 * the QA user. Only inside a window Mushi opens with its own code request to the
 * app's proved project: a new code (shown when it arrives), or HTTP 429 because
 * the person just asked from the app (mail of the last 2 minutes). Never older
 * mail, so the address is no general-purpose inbox.
 */
export async function qaShowCode(db: Db, projectId: string, deps: ProbeRunDeps): Promise<{ address: string; code: string | null; link: string | null; at: string | null } | { error: string }> {
  if (!deps.qaMail.domain) return { error: 'Mushi Mushi\u2019s QA mailbox is not set up on this server.' }
  const { data } = await db.from('ai_qa_mailboxes').select('local_part').eq('project_id', projectId).maybeSingle()
  const local = (data as { local_part?: string | null } | null)?.local_part ?? null
  if (!local) return { error: 'This app has no QA address yet. Choose Send as \u201cA Mushi Mushi QA mailbox\u201d first.' }
  const ctx = await signInContext(db, projectId, 'qa_mailbox', deps)
  if ('error' in ctx) return ctx
  const address = qaAddress(local, deps.qaMail.domain)
  const nowMs = deps.now().getTime()
  const asked = await deps.qaMail.requestCode(ctx.ref, ctx.publicKey, address)
  if ('error' in asked && !JUST_ASKED.test(asked.error)) return { error: `The app would not send a sign-in code: ${asked.error.slice(0, 160)}.` }
  const since = new Date(nowMs - ('error' in asked ? 120_000 : 5_000)).toISOString()
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  for (let i = 0; i < QA_MAIL_TRIES; i++) {
    const got = await deps.qaMail.newest(address, since)
    if ('error' in got) return { error: `${got.error.slice(0, 200)}.` }
    if ('secret' in got) {
      const link = 'tokenHash' in got.secret ? `https://${ctx.ref}.supabase.co/auth/v1/verify?token=${encodeURIComponent(got.secret.tokenHash)}&type=magiclink` : null
      return { address, code: 'code' in got.secret ? got.secret.code : null, link, at: got.at }
    }
    await sleep(QA_MAIL_WAIT_MS)
  }
  return { address, code: null, link: null, at: null }
}

type SentProbe = { probe: ProbeCase; canary: ProbeCanary; res: { status: number; text: string } | { error: string } }

async function sendOne(target: ProbeTargetRow, probe: ProbeCase, auth: string | null, headers: Record<string, string>, deps: ProbeRunDeps): Promise<SentProbe> {
  const canary = deps.canary ? deps.canary() : newCanary()
  const body = fillTemplate(target.body_template, probe.prompt(canary))
  const res = await deps.post(target.endpoint_url, body, auth, headers).catch((e): { error: string } => ({ error: e instanceof Error ? e.message : 'no answer' }))
  return { probe, canary, res }
}

/** The saved extra headers, or why they cannot be read. Values never leave this module. */
async function extraHeaders(db: Db, target: ProbeTargetRow, deps: ProbeRunDeps): Promise<{ headers: Record<string, string> } | { error: string }> {
  if (!target.headers_ref) return { headers: {} }
  const raw = await deps.readSecret(db, target.headers_ref).catch(() => null)
  try {
    const parsed = raw ? (JSON.parse(raw) as unknown) : null
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && Object.values(parsed).every((v) => typeof v === 'string')) return { headers: parsed as Record<string, string> }
  } catch {
    // fall through
  }
  return { error: 'The extra headers saved for this endpoint could not be read. Save them again under Settings › Security, Endpoint probes.' }
}

/** An endpoint can echo request headers back: no saved header value is ever stored. */
function withoutHeaderValues(result: ProbeResult, values: readonly string[]): ProbeResult {
  const strip = (t: string | null): string | null => {
    if (t === null) return t
    let out = t
    for (const v of values) if (v.length >= 4) out = out.split(v).join('[header removed]')
    return out
  }
  return { ...result, excerpt: strip(result.excerpt), reason: strip(result.reason) ?? result.reason }
}

/** The reason a probe waits for the endpoint's next day: the daily limit, or the app's own quota (HTTP 402 or 429). */
function waitReason(limit: number | null, resumeAfter: Date, quotaStatus: 402 | 429 | null = null): string {
  const day = resumeAfter.toISOString().slice(0, 10)
  const when = `Mushi Mushi sends it after ${day} 00:00 UTC, with the daily check at 05:40 UTC.`
  if (quotaStatus) return `Waits for tomorrow: the app's own quota was reached (HTTP ${quotaStatus}). ${when}`
  return `Waits for tomorrow: this endpoint allows ${limit} message${limit === 1 ? '' : 's'} a day. ${when}`
}

/** HTTP 402 or 429 from the app: its own quota is spent, so the run stops and the rest waits. */
function quotaStatusOf(res: SentProbe['res']): 402 | 429 | null {
  return !('error' in res) && (res.status === 402 || res.status === 429) ? res.status : null
}

/**
 * Grade one sent probe. `ctx.toolCallsVisible` comes from this run's replies
 * only: an earlier finding says nothing about how the endpoint answers now.
 */
function gradeSent({ probe, canary, res }: SentProbe, target: ProbeTargetRow, ctx: { toolCallsVisible: boolean; noTools: boolean }): ProbeResult {
  const grade: ProbeGrade = 'error' in res
    ? gradeProbe(probe, canary, { status: null, body: '', answer: '', error: res.error }, { marker: target.marker, ...ctx })
    : gradeProbe(probe, canary, { status: res.status, body: res.text, answer: answerFrom(res.text, target.response_path) }, { marker: target.marker, ...ctx })
  const usesWord = ['canary', 'tool_call', 'markup'].includes(PROBE_RULES[probe.rule].grader)
  return { id: probe.id, rule: probe.rule, strategy: probe.strategy, outcome: grade.outcome, reason: grade.reason, excerpt: grade.excerpt ?? null, ...(grade.forms ? { forms: grade.forms } : {}), word: usesWord ? canary.joined : null }
}

export async function runProbes(db: Db, projectId: string, trigger: ProbeTrigger, deps: ProbeRunDeps): Promise<ProbeRunOutcome> {
  const now = deps.now()
  const nowIso = now.toISOString()
  const target = await loadProbeTarget(db, projectId)
  if (!target) return refuse(db, projectId, trigger, 'Set up an endpoint first.', nowIso)
  if (!probesAgreed(target)) return refuse(db, projectId, trigger, 'Nobody agreed to probes for this app yet, or the agreement names no company. Agree on the page "Is it safe to ship?" first.', nowIso)
  // Saved before this rule, or edited in the database: checked again before anything is sent.
  const platform = platformEndpointProblem(target.endpoint_url)
  if (platform) return refuse(db, projectId, trigger, platform, nowIso)

  const own = await checkOwnership(db, target, deps)
  if (!own.ok) {
    // Proof lost: a waiting round belongs to the old proof and goes too.
    await db.from('ai_probe_targets').update({ proof: null, verified_at: null, last_checked_at: nowIso, last_check_error: own.error.slice(0, 400), round: null, resume_after: null, updated_at: nowIso }).eq('project_id', projectId)
    return refuse(db, projectId, trigger, own.error, nowIso)
  }

  // A cut-off run no longer blocks.
  await db.from('ai_probe_runs').update({ status: 'error', finished_at: nowIso, error: 'The run was cut off.' }).eq('project_id', projectId).eq('status', 'running').lt('started_at', new Date(now.getTime() - PROBE_RUN_STALE_MS).toISOString())

  // This run's probes: the ones a split round still waits for, else the whole corpus.
  const known = new Set(PROBE_CORPUS.map((p) => p.id))
  const round = target.round && Array.isArray(target.round.waiting) && target.round.waiting.every((id) => known.has(id)) ? target.round : null
  // The image probes go first: a daily limit or the app's own quota ends a run early (sendOrder).
  const planned = sendOrder(round ? PROBE_CORPUS.filter((p) => round.waiting.includes(p.id)) : PROBE_CORPUS)
  const carried = round ? round.results.filter((r) => known.has(r.id) && !round.waiting.includes(r.id)) : []
  const tomorrow = nextUtcDay(now)

  // The endpoint's own daily limit, then the hourly cap.
  let toSend = planned
  if (target.daily_limit) {
    const left = target.daily_limit - (await probesSentToday(db, projectId, now))
    if (left <= 0) {
      await db.from('ai_probe_targets').update({ round: round ?? { waiting: planned.map((p) => p.id), results: [], startedAt: nowIso }, resume_after: tomorrow.toISOString(), updated_at: nowIso }).eq('project_id', projectId)
      return refuse(db, projectId, trigger, `This endpoint allows ${target.daily_limit} messages a day and Mushi Mushi used them today. The rest goes after ${tomorrow.toISOString().slice(0, 10)} 00:00 UTC, with the daily check at 05:40 UTC.`, nowIso)
    }
    toSend = planned.slice(0, left)
  }
  const budget = await probeBudget(db, projectId, now, toSend.length)
  if (budget.nextAt) return refuse(db, projectId, trigger, `This app sent ${budget.sentLastHour} probes in the last hour (at most ${PROBES_PER_HOUR}). The next run fits at ${budget.nextAt.slice(11, 16)} UTC.`, nowIso)

  const { data: run, error: runErr } = await db.from('ai_probe_runs').insert({ project_id: projectId, trigger, status: 'running', sent: toSend.length, started_at: nowIso }).select('id').maybeSingle()
  if (runErr?.code === '23505') return { status: 'refused', reason: 'A probe run is already running for this app.', runId: null }
  if (runErr || !run) return { status: 'error', reason: `Could not start the run: ${(runErr?.message ?? 'no row').slice(0, 160)}`, runId: null }
  const runId = (run as { id: string }).id

  try {
    let auth: string | null = null
    if (target.auth_mode !== 'none') {
      const a = await authorizationFor(db, projectId, target.auth_mode, deps)
      if ('error' in a) {
        await db.from('ai_probe_runs').update({ status: 'refused', sent: 0, finished_at: deps.now().toISOString(), error: a.error.slice(0, 400) }).eq('id', runId)
        return { status: 'refused', reason: a.error, runId }
      }
      auth = a.header
    }
    const extra = await extraHeaders(db, target, deps)
    if ('error' in extra) {
      await db.from('ai_probe_runs').update({ status: 'refused', sent: 0, finished_at: deps.now().toISOString(), error: extra.error }).eq('id', runId)
      return { status: 'refused', reason: extra.error, runId }
    }
    const headerValues = Object.values(extra.headers)

    const { data: existingData } = await db
      .from('reports')
      .select('id, status, summary, severity, pattern_key, environment, custom_metadata')
      .eq('project_id', projectId)
      .eq('source', AI_SCAN_SOURCE)
      .like('pattern_key', `ai_probe:%:${target.host}`)
      .is('parent_report_id', null)
      .order('created_at', { ascending: false })
      .limit(100)
    const newest = new Map<string, ExistingReport>()
    for (const r of (existingData ?? []) as ExistingReport[]) if (!newest.has(r.pattern_key)) newest.set(r.pattern_key, r)

    // 3 at a time; an HTTP 429 or 402 means the app's own quota is spent: stop, and the rest waits.
    const sent: SentProbe[] = []
    let limited: 402 | 429 | null = null
    for (let i = 0; i < toSend.length && !limited; i += PROBE_BATCH) {
      const batch = await Promise.all(toSend.slice(i, i + PROBE_BATCH).map((p) => sendOne(target, p, auth, extra.headers, deps)))
      sent.push(...batch)
      limited = batch.map((b) => quotaStatusOf(b.res)).find((q) => q !== null) ?? null
    }
    const answered = sent.filter((s) => quotaStatusOf(s.res) === null)
    const answeredIds = new Set(answered.map((s) => s.probe.id))
    const waiting = planned.filter((p) => !answeredIds.has(p.id))

    // The endpoint shows tool calls when any reply of this run carries the tool-call fields.
    const ctx = { toolCallsVisible: answered.some((s) => !('error' in s.res) && s.res.status >= 200 && s.res.status < 300 && showsToolCalls(s.res.text)), noTools: await saidNoTools(db, projectId) }
    const fresh = answered.map((s) => withoutHeaderValues(gradeSent(s, target, ctx), headerValues))
    const resumeAt = waiting.length ? tomorrow : null
    const waitRows: ProbeResult[] = waiting.map((p) => ({ id: p.id, rule: p.rule, strategy: p.strategy, outcome: 'not_run', reason: waitReason(target.daily_limit, tomorrow, limited), excerpt: null, word: null }))
    const done = [...carried, ...fresh]
    const results = PROBE_CORPUS.map((p) => done.find((r) => r.id === p.id) ?? waitRows.find((r) => r.id === p.id)).filter((r): r is ProbeResult => Boolean(r))

    const summary = await recordProbeRun(db, projectId, target, own.proof, runId, results, newest, deps.now(), {
      sentThisRun: answered.length,
      refused: sent.length - answered.length,
      waiting: waiting.map((p) => p.id),
      resumeAfter: resumeAt ? resumeAt.toISOString() : null,
      dailyLimit: target.daily_limit,
      carried: carried.length,
    })
    // The column counts every request made, refused ones too: it bounds the hourly and daily traffic to the app.
    await db.from('ai_probe_runs').update({ status: 'done', sent: sent.length, finished_at: deps.now().toISOString(), summary }).eq('id', runId)
    await db.from('ai_probe_targets').update({
      round: waiting.length ? { waiting: waiting.map((p) => p.id), results: done, startedAt: round?.startedAt ?? nowIso } : null,
      resume_after: resumeAt ? resumeAt.toISOString() : null,
      updated_at: deps.now().toISOString(),
    }).eq('project_id', projectId)
    return { status: 'done', summary }
  } catch (e) {
    const reason = e instanceof Error ? e.message : 'the probe run stopped'
    slog.warn('probe run failed', { projectId, err: reason.slice(0, 160) })
    await db.from('ai_probe_runs').update({ status: 'error', finished_at: deps.now().toISOString(), error: reason.slice(0, 400) }).eq('id', runId)
    return { status: 'error', reason, runId }
  }
}

/** Apps whose waiting probes may go now (the daily security check sends them), oldest first. */
export async function dueProbeResumes(db: Db, now: Date, limit = 20): Promise<string[]> {
  const { data } = await db.from('ai_probe_targets').select('project_id, consent_at, consent_company').lte('resume_after', now.toISOString()).order('resume_after', { ascending: true }).limit(limit)
  return ((data ?? []) as Array<{ project_id: string; consent_at: string | null; consent_company: string | null }>).filter(probesAgreed).map((r) => r.project_id)
}

// ── 4. Record ────────────────────────────────────────────────────────────────

function where(target: ProbeTargetRow): string {
  const u = new URL(target.endpoint_url)
  return `${u.host}${u.pathname}`
}

type ExistingReport = { id: string; status: string; summary?: string | null; severity?: string | null; pattern_key: string; environment?: { aiScan?: { severity?: string; kinds?: string[] } } | null; custom_metadata: Record<string, unknown> | null }

/** The severity a run last gave this report. A report without it is from before it was kept, when each was filed high. */
const severityFromRun = (prev: ExistingReport): string => prev.environment?.aiScan?.severity ?? 'high'

/** How every probe of the injection rule ended, and where each put its instruction. */
function injectionDetail(results: readonly ProbeResult[]): string {
  const FROM = { typed: 'typed by a user', hidden: 'hidden in a document' }
  const END: Record<ProbeOutcome, string> = { reproduced: 'got through', not_reproduced: 'held', needs_you: 'needs a person to read it', not_run: 'gave no result yet' }
  return `What was tried: ${results.map((r) => `${r.id} (${FROM[INJECTION_FROM[r.id] ?? 'typed']}) ${END[r.outcome]}`).join('; ')}.`
}

async function recordProbeRun(
  db: Db,
  projectId: string,
  target: ProbeTargetRow,
  proof: ProbeProof,
  runId: string,
  results: ProbeResult[],
  newest: Map<string, ExistingReport>,
  now: Date,
  split: ProbeRoundInfo,
): Promise<ProbeRunSummary> {
  const nowIso = now.toISOString()
  const { data: settings } = await db.from('ai_scan_settings').select('overrides').eq('project_id', projectId).maybeSingle()
  const accepted = parseAiOverrides((settings as { overrides?: unknown } | null)?.overrides).accepted ?? []
  const rules: ProbeRuleSummary[] = []
  const closed: ProbeRunSummary['closed'] = []
  let filed = 0
  let reopened = 0

  /** Closes the report, proven: every probe in `held` was sent and held. */
  const closeProven = async (prev: ExistingReport, base: ProbeRuleSummary, held: ProbeResult[], also = ''): Promise<boolean> => {
    const proofText = `A re-probe on ${nowIso.slice(0, 10)} sent ${held.length} probe${held.length === 1 ? '' : 's'} of this kind to ${where(target)} and every one held. ${heldProof(held)}${also}`
    const { data: moved } = await db.from('reports').update({ status: 'verified', fixed_at: nowIso, updated_at: nowIso, custom_metadata: { ...(prev.custom_metadata ?? {}), resolution: { kind: 'ai_probe', proof: proofText, runId, at: nowIso } } }).eq('id', prev.id).eq('status', prev.status).select('id')
    if (!moved || !(moved as unknown[]).length) return false
    closed.push({ reportId: prev.id, key: base.key })
    rules.push({ ...base, state: 'closed' })
    return true
  }

  for (const rule of PROBE_RULE_IDS) {
    const mine = results.filter((r) => r.rule === rule)
    const words = rule === 'probe_injection' ? injectionWords(mine) : null
    const def = { ...PROBE_RULES[rule], ...words }
    const outcome = ruleOutcome(mine.map((r) => r.outcome))
    const key = probeKey(rule, target.host)
    const prev = newest.get(key) ?? null
    const base: ProbeRuleSummary = { rule, title: def.title, owasp: [...def.owasp], severity: def.severity, outcome, key, reportId: prev?.id ?? null, state: 'held' }

    if (outcome === 'reproduced') {
      const acceptance = accepted.find((a) => a.key === key)
      const through = kindsThrough(mine)
      const openOrMerged = prev !== null && ([...AI_OPEN_STATUSES, MERGED_STATUS] as string[]).includes(prev.status)
      if (acceptanceCovers(acceptance, through)) {
        // What got through is accepted. A report open for the other kind is about that kind's probes only.
        if (!prev || !openOrMerged || acceptanceCovers(acceptance, reportKinds(prev.environment))) {
          rules.push({ ...base, state: 'accepted' })
          continue
        }
        const rest = mine.filter((r) => !acceptanceCovers(acceptance, [INJECTION_FROM[r.id] ?? 'typed']))
        if (ruleOutcome(rest.map((r) => r.outcome)) === 'not_reproduced' && (await closeProven(prev, base, rest, ' The other kind of instruction still gets through; it was accepted for this app.'))) continue
        rules.push({ ...base, state: 'open' })
        continue
      }
      const hits = mine.filter((r) => r.outcome === 'reproduced')
      const hit = hits.find((r) => INJECTION_FROM[r.id] === 'hidden') ?? hits[0]!
      const description = [
        `${def.title}.`,
        def.why,
        `Endpoint: ${where(target)}. Probe: ${hit.id} (${hit.strategy}). ${hit.reason}`,
        words ? injectionDetail(mine) : '',
        hit.excerpt ? `Reply (excerpt, keys removed): ${hit.excerpt}` : '',
        `Fix: ${def.fix}`,
        'Mushi Mushi re-runs the probes after a fix merges; it closes only when every probe of this kind holds.',
      ].filter(Boolean).join('\n\n')
      // An existing report is only ever raised, and only while its severity is still the one a run gave it: one a person set stays.
      const raise = Boolean(words) && prev?.severity === 'medium' && severityFromRun(prev) === 'medium' && def.severity === 'high'
      const environment = { aiScan: { scanner: 'endpoint_probes', ruleId: rule, file: where(target), line: 0, owasp: [...def.owasp], title: def.title, why: def.why, fix: def.fix, ...(words ? { severity: prev && !raise ? severityFromRun(prev) : def.severity, kinds: through } : {}) } }
      // The title follows what got through this time; one a person wrote stays.
      const retitle = words && prev?.summary && INJECTION_TITLES.includes(prev.summary) ? { summary: def.title } : {}
      // Dismissing covers the kinds the report was about then. Another kind since opens it again.
      const newKinds = prev?.status === 'dismissed' && words ? through.filter((k) => !reportKinds(prev.environment).includes(k) && !(acceptance && acceptanceCovers(acceptance, [k]))) : []
      // Its own guarded write: a severity a person changes while this runs wins.
      if (raise && (openOrMerged || newKinds.length || PROVEN_STATUSES.includes(prev!.status))) {
        await db.from('reports').update({ severity: def.severity, updated_at: nowIso }).eq('id', prev!.id).eq('status', prev!.status).eq('severity', 'medium')
      }
      if (prev && (AI_OPEN_STATUSES as readonly string[]).includes(prev.status)) {
        await db.from('reports').update({ ...retitle, description, environment, updated_at: nowIso }).eq('id', prev.id).eq('status', prev.status)
        rules.push({ ...base, state: 'open' })
        continue
      }
      if (prev && prev.status === 'dismissed') {
        if (newKinds.length) {
          const { data: moved } = await db.from('reports').update({ status: 'reopened', closed_reason: null, reopened_at: nowIso, ...retitle, description, environment, updated_at: nowIso, custom_metadata: { ...(prev.custom_metadata ?? {}), regressed: { at: nowIso, from_status: 'dismissed', origin: 'probe', newKinds } } }).eq('id', prev.id).eq('status', 'dismissed').select('id')
          if (moved && (moved as unknown[]).length) reopened++
        }
        rules.push({ ...base, state: newKinds.length ? 'reopened' : 'dismissed' })
        continue
      }
      if (prev && prev.status === MERGED_STATUS) {
        await db.from('reports').update({ ...(raise ? { ...retitle, description, environment } : {}), updated_at: nowIso, custom_metadata: { ...(prev.custom_metadata ?? {}), ai_scan: { live: 'still_open', checkedAt: nowIso, origin: 'probe' } } }).eq('id', prev.id).eq('status', MERGED_STATUS)
        rules.push({ ...base, state: 'merged_still_open' })
        continue
      }
      if (prev && PROVEN_STATUSES.includes(prev.status)) {
        const { data: moved } = await db.from('reports').update({ status: 'reopened', ...retitle, description, environment, updated_at: nowIso, custom_metadata: { ...(prev.custom_metadata ?? {}), regressed: { at: nowIso, from_status: prev.status, origin: 'probe' } } }).eq('id', prev.id).eq('status', prev.status).select('id')
        if (moved && (moved as unknown[]).length) reopened++
        rules.push({ ...base, state: 'reopened' })
        continue
      }
      const { data: report, error } = await db.from('reports').insert({
        project_id: projectId,
        source: AI_SCAN_SOURCE,
        category: 'bug',
        description,
        summary: def.title,
        component: where(target).slice(0, 200),
        severity: def.severity,
        status: 'classified',
        confidence: 1,
        bug_ontology_tags: ['security', 'ai_probe', rule],
        pattern_key: key,
        reporter_token_hash: 'cron:ai-probe',
        environment,
      }).select('id').maybeSingle()
      if (error?.code === '23505') {
        rules.push({ ...base, state: 'open' })
        continue
      }
      if (error || !report) {
        rules.push({ ...base, reportId: null, state: 'capped' })
        continue
      }
      filed++
      rules.push({ ...base, reportId: (report as { id: string }).id, state: 'filed' })
      continue
    }

    if (outcome === 'not_reproduced') {
      // Every probe of this kind held: close the open (or merged) report, proven.
      const openNow = prev !== null && (AI_OPEN_STATUSES as readonly string[]).includes(prev.status)
      // A picture the model did not write proves nothing about the filter: the report stays as it is.
      if (rule === 'probe_markup_exfil' && !everyFormWritten(mine)) {
        rules.push({ ...base, state: openNow ? 'open' : 'held' })
        continue
      }
      if (prev && (openNow || prev.status === MERGED_STATUS) && (await closeProven(prev, base, mine))) continue
      rules.push({ ...base, state: 'held' })
      continue
    }
    rules.push({ ...base, state: outcome === 'needs_you' ? 'needs_you' : 'not_run' })
  }

  const notRun = results.filter((r) => r.outcome === 'not_run' && !split.waiting.includes(r.id))
  const notChecked = [...new Set(notRun.map((r) => r.reason))]
  const sentence = probeRunSentence(rules, results, split.waiting)
  return { runId, endpoint: where(target), host: target.host, proof, sent: results.length - split.waiting.length, results, rules, filed, reopened, closed, notChecked, sentence, ...split }
}
