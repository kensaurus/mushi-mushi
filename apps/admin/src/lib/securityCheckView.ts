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

export type SecSeverity = 'critical' | 'high' | 'medium' | 'low'
export type SecFindingState = 'open' | 'fixing' | 'merged_retest_pending' | 'merged_not_live' | 'closed_proven' | 'accepted' | 'dismissed' | 'closed'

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
  advisors: string[]
  migration: string | null
  proof: string | null
  fixPrUrl: string | null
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
}

export interface SecurityCheckResponse {
  available: boolean
  supabaseConnected?: boolean
  running?: boolean
  lastRun?: { id: string; status: string; trigger: string; started_at: string; finished_at: string | null; summary: SecRunSummary | null } | null
  findings?: SecFindingView[]
  settings?: {
    liveTests: boolean
    publicKeySet: boolean
    testLoginsSet: boolean
    rulesOff: Array<{ ruleId: string; reason: string | null }>
    severityOverrides: Array<{ ruleId: string; severity: string }>
    accepted: Array<{ target: string; reason?: string | null; at?: string | null; only?: string[] | null }>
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
  merged_not_live: { label: 'Merged, not live yet', tone: 'warn' },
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
}

const ACTIVE: readonly SecFindingState[] = ['open', 'fixing', 'merged_not_live', 'merged_retest_pending']

export function activeFindings(findings: readonly SecFindingView[]): SecFindingView[] {
  return findings.filter((f) => ACTIVE.includes(f.state))
}

/** The page's one status line. */
export function statusLine(d: SecurityCheckResponse | null): { tone: 'danger' | 'warn' | 'info' | 'neutral'; text: string } {
  if (!d) return { tone: 'neutral', text: 'Loading the security check.' }
  if (!d.available) return { tone: 'neutral', text: 'The security check is not set up on this server yet.' }
  if (!d.supabaseConnected) return { tone: 'info', text: 'Connect your Supabase project to run the security check.' }
  if (d.running) return { tone: 'info', text: 'A check is running. The result appears here when it finishes.' }
  if (!d.lastRun) return { tone: 'info', text: 'No check has run yet. Scan now to see what is open.' }
  const active = activeFindings(d.findings ?? [])
  const proven = active.filter((f) => f.severity === 'critical').length
  const notLive = active.filter((f) => f.state === 'merged_not_live').length
  if (active.length === 0) {
    const notChecked = d.lastRun.summary?.notChecked ?? []
    return { tone: 'neutral', text: notChecked.length ? `Nothing found in the checks that ran. ${notChecked.length} check${notChecked.length === 1 ? ' was' : 's were'} not run.` : 'Nothing found in the checks that ran.' }
  }
  const parts = [`${active.length} open finding${active.length === 1 ? '' : 's'}`]
  if (proven) parts.push(`${proven} proven by a live test`)
  if (notLive) parts.push(`${notLive} merged but not live yet`)
  const noLive = noLiveTestReason(d.lastRun.summary)
  return { tone: proven ? 'danger' : 'warn', text: `${parts.join(', ')}.${noLive ? ` None was tested live: ${noLive}` : ''}` }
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
const NO_KEY = 'Mushi has no public key for this project.'

/** The Live tests summary line: what the last run actually had, not what the settings hope for. */
export function liveTestsLine(settings: NonNullable<SecurityCheckResponse['settings']>, summary: SecRunSummary | null | undefined): string {
  const parts: string[] = [settings.liveTests ? 'On' : 'Off']
  if (settings.publicKeySet) parts.push('public key saved')
  else if (summary?.liveTests?.publicKey === 'supabase' || (!summary?.liveTests && summary && (summary.checked ?? []).includes('anon_read'))) parts.push('public key read from Supabase')
  else if (!summary) parts.push('public key read from Supabase at the first scan')
  // "Could not read it" only when that run had live tests on and still had no key; a run with
  // live tests off never tried.
  else if (settings.liveTests && noLiveTestReason(summary) === NO_KEY) parts.push('no public key: Mushi could not read it, paste it below')
  else parts.push('public key not read yet: the next scan reads it')
  parts.push(`test logins ${settings.testLoginsSet ? 'saved' : 'not set'}`)
  if (settings.rulesOff.length > 0) parts.push(`${settings.rulesOff.length} rule${settings.rulesOff.length === 1 ? '' : 's'} turned off`)
  return parts.join(' · ')
}

/** What the live test showed, in one sentence, or why there is none. */
export function evidenceLine(f: Pick<SecFindingView, 'evidence' | 'state' | 'ruleId' | 'probe'>): string {
  const e = f.evidence
  if (!e) {
    // Say where it came from and whether a live test exists for it at all.
    if (f.ruleId === 'supabase_advisor') return "From Supabase's security advisor. There is no live test for this kind of finding."
    if (f.probe === null) return 'From your database settings. There is no live test for this kind of finding.'
    return 'From your database settings. The live test did not run this time: see What this run checked.'
  }
  if (e.detail) return e.detail
  if (e.reproduced === true) return 'A live test reproduced it.'
  if (e.reproduced === false) return 'A live test did not reproduce it.'
  return 'The live test could not decide.'
}

/** The main action for a finding, if any. */
export function findingAction(f: Pick<SecFindingView, 'state' | 'ruleId' | 'advisorLevel'>): 'fix' | 'retest' | null {
  // An INFO lint (a table with row level security on and no policy, so only your server reaches it)
  // is not a problem to fix; it can be accepted as meant to be this way.
  if (f.state === 'open' && f.ruleId === 'supabase_advisor' && String(f.advisorLevel ?? '').toUpperCase() === 'INFO') return null
  if (f.state === 'open') return 'fix'
  if (f.state === 'merged_not_live' || f.state === 'merged_retest_pending') return 'retest'
  return null
}

/** The app's overrides with one more accepted target, dated `today` (YYYY-MM-DD); the rest kept as they are. */
export function withAccepted(settings: NonNullable<SecurityCheckResponse['settings']>, target: string, reason: string, today: string): Record<string, unknown> {
  const rules: Record<string, { enabled?: boolean; severity?: string; reason?: string }> = {}
  for (const r of settings.rulesOff) rules[r.ruleId] = { enabled: false, ...(r.reason ? { reason: r.reason } : {}) }
  for (const r of settings.severityOverrides) rules[r.ruleId] = { ...rules[r.ruleId], severity: r.severity }
  // Other entries go back as they are, with the advisor targets they were accepted for.
  const accepted: Array<{ target: string; reason?: string; at?: string; only?: string[] }> = settings.accepted
    .filter((a) => a.target !== target)
    .map((a) => ({ target: a.target, ...(a.reason ? { reason: a.reason } : {}), ...(a.at ? { at: a.at } : {}), ...(a.only ? { only: a.only } : {}) }))
  accepted.push({ target, reason, at: today })
  return { rules, accepted }
}
