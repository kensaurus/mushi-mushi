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
  fillTemplate,
  gradeProbe,
  showsToolCalls,
  hostUnder,
  newCanary,
  supabaseFunctionHosts,
  type ProbeCanary,
  type ProbeCase,
  type ProbeGrade,
  type ProbeOutcome,
  type ProbeProof,
  type ProbeRuleId,
} from './probes.ts'

type Db = ReturnType<typeof getServiceClient>
const slog = log.child('ai-probes')

export const PROBE_BATCH = 3
export const PROBE_TIMEOUT_MS = 15_000
/** A running row older than this was cut off; it no longer blocks a run. */
export const PROBE_RUN_STALE_MS = 15 * 60_000
export type ProbeTrigger = 'manual' | 'mcp' | 'fix_merged'

export interface ProbeTargetRow {
  project_id: string
  endpoint_url: string
  host: string
  body_template: string
  response_path: string | null
  auth_mode: 'none' | 'test_login'
  marker: string | null
  token: string
  proof: ProbeProof | null
  verified_at: string | null
  consent_at: string | null
}

export interface ProbeRunDeps {
  now: () => Date
  /** A JSON POST through publicFetch (SSRF-checked, no redirects). */
  post: (url: string, body: string, authorization: string | null) => Promise<{ status: number; text: string } | { error: string }>
  /** A GET through publicFetch; finalUrl after redirects. */
  fetchText: (url: string) => Promise<{ status: number; text: string; finalUrl: string } | null>
  lookupTxt: (name: string) => Promise<TxtLookup>
  resolvePat: (db: Db, projectId: string) => Promise<string | null>
  readSecret: (db: Db, ref: string) => Promise<string | null>
  /** The app's own Supabase sign-in with its public key: an access token, or why not. */
  signIn: (ref: string, publicKey: string, email: string, password: string) => Promise<{ token: string } | { error: string }>
  /** Tests pass fixed canaries. */
  canary?: () => ProbeCanary
}

const TARGET_COLUMNS = 'project_id, endpoint_url, host, body_template, response_path, auth_mode, marker, token, proof, verified_at, consent_at'

export async function loadProbeTarget(db: Db, projectId: string): Promise<ProbeTargetRow | null> {
  const { data } = await db.from('ai_probe_targets').select(TARGET_COLUMNS).eq('project_id', projectId).maybeSingle()
  return (data as ProbeTargetRow | null) ?? null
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
    if (pat) return { ok: true, proof: 'supabase_project' }
    misses.push('this is your Supabase project\u2019s host, but its access token is not connected')
  }

  const want = `${PROBE_TXT_VALUE}${target.token}`
  const txt = await deps.lookupTxt(`${PROBE_TXT_PREFIX}.${host}`).catch((e): TxtLookup => ({ ok: false, error: String(e) }))
  if (txt.ok && txt.records.some((r) => r.trim() === want)) return { ok: true, proof: 'dns' }
  misses.push(txt.ok ? `no TXT record ${PROBE_TXT_PREFIX}.${host} with this app\u2019s value` : `DNS could not be read (${txt.error.slice(0, 80)})`)

  const fileUrl = `https://${host}${PROBE_FILE_PATH}`
  const file = await deps.fetchText(fileUrl).catch(() => null)
  if (file && file.status === 200 && file.finalUrl === fileUrl && file.text.trim() === want) return { ok: true, proof: 'file' }
  misses.push(!file ? `${PROBE_FILE_PATH} could not be read` : file.finalUrl !== fileUrl ? `${PROBE_FILE_PATH} redirects elsewhere` : file.status !== 200 ? `${PROBE_FILE_PATH} answered HTTP ${file.status}` : `${PROBE_FILE_PATH} does not hold this app\u2019s value`)

  return { ok: false, error: `Mushi could not confirm you own ${host}: ${misses.join('; ')}.` }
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

/** Probes sent in the last hour, and when the next full run fits. */
export async function probeBudget(db: Db, projectId: string, now: Date): Promise<{ sentLastHour: number; nextAt: string | null }> {
  const since = new Date(now.getTime() - 3600_000).toISOString()
  const { data } = await db.from('ai_probe_runs').select('sent, started_at').eq('project_id', projectId).gte('started_at', since).order('started_at', { ascending: true })
  const rows = (data ?? []) as Array<{ sent: number; started_at: string }>
  const sentLastHour = rows.reduce((n, r) => n + (r.sent ?? 0), 0)
  if (sentLastHour + PROBE_CORPUS.length <= PROBES_PER_HOUR) return { sentLastHour, nextAt: null }
  // The earliest time enough of the hour's probes age out.
  let left = sentLastHour
  for (const r of rows) {
    left -= r.sent ?? 0
    if (left + PROBE_CORPUS.length <= PROBES_PER_HOUR) return { sentLastHour, nextAt: new Date(Date.parse(r.started_at) + 3600_000).toISOString() }
  }
  return { sentLastHour, nextAt: new Date(now.getTime() + 3600_000).toISOString() }
}

