/**
 * FILE: apps/admin/src/lib/securityCheckView.ts
 * PURPOSE: Plain words for the Security page (ADR 0095): the one status
 *          line, each finding's state label, and what its live test showed.
 *          Never "secure": nothing found means only that nothing was found
 *          in the checks that ran.
 *
 * Data: GET /v1/admin/projects/:id/security-check (api/routes/security-check.ts).
 */

import type { BadgeTone } from '../components/ui'

/** The server takes this many findings in one decision (POST …/security-check/decide). */
export const DECIDE_AT_ONCE = 100

export type SecSeverity = 'critical' | 'high' | 'medium' | 'low'
export type SecFindingState = 'open' | 'fixing' | 'merged_retest_pending' | 'merged_not_live' | 'later' | 'closed_proven' | 'accepted' | 'dismissed' | 'closed'

interface SecEvidence {
  kind?: string
  at?: string
  reproduced?: boolean | null
  status?: number | null
  count?: number | null
  columns?: string[]
  evidenceHash?: string | null
  detail?: string
}

export interface SecFindingView {
  reportId: string
  title: string
  severity: SecSeverity | null
  state: SecFindingState
  ruleId: string | null
  target: { kind: string; name: string } | null
  evidence: SecEvidence | null
  /** The live test this kind of finding has; null when there is none. Older servers leave it out. */
  probe?: string | null
  /** For an advisor lint: ERROR, WARN or INFO. */
  advisorLevel?: string | null
  /** For an advisor lint: Supabase's page for it. */
  remediation?: string | null
  /** For an advisor lint: the objects it named (at most a page of them) and how many in all. Older servers leave it out. */
  advisorTargets?: { names: string[]; total: number } | null
  advisors: string[]
  migration: string | null
  proof: string | null
  /** Set while a person chose to fix it later (servers from 2026-12-04 on). */
  later?: { until: string; reason: string | null; at: string | null } | null
  /** Set when a person accepted it as meant to be this way. */
  accepted?: { reason: string | null; at: string | null } | null
  /** Accepted before for the objects it named then; these are new since (servers from 2026-12-04 on). */
  newSinceAccepted?: string[] | null
  /** A drift finding on a database other apps share, sorted by owner (servers from release 4 on). */
  drift?: { sharedWith: string[]; owned: string[]; unclaimed: string[]; unclaimedCount: number; excludedCount: number; ownerNote: string | null } | null
  /** Objects saved earlier to remove on a drift finding (its draft drops them). */
  savedRemove?: string[]
  /** False: saved before a person confirmed them on this page; no fix drops them until then. */
  savedRemoveConfirmed?: boolean
  fixPrUrl: string | null
  /** The latest fix stopped without a pull request (servers from 2026-12-05 on). */
  lastFix?: { attemptId: string; why: string; at: string } | null
  /** The fix's open PR when its checks fail, with the failing checks by name (servers from 2026-12-05 on). */
  prChecks?: { prNumber: number; failing: string[] } | null
  firstSeenAt: string
  updatedAt: string | null
}

interface SecRunSummary {
  status: string
  checked?: string[]
  notChecked?: Array<{ check: string; reason: string }>
  sentence?: string
  warnings?: string[]
  findings?: Array<{ key: string; title: string; severity: SecSeverity; state: string; accepted: { reason: string | null; at?: string | null } | null }>
  /** What the live tests had this run (servers from 2026-12-04 on). */
  liveTests?: { on: boolean; publicKey: 'supabase' | 'saved' | null; problem: string | null }
  /** The tenancy check (servers from 2026-12-16 on). */
  tenancy?: TenancyRun
}

/** The tenancy check's part of a run (server tenancy.ts / run.ts TenancyRunSummary). */
export interface TenancyRun {
  status: 'model' | 'none' | 'not_checked'
  /** Findings are filed only on a model a person confirmed. */
  files: boolean
  reason: string | null
  candidates: Array<{ column: string; root: string; tables: number }>
  summary: {
    model: { column: string; root: string; parent: { column: string; root: string } | null; source: 'detected' | 'confirmed'; tables: number }
    marks: Array<{ ruleId: string; bad: number; of: number | null }>
    facts: {
      keptOnDelete: number
      notJudged: string[]
      roleGated?: string[]
      publicSlices?: string[]
      keptByDesign?: string[]
      reachedViaParent?: string[]
      triggerGuarded?: string[]
      serverOnlyKeys?: number
      sharedNotFiled?: string[]
    }
  } | null
}

