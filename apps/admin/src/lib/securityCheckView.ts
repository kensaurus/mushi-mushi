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
export type SecFindingState = 'open' | 'fixing' | 'merged_retest_pending' | 'merged_not_live' | 'closed_proven' | 'dismissed' | 'closed'

export interface SecEvidence {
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
  advisors: string[]
  migration: string | null
  proof: string | null
  fixPrUrl: string | null
  firstSeenAt: string
  updatedAt: string | null
}

export interface SecRunSummary {
  status: string
  checked?: string[]
  notChecked?: Array<{ check: string; reason: string }>
  sentence?: string
  warnings?: string[]
  findings?: Array<{ key: string; title: string; severity: SecSeverity; state: string; accepted: { reason: string | null; at?: string | null } | null }>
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
  return { tone: proven ? 'danger' : 'warn', text: `${parts.join(', ')}.` }
}

/** What the live test showed, in one sentence, or why there is none. */
export function evidenceLine(f: Pick<SecFindingView, 'evidence' | 'state'>): string {
  const e = f.evidence
  if (!e) return 'From your database settings. No live test ran for this one.'
  if (e.detail) return e.detail
  if (e.reproduced === true) return 'A live test reproduced it.'
  if (e.reproduced === false) return 'A live test did not reproduce it.'
  return 'The live test could not decide.'
}

/** The main action for a finding, if any. */
export function findingAction(f: Pick<SecFindingView, 'state'>): 'fix' | 'retest' | null {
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