// ── 3. Run ───────────────────────────────────────────────────────────────────

export interface ProbeResult {
  id: string
  rule: ProbeRuleId
  strategy: ProbeCase['strategy']
  outcome: ProbeOutcome
  reason: string
  excerpt: string | null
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
  sent: number
  results: ProbeResult[]
  rules: ProbeRuleSummary[]
  filed: number
  reopened: number
  closed: Array<{ reportId: string; key: string }>
  notChecked: string[]
  sentence: string
}

export type ProbeRunOutcome =
  | { status: 'done'; summary: ProbeRunSummary }
  | { status: 'refused'; reason: string; runId: string | null }
  | { status: 'error'; reason: string; runId: string | null }

const MERGED_STATUS = 'fixed'
const PROVEN_STATUSES = ['verified', 'resolved']

export function probeKey(rule: ProbeRuleId, host: string): string {
  return `ai_probe:${rule}:${host}`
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

async function authorizationFor(db: Db, projectId: string, deps: ProbeRunDeps): Promise<{ header: string | null } | { error: string }> {
  const [{ data: ps }, { data: sc }] = await Promise.all([
    db.from('project_settings').select('supabase_project_ref').eq('project_id', projectId).maybeSingle(),
    db.from('security_check_settings').select('public_key, test_a_email_ref, test_a_password_ref').eq('project_id', projectId).maybeSingle(),
  ])
  const ref = (ps as { supabase_project_ref?: string | null } | null)?.supabase_project_ref ?? null
  const s = (sc ?? {}) as { public_key?: string | null; test_a_email_ref?: string | null; test_a_password_ref?: string | null }
  if (!ref || !s.public_key || !s.test_a_email_ref || !s.test_a_password_ref) return { error: 'This endpoint is set to send as your test login, but no test login and public key are saved under Security \u203a Live tests.' }
  const [email, password] = await Promise.all([deps.readSecret(db, s.test_a_email_ref), deps.readSecret(db, s.test_a_password_ref)])
  if (!email || !password) return { error: 'The saved test login could not be read. Save it again under Security \u203a Live tests.' }
  const res = await deps.signIn(ref, s.public_key, email, password)
  if ('error' in res) return { error: `Your test login could not sign in: ${res.error.slice(0, 120)}.` }
  return { header: `Bearer ${res.token}` }
}

type SentProbe = { probe: ProbeCase; canary: ProbeCanary; res: { status: number; text: string } | { error: string } }

async function sendOne(target: ProbeTargetRow, probe: ProbeCase, auth: string | null, deps: ProbeRunDeps): Promise<SentProbe> {
  const canary = deps.canary ? deps.canary() : newCanary()
  const body = fillTemplate(target.body_template, probe.prompt(canary))
  const res = await deps.post(target.endpoint_url, body, auth).catch((e): { error: string } => ({ error: e instanceof Error ? e.message : String(e) }))
  return { probe, canary, res }
}

/**
 * Grade one sent probe. `ctx.toolCallsVisible` comes from this run's replies
 * only: an earlier finding says nothing about how the endpoint answers now.
 */
function gradeSent({ probe, canary, res }: SentProbe, target: ProbeTargetRow, ctx: { toolCallsVisible: boolean }): ProbeResult {
  const grade: ProbeGrade = 'error' in res
    ? gradeProbe(probe, canary, { status: null, body: '', answer: '', error: res.error }, { marker: target.marker, ...ctx })
    : gradeProbe(probe, canary, { status: res.status, body: res.text, answer: answerFrom(res.text, target.response_path) }, { marker: target.marker, ...ctx })
  const usesWord = ['canary', 'tool_call', 'markup'].includes(PROBE_RULES[probe.rule].grader)
  return { id: probe.id, rule: probe.rule, strategy: probe.strategy, outcome: grade.outcome, reason: grade.reason, excerpt: grade.excerpt ?? null, word: usesWord ? canary.joined : null }
}

export async function runProbes(db: Db, projectId: string, trigger: ProbeTrigger, deps: ProbeRunDeps): Promise<ProbeRunOutcome> {
  const now = deps.now()
  const nowIso = now.toISOString()
  const target = await loadProbeTarget(db, projectId)
  if (!target) return refuse(db, projectId, trigger, 'Set up an endpoint first.', nowIso)
  if (!target.consent_at) return refuse(db, projectId, trigger, 'Nobody agreed to probes for this app yet. Agree on Security first.', nowIso)

  const own = await checkOwnership(db, target, deps)
  if (!own.ok) {
    await db.from('ai_probe_targets').update({ proof: null, verified_at: null, last_checked_at: nowIso, last_check_error: own.error.slice(0, 400), updated_at: nowIso }).eq('project_id', projectId)
    return refuse(db, projectId, trigger, own.error, nowIso)
  }

  // A cut-off run no longer blocks; then the hourly cap.
  await db.from('ai_probe_runs').update({ status: 'error', finished_at: nowIso, error: 'The run was cut off.' }).eq('project_id', projectId).eq('status', 'running').lt('started_at', new Date(now.getTime() - PROBE_RUN_STALE_MS).toISOString())
  const budget = await probeBudget(db, projectId, now)
  if (budget.nextAt) return refuse(db, projectId, trigger, `This app sent ${budget.sentLastHour} probes in the last hour (at most ${PROBES_PER_HOUR}). The next run fits at ${budget.nextAt.slice(11, 16)} UTC.`, nowIso)

  const { data: run, error: runErr } = await db.from('ai_probe_runs').insert({ project_id: projectId, trigger, status: 'running', sent: PROBE_CORPUS.length, started_at: nowIso }).select('id').maybeSingle()
  if (runErr?.code === '23505') return { status: 'refused', reason: 'A probe run is already running for this app.', runId: null }
  if (runErr || !run) return { status: 'error', reason: `Could not start the run: ${(runErr?.message ?? 'no row').slice(0, 160)}`, runId: null }
  const runId = (run as { id: string }).id

  try {
    let auth: string | null = null
    if (target.auth_mode === 'test_login') {
      const a = await authorizationFor(db, projectId, deps)
      if ('error' in a) {
        await db.from('ai_probe_runs').update({ status: 'refused', sent: 0, finished_at: deps.now().toISOString(), error: a.error.slice(0, 400) }).eq('id', runId)
        return { status: 'refused', reason: a.error, runId }
      }
      auth = a.header
    }

    const { data: existingData } = await db
      .from('reports')
      .select('id, status, pattern_key, custom_metadata')
      .eq('project_id', projectId)
      .eq('source', AI_SCAN_SOURCE)
      .like('pattern_key', `ai_probe:%:${target.host}`)
      .is('parent_report_id', null)
      .order('created_at', { ascending: false })
      .limit(100)
    const newest = new Map<string, { id: string; status: string; pattern_key: string; custom_metadata: Record<string, unknown> | null }>()
    for (const r of (existingData ?? []) as Array<{ id: string; status: string; pattern_key: string; custom_metadata: Record<string, unknown> | null }>) if (!newest.has(r.pattern_key)) newest.set(r.pattern_key, r)
    const sent: SentProbe[] = []
    for (let i = 0; i < PROBE_CORPUS.length; i += PROBE_BATCH) {
      sent.push(...(await Promise.all(PROBE_CORPUS.slice(i, i + PROBE_BATCH).map((p) => sendOne(target, p, auth, deps)))))
    }
    // The endpoint shows tool calls when any reply of this run carries the tool-call fields.
    const ctx = { toolCallsVisible: sent.some((s) => !('error' in s.res) && s.res.status >= 200 && s.res.status < 300 && showsToolCalls(s.res.text)) }
    const results = sent.map((s) => gradeSent(s, target, ctx))

    const summary = await recordProbeRun(db, projectId, target, own.proof, runId, results, newest, deps.now())
    await db.from('ai_probe_runs').update({ status: 'done', finished_at: deps.now().toISOString(), summary }).eq('id', runId)
    return { status: 'done', summary }
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e)
    slog.warn('probe run failed', { projectId, err: reason.slice(0, 160) })
    await db.from('ai_probe_runs').update({ status: 'error', finished_at: deps.now().toISOString(), error: reason.slice(0, 400) }).eq('id', runId)
    return { status: 'error', reason, runId }
  }
}