export type TenancyChoice = { column: string; root: string; confirmed: true; at?: string | null } | { none: true; at?: string | null }

export interface SecurityCheckResponse {
  available: boolean
  supabaseConnected?: boolean
  /** Other apps use this Supabase project too: the drift finding is read-only (null: not shared). */
  sharedDatabase?: { apps: string[]; elsewhere: number } | null
  running?: boolean
  lastRun?: { id: string; status: string; trigger: string; started_at: string; finished_at: string | null; summary: SecRunSummary | null } | null
  findings?: SecFindingView[]
  settings?: {
    liveTests: boolean
    publicKeySet: boolean
    testLoginsSet: boolean
    /** Login A saved (enough to sign endpoint probes). Older servers leave it out. */
    testLoginASet?: boolean
    rulesOff: Array<{ ruleId: string; reason: string | null }>
    severityOverrides: Array<{ ruleId: string; severity: string }>
    accepted: Array<{ target: string; reason?: string | null; at?: string | null; only?: string[] | null }>
    /** The tenancy model a person confirmed, or "no tenants" (servers from 2026-12-16 on). */
    tenancy?: TenancyChoice | null
    updatedAt: string | null
  }
}

export const SEVERITY_LABEL: Record<SecSeverity, { label: string; tone: BadgeTone }> = {
  critical: { label: 'Critical', tone: 'danger' },
  high: { label: 'High', tone: 'danger' },
  medium: { label: 'Medium', tone: 'warn' },
  low: { label: 'Low', tone: 'neutral' },
}

export const STATE_LABEL: Record<SecFindingState, { label: string; tone: BadgeTone }> = {
  open: { label: 'Open', tone: 'danger' },
  fixing: { label: 'Fix in progress', tone: 'info' },
  merged_retest_pending: { label: 'Merged, re-test pending', tone: 'info' },
  merged_not_live: { label: 'Merged, but still found', tone: 'warn' },
  later: { label: 'Fix later', tone: 'info' },
  closed_proven: { label: 'Closed, proven', tone: 'ok' },
  accepted: { label: 'Accepted for this app', tone: 'neutral' },
  dismissed: { label: 'Dismissed', tone: 'neutral' },
  closed: { label: 'Closed', tone: 'neutral' },
}

export const CHECK_LABEL: Record<string, string> = {
  tables: 'Tables and row level security',
  policies: 'Row level security policies',
  storage: 'Storage buckets',
  advisors: "Supabase's security advisor",
  served_keys: 'Secret keys in your live site',
  anon_read: 'Live test: read with the public key',
  cross_user_read: 'Live test: one user reads another',
  anon_list: 'Live test: list files with the public key',
  drift: 'Policies and functions made outside your migrations',
  tenancy: "Each tenant's data stays with that tenant",
}

/** Short names for the tenancy marks: one word or two, the finding says the rest. */
export const TENANCY_MARK_LABEL: Record<string, string> = {
  tenant_rls_off: 'Row level security',
  tenant_policy_unscoped: 'Policies check the tenant',
  tenant_write_unbound: 'Writes stay in the tenant',
  tenant_user_metadata: 'No user_metadata access',
  tenant_unique_global: 'Unique per tenant',
  tenant_fk_cross: 'Keys stay in the tenant',
  tenant_no_index: 'Tenant index',
  tenant_no_root_fk: 'Offboarding key',
  tenant_rls_bypass_role: 'No bypass role',
}

/** The grouped tenancy findings list what they name, like an advisor lint (read.ts advisorTargetsOf). */
export function isTenancyRule(ruleId: string | null | undefined): boolean {
  return typeof ruleId === 'string' && ruleId.startsWith('tenant_')
}

/** "1 object", "12 objects": what an advisor lint named (FindingPane). */
export function advisorTargetsWord(n: number): string {
  return `${n} ${n === 1 ? 'object' : 'objects'}`
}

const ACTIVE: readonly SecFindingState[] = ['open', 'fixing', 'merged_not_live', 'merged_retest_pending']

export function activeFindings(findings: readonly SecFindingView[]): SecFindingView[] {
  return findings.filter((f) => ACTIVE.includes(f.state))
}

/** Findings a person set for later, soonest back first. */
export function laterFindings(findings: readonly SecFindingView[]): SecFindingView[] {
  return findings.filter((f) => f.state === 'later').sort((a, b) => (a.later?.until ?? '').localeCompare(b.later?.until ?? ''))
}

function laterPart(later: readonly SecFindingView[]): string | null {
  if (!later.length) return null
  const first = later[0]!.later?.until
  return `${later.length} set for later${first ? ` (the first comes back on ${first})` : ''}`
}

/** The page's one status line. */
/** Why the last run did not finish, in its own words. */
export function lastRunStopped(run: NonNullable<SecurityCheckResponse['lastRun']>): string {
  return run.summary?.sentence?.trim() || 'The last check stopped with an error. Scan again.'
}

/**
 * What Findings says when nothing is open (N4, ADR 0118). "No open findings in the checks that ran"
 * is true only after a check finished: the r8 walk (2026-12-11) found it under "Connect Supabase
 * first" on an app no check ever ran on. Null when the page's Connect state already says it. The title
 * names Supabase: "No open findings" stood here while Home counted open security findings from other
 * places (walk of 2026-12-27).
 */
export function noOpenFindings(d: SecurityCheckResponse | null): { title: string; sentence: string; ran: boolean } | null {
  if (!d?.available || !d.supabaseConnected) return null
  if (d.running) return { title: 'Checking now', sentence: 'A check is running. Open findings appear here when it finishes.', ran: false }
  if (!d.lastRun) return { title: 'Not checked yet', sentence: 'No check has run on this app yet. Scan now to see what is open.', ran: false }
  if (d.lastRun.status === 'error') return { title: 'Not checked', sentence: lastRunStopped(d.lastRun), ran: false }
  return { title: 'Nothing open in Supabase', sentence: 'No open Supabase findings in the checks that ran. History says what ran.', ran: true }
}

export function statusLine(d: SecurityCheckResponse | null): { tone: 'danger' | 'warn' | 'info' | 'neutral'; text: string } {
  if (!d) return { tone: 'neutral', text: 'Loading the security check.' }
  if (!d.available) return { tone: 'neutral', text: 'The security check is not set up on this server yet.' }
  if (!d.supabaseConnected) return { tone: 'info', text: 'Connect your Supabase project to run the security check.' }
  if (d.running) return { tone: 'info', text: 'A check is running. The result appears here when it finishes.' }
  if (!d.lastRun) return { tone: 'info', text: 'No check has run yet. Scan now to see what is open.' }
  const active = activeFindings(d.findings ?? [])
  // A run that stopped proves nothing: say so, never "nothing found".
  if (d.lastRun.status === 'error') {
    const earlier = active.length ? ` ${active.length} open finding${active.length === 1 ? '' : 's'} from earlier checks.` : ''
    return { tone: 'warn', text: `${lastRunStopped(d.lastRun)}${earlier}` }
  }
  const later = laterPart(laterFindings(d.findings ?? []))
  const proven = active.filter((f) => f.severity === 'critical').length
  const notLive = active.filter((f) => f.state === 'merged_not_live').length
  if (active.length === 0) {
    const notChecked = d.lastRun.summary?.notChecked ?? []
    const notRun = notChecked.length ? ` ${notChecked.length} check${notChecked.length === 1 ? ' was' : 's were'} not run.` : ''
    // A finding put off is still real: never "nothing found" while one waits.
    if (later) return { tone: 'warn', text: `Nothing open now, but ${later}.${notRun}` }
    return { tone: 'neutral', text: `Nothing found in the checks that ran.${notRun}` }
  }
  const parts = [`${active.length} open finding${active.length === 1 ? '' : 's'}`]
  if (proven) parts.push(`${proven} proven by a live test`)
  if (notLive) parts.push(`${notLive} fixed but still found`)
  if (later) parts.push(later)
  const noLive = noLiveTestReason(d.lastRun.summary)
  // "No public key" beside Live tests' "public key saved" read as a contradiction: say what changed.
  const why = noLive === NO_KEY && d.settings?.publicKeySet ? KEY_SAVED_SINCE : noLive
  return { tone: proven ? 'danger' : 'warn', text: `${parts.join(', ')}.${why ? ` None was tested live: ${why}` : ''}` }
}

/**
 * Why no live test ran in the last run, or null when they ran. Read from the
 * run, never assumed from the settings: a token that may not read the API
 * keys left the tests unrun while the page said the key was read.
 */