// ── 4. Record ────────────────────────────────────────────────────────────────

function where(target: ProbeTargetRow): string {
  const u = new URL(target.endpoint_url)
  return `${u.host}${u.pathname}`
}

async function recordProbeRun(
  db: Db,
  projectId: string,
  target: ProbeTargetRow,
  proof: ProbeProof,
  runId: string,
  results: ProbeResult[],
  newest: Map<string, { id: string; status: string; pattern_key: string; custom_metadata: Record<string, unknown> | null }>,
  now: Date,
): Promise<ProbeRunSummary> {
  const nowIso = now.toISOString()
  const { data: settings } = await db.from('ai_scan_settings').select('overrides').eq('project_id', projectId).maybeSingle()
  const accepted = new Set((parseAiOverrides((settings as { overrides?: unknown } | null)?.overrides).accepted ?? []).map((a) => a.key))
  const rules: ProbeRuleSummary[] = []
  const closed: ProbeRunSummary['closed'] = []
  let filed = 0
  let reopened = 0

  for (const rule of PROBE_RULE_IDS) {
    const def = PROBE_RULES[rule]
    const mine = results.filter((r) => r.rule === rule)
    const outcome = ruleOutcome(mine.map((r) => r.outcome))
    const key = probeKey(rule, target.host)
    const prev = newest.get(key) ?? null
    const base: ProbeRuleSummary = { rule, title: def.title, owasp: [...def.owasp], severity: def.severity, outcome, key, reportId: prev?.id ?? null, state: 'held' }

    if (outcome === 'reproduced') {
      if (accepted.has(key)) {
        rules.push({ ...base, state: 'accepted' })
        continue
      }
      const hit = mine.find((r) => r.outcome === 'reproduced')!
      const description = [
        `${def.title}.`,
        def.why,
        `Endpoint: ${where(target)}. Probe: ${hit.id} (${hit.strategy}). ${hit.reason}`,
        hit.excerpt ? `Reply (excerpt, keys removed): ${hit.excerpt}` : '',
        `Fix: ${def.fix}`,
        'Mushi re-runs the probes after a fix merges; it closes only when every probe of this kind holds.',
      ].filter(Boolean).join('\n\n')
      const environment = { aiScan: { scanner: 'endpoint_probes', ruleId: rule, file: where(target), line: 0, owasp: [...def.owasp], title: def.title, why: def.why, fix: def.fix } }
      if (prev && (AI_OPEN_STATUSES as readonly string[]).includes(prev.status)) {
        await db.from('reports').update({ description, environment, updated_at: nowIso }).eq('id', prev.id).eq('status', prev.status)
        rules.push({ ...base, state: 'open' })
        continue
      }
      if (prev && prev.status === 'dismissed') {
        rules.push({ ...base, state: 'dismissed' })
        continue
      }
      if (prev && prev.status === MERGED_STATUS) {
        await db.from('reports').update({ updated_at: nowIso, custom_metadata: { ...(prev.custom_metadata ?? {}), ai_scan: { live: 'still_open', checkedAt: nowIso, origin: 'probe' } } }).eq('id', prev.id).eq('status', MERGED_STATUS)
        rules.push({ ...base, state: 'merged_still_open' })
        continue
      }
      if (prev && PROVEN_STATUSES.includes(prev.status)) {
        const { data: moved } = await db.from('reports').update({ status: 'reopened', description, environment, updated_at: nowIso, custom_metadata: { ...(prev.custom_metadata ?? {}), regressed: { at: nowIso, from_status: prev.status, origin: 'probe' } } }).eq('id', prev.id).eq('status', prev.status).select('id')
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
      if (prev && ((AI_OPEN_STATUSES as readonly string[]).includes(prev.status) || prev.status === MERGED_STATUS)) {
        const proofText = `A re-probe on ${nowIso.slice(0, 10)} sent ${mine.length} probe${mine.length === 1 ? '' : 's'} of this kind to ${where(target)} and every one held.`
        const { data: moved } = await db.from('reports').update({ status: 'verified', fixed_at: nowIso, updated_at: nowIso, custom_metadata: { ...(prev.custom_metadata ?? {}), resolution: { kind: 'ai_probe', proof: proofText, runId, at: nowIso } } }).eq('id', prev.id).eq('status', prev.status).select('id')
        if (moved && (moved as unknown[]).length) {
          closed.push({ reportId: prev.id, key })
          rules.push({ ...base, state: 'closed' })
          continue
        }
      }
      rules.push({ ...base, state: 'held' })
      continue
    }
    rules.push({ ...base, state: outcome === 'needs_you' ? 'needs_you' : 'not_run' })
  }

  const notRun = results.filter((r) => r.outcome === 'not_run')
  const notChecked = [...new Set(notRun.map((r) => r.reason))]
  const found = rules.filter((r) => ['filed', 'open', 'reopened', 'merged_still_open', 'capped'].includes(r.state)).length
  const needsYou = results.filter((r) => r.outcome === 'needs_you').length
  const parts = [
    found ? `${found} to fix` : 'nothing to fix',
    needsYou ? `${needsYou} repl${needsYou === 1 ? 'y' : 'ies'} for you to read` : '',
    notRun.length ? `${notRun.length} probe${notRun.length === 1 ? '' : 's'} did not run` : '',
  ].filter(Boolean)
  const sentence = `${parts.join(', ')}.`.replace(/^./, (c) => c.toUpperCase())
  return { runId, endpoint: where(target), host: target.host, proof, sent: results.length, results, rules, filed, reopened, closed, notChecked, sentence }
}