function noLiveTestReason(summary: SecRunSummary | null | undefined): string | null {
  if (!summary) return null
  if (summary.liveTests) {
    if (!summary.liveTests.on) return TESTS_OFF
    if (summary.liveTests.publicKey) return null
    return NO_KEY
  }
  // Runs from before 2026-12-04 only say it in "not checked".
  const anon = (summary.notChecked ?? []).find((n) => n.check === 'anon_read')
  if (!anon) return null
  return /turned off/i.test(anon.reason) ? TESTS_OFF : NO_KEY
}

const TESTS_OFF = 'live tests are turned off for this app.'
const NO_KEY = 'Mushi Mushi has no public key for this project.'
/** The run had no key, but one was saved since: the run's reason is stale (live walk 2026-12-05). */
const KEY_SAVED_SINCE = 'a public key was saved after this scan. Scan now to run them.'

/** The Live tests summary line: what the last run actually had, not what the settings hope for. */
export function liveTestsLine(settings: NonNullable<SecurityCheckResponse['settings']>, summary: SecRunSummary | null | undefined): string {
  const parts: string[] = [settings.liveTests ? 'On' : 'Off']
  if (settings.publicKeySet) parts.push('public key saved')
  else if (summary?.liveTests?.publicKey === 'supabase' || (!summary?.liveTests && summary && (summary.checked ?? []).includes('anon_read'))) parts.push('public key read from Supabase')
  else if (!summary) parts.push('public key read from Supabase at the first scan')
  // "Could not read it" only when that run had live tests on and still had no key; a run with
  // live tests off never tried.
  else if (settings.liveTests && noLiveTestReason(summary) === NO_KEY) parts.push('no public key: Mushi Mushi could not read it, paste it below')
  else parts.push('public key not read yet: the next scan reads it')
  parts.push(settings.testLoginsSet ? 'test logins saved' : settings.testLoginASet ? 'test login A saved' : 'test logins not set')
  if (settings.rulesOff.length > 0) parts.push(`${settings.rulesOff.length} rule${settings.rulesOff.length === 1 ? '' : 's'} turned off`)
  return parts.join(' · ')
}

/** What the live test showed, in one sentence, or why there is none. */
export function evidenceLine(f: Pick<SecFindingView, 'evidence' | 'state' | 'ruleId' | 'probe'>): string {
  const e = f.evidence
  if (!e) {
    // Say where it came from, in plain words (2026-12-05: "There is no live test for this kind of
    // finding" read as jargon, and it said what is not instead of what is).
    if (f.ruleId === 'supabase_advisor') return "From Supabase's security advisor."
    if (f.ruleId === 'live_only') return "Found by comparing your live database with your repo's SQL files."
    if (f.probe === null) return 'From your database settings.'
    return 'From your database settings. The live test did not run this time: see What this run checked.'
  }
  if (e.detail) return e.detail
  if (e.reproduced === true) return 'A live test reproduced it.'
  if (e.reproduced === false) return 'A live test did not reproduce it.'
  return 'The live test could not decide.'
}

/** True when a draft runs nothing: only `--` lines and block comments. */
export function adviceOnly(migration: string): boolean {
  return !/^\s*(?!--)\S/m.test(migration.replace(/\/\*[\s\S]*?\*\//g, ''))
}

/** Why a finding whose draft only lists options has no Fix it. */
const ADVICE_ONLY = 'Needs your choice: the proposed migration only lists options, commented out. Copy the lines you want into your own migration, or accept it.'
/** The same, as the label on the finding's Proposed migration (one row each, so no repeated paragraph). */
export const ADVICE_ONLY_SHORT = ': options only, copy the lines you want or accept it'

/** The main action for a finding, if any. */
export function findingAction(f: Pick<SecFindingView, 'state' | 'ruleId' | 'advisorLevel'> & { migration?: string | null }): 'fix' | 'retest' | null {
  // An INFO lint (a table with row level security on and no policy, so only your server reaches it)
  // is not a problem to fix; it can be accepted as meant to be this way.
  if (f.state === 'open' && f.ruleId === 'supabase_advisor' && String(f.advisorLevel ?? '').toUpperCase() === 'INFO') return null
  // A draft that only lists options (all commented out) needs a person's choice: an agent would guess.
  if (f.state === 'open' && f.migration && adviceOnly(f.migration)) return null
  if (f.state === 'open') return 'fix'
  if (f.state === 'merged_not_live' || f.state === 'merged_retest_pending') return 'retest'
  return null
}

/** Whether a person can accept this finding or set it for later: open, with a target, no fix running. */
export function canDecide(f: Pick<SecFindingView, 'state' | 'target'>): boolean {
  return f.state === 'open' && f.target !== null
}

/**
 * Whether a finding can be ticked for a bulk action (accept, set for later, fix together). A
 * "made outside your migrations" finding on a database other apps share never can: its objects
 * belong to more than one app, so it is decided on its own row, where the page says which are
 * this app's and asks object by object (2026-12-05).
 */
export function canBulkPick(f: Pick<SecFindingView, 'state' | 'target' | 'ruleId'>, sharedDb: unknown): boolean {
  return canDecide(f) && !(f.ruleId === 'live_only' && sharedDb != null)
}


/**
 * What "Fix all" starts and what it leaves, with why. Only open findings with
 * a proposed migration are sent: the rest need a person's choice first.
 */
/** Why Fix all leaves a "made outside your migrations" finding alone. */
const DRIFT_CHOOSE = 'Choose which objects to keep and which to remove first: use Fix it on its own row.'

const DRIFT_OBJECT = /^-- object: (.+) \| (keep|remove)$/gm

/**
 * "Made outside your migrations": each object in the finding's draft, and whether its fix
 * removes it (drops it) or keeps it (writes it down as it is live). Read from the draft's own
 * `-- object: <name> | keep|remove` lines, so the page shows what Fix it will do.
 */
/** The line a read-only drift list shows on a database other apps share (same words as the server's refusal). */
export function sharedDatabaseLine(shared: { apps: string[]; elsewhere: number }, attributed = false): string {
  const names = [...shared.apps, ...(shared.elsewhere ? [shared.elsewhere === 1 ? 'another app' : `${shared.elsewhere} other apps`] : [])]
  const who = names.length === 0 ? 'other apps' : names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
  // attributed: the scan sorted the objects by owner (drift-owner.ts), so this app's own can be removed.
  return attributed
    ? `This database is shared by ${who}. Only objects Mushi Mushi can tell are this app's own can be removed.`
    : `This database is shared by ${who}. Mushi Mushi can't tell which app owns these objects yet, so it won't drop any.`
}

/**
 * The drift objects grouped for reading (2026-12-05): a policy under its table, a function under
 * "Database functions", each with its own name and no schema; a group says what it holds in words. The live walk found 100 rows of
 * `public.table.policy` in one column; a person scans by table. `target` stays the full name the
 * server takes.
 */
export function driftGroups(objects: ReadonlyArray<{ target: string }>): Array<{ label: string; items: Array<{ target: string; name: string }> }> {
  const groups = new Map<string, Array<{ target: string; name: string }>>()
  for (const o of objects) {
    const row = driftTableRow(o.target)
    const label = row.table ? `Access rules on the ${row.table} table` : 'Database functions'
    groups.set(label, [...(groups.get(label) ?? []), { target: o.target, name: row.name }])
  }
  return [...groups].map(([label, items]) => ({ label, items }))
}

/** One object in the decision table: short name, kind, and the table an access rule sits on. */
export function driftTableRows(objects: ReadonlyArray<{ target: string }>): Array<{
  target: string
  name: string
  kind: 'Function' | 'Access rule'
  table: string | null
}> {
  return objects.map((o) => ({ target: o.target, ...driftTableRow(o.target) }))
}

/** Short name for the page. The full `schema.table.name` stays on the title, not in the cell. */
function driftTableRow(target: string): { name: string; kind: 'Function' | 'Access rule'; table: string | null } {
  const [schema, second, ...rest] = target.split('.')
  const plain = (x: string) => (schema === 'public' ? x : `${schema}.${x}`)
  // A policy is schema.table.name; a function is schema.name (Screens check 2026-12-05).
  if (rest.length > 0 && second) return { name: rest.join('.'), kind: 'Access rule', table: plain(second) }
  return { name: second ? plain(second) : target, kind: 'Function', table: null }
}

export function driftObjects(migration: string | null): Array<{ target: string; remove: boolean }> {
  if (!migration) return []
  return [...migration.matchAll(DRIFT_OBJECT)].map((m) => ({ target: m[1]!, remove: m[2] === 'remove' }))
}

export function fixAllPlan(findings: readonly SecFindingView[]): { fix: SecFindingView[]; skip: Array<{ f: SecFindingView; why: string }> } {
  const fix: SecFindingView[] = []
  const skip: Array<{ f: SecFindingView; why: string }> = []
  for (const f of activeFindings(findings)) {
    if (f.state !== 'open') skip.push({ f, why: f.state === 'fixing' ? 'A fix is already running.' : 'Its fix merged: re-test it instead.' })
    else if (f.migration && adviceOnly(f.migration)) skip.push({ f, why: ADVICE_ONLY })
    else if (f.ruleId === 'live_only') skip.push({ f, why: DRIFT_CHOOSE })
    else if (findingAction(f) !== 'fix') skip.push({ f, why: 'Nothing to fix: accept it if it is meant to be this way.' })
    else if (!f.migration) skip.push({ f, why: 'No draft migration: start it with Fix it on its own, so you review that pull request.' })
    else fix.push(f)
  }
  return { fix, skip }
}

/** One finding's line on the result panel. */
export interface SecResultRow {
  reportId: string
  title: string
  outcome: 'started' | 'failed' | 'skipped' | 'accepted' | 'later' | 'reopened' | 'chosen'
  detail: string
}

export const RESULT_LABEL: Record<SecResultRow['outcome'], { label: string; tone: BadgeTone }> = {
  started: { label: 'Fix started', tone: 'info' },
  accepted: { label: 'Accepted', tone: 'neutral' },
  later: { label: 'Fix later', tone: 'info' },
  reopened: { label: 'Reopened', tone: 'warn' },
  chosen: { label: 'Choice saved', tone: 'info' },
  failed: { label: 'Failed', tone: 'danger' },
  skipped: { label: 'Skipped', tone: 'neutral' },
}

/** The result panel's one line: how many of each. */
export function resultSentence(rows: readonly SecResultRow[]): string {
  const n = (o: SecResultRow['outcome']) => rows.filter((r) => r.outcome === o).length
  const parts: string[] = []
  for (const [o, word] of [['chosen', 'choice saved'], ['started', 'fix started'], ['accepted', 'accepted'], ['later', 'set for later'], ['reopened', 'reopened'], ['failed', 'failed'], ['skipped', 'skipped']] as const) {
    const k = n(o)
    if (k) parts.push(`${k} ${word === 'fix started' && k > 1 ? 'fixes started' : word}`)
  }
  return parts.length ? `${parts.join(', ')}.` : 'Nothing was done.'
}

/** A decision the server confirmed, shown on the page at once while the page data reloads. */
export interface SecDecided {
  reportId: string
  outcome: SecResultRow['outcome']
  reason: string | null
  until: string | null
}

/**
 * The page data with confirmed decisions applied, so the status line and the lists change the moment
 * the server answers instead of after the reload. Only outcomes that move a finding count.
 */
export function withDecisions(d: SecurityCheckResponse | null, decided: readonly SecDecided[], now: Date = new Date()): SecurityCheckResponse | null {
  if (!d || decided.length === 0) return d
  const by = new Map(decided.map((x) => [x.reportId, x]))
  const today = now.toISOString().slice(0, 10)
  return {
    ...d,
    findings: (d.findings ?? []).map((f): SecFindingView => {
      const x = by.get(f.reportId)
      if (!x) return f
      if (x.outcome === 'accepted') return { ...f, state: 'accepted', later: null, accepted: { reason: x.reason, at: today } }
      if (x.outcome === 'later' && x.until) return { ...f, later: { until: x.until, reason: x.reason, at: today }, state: 'later' }
      if (x.outcome === 'reopened') return { ...f, state: 'open', later: null, accepted: null }
      return f
    }),
  }
}

/** Days from today (UTC) as YYYY-MM-DD, for "fix later". */
export function dayAfter(days: number, now: Date = new Date()): string {
  return new Date(now.getTime() + days * 86_400_000).toISOString().slice(0, 10)
}

/**
 * Checks the last run skipped, one line per reason. A key saved since that run makes "no public key"
 * stale, so that line says what changed instead (live walk 2026-12-05).
 */
export function notCheckedGroups(notChecked: ReadonlyArray<{ check: string; reason: string }>, publicKeySet: boolean): Array<{ checks: string[]; reason: string }> {
  const groups: Array<{ checks: string[]; reason: string }> = []
  for (const n of notChecked) {
    const reason = publicKeySet && /no public key/i.test(n.reason) ? `${KEY_SAVED_SINCE.charAt(0).toUpperCase()}${KEY_SAVED_SINCE.slice(1)}` : n.reason
    const g = groups.find((x) => x.reason === reason)
    if (g) g.checks.push(n.check)
    else groups.push({ checks: [n.check], reason })
  }
  return groups
}
