/**
 * FILE: apps/admin/src/lib/securityLine.ts
 * PURPOSE: Home's first line (owner's review r5, 2026-12-17: 24 held security findings were nowhere
 *          on Home): how many security findings are open on this app, how sure they are, and what is
 *          being done. GET /v1/admin/projects/:id/security-line (_shared/security-findings.ts).
 *
 *          Until a finding is rated it is never said or drawn as real: no red, and the line says so.
 *          The link opens the Bugs list on the same rows, worst first.
 */

import type { RunStatus } from '../components/signal/StatusMark'
import type { NeedsYouItem } from './projectHome'

export interface SecurityLineData {
  open: number
  reproduced: number
  verified: number
  suspected: number
  /** No evidence level stored yet. */
  notRated: number
  held: number
  beingFixed: number
  /** Written, and its pull request waits for a merge. */
  fixWaiting: number
  waitingForRelease: number
  notStarted: number
  /** Of notStarted, by severity; absent from an older server. */
  notStartedCritical?: number
  notStartedHigh?: number
  /** Audit filings nobody sorted yet, so not counted above; null: not read; absent: an older server. */
  unsorted?: number | null
}

export function securityLinePath(projectId: string | null): string | null {
  return projectId ? `/v1/admin/projects/${projectId}/security-line` : null
}

/** The Bugs list on the rows the line counts, worst first. */
export function securityListPath(projectId: string): string {
  return `/reports?project=${encodeURIComponent(projectId)}&risk_kind=security&status=unresolved&sort=severity&dir=desc`
}

/** A finding's furthest step, as `fix_state` on the Bugs list (server: _shared/security-findings.ts). */
const SECURITY_FIX_STATES = ['waiting_for_release', 'fix_waiting', 'being_fixed', 'held', 'not_started'] as const
export type SecurityFixState = (typeof SECURITY_FIX_STATES)[number]

/** The list's chip says what the Home row said, so the click lands where it promised. */
export const SECURITY_FIX_STATE_WORDS: Record<SecurityFixState, string> = {
  fix_waiting: 'security fixes ready to merge',
  not_started: 'possible security problems nobody has started',
  being_fixed: 'possible security problems being fixed now',
  held: 'possible security problems held on purpose',
  waiting_for_release: 'security fixes waiting for a release',
}

export function parseSecurityFixState(raw: string | null | undefined): SecurityFixState | '' {
  return raw && (SECURITY_FIX_STATES as readonly string[]).includes(raw) ? (raw as SecurityFixState) : ''
}

/** The Bugs list on exactly the findings one Home row counts. */
function securityStatePath(projectId: string, state: SecurityFixState, severity?: 'critical' | 'high'): string {
  const sev = severity ? `&severity=${severity}` : ''
  return `/reports?project=${encodeURIComponent(projectId)}&risk_kind=security&status=unresolved&fix_state=${state}${sev}&sort=severity&dir=desc`
}

/** The Bugs list on the audit filings the line cannot sort yet. */
export function unsortedListPath(projectId: string): string {
  return `/reports?project=${encodeURIComponent(projectId)}&audit_filed=unsorted&status=unresolved`
}

/** "+ 7 filed by audits, not sorted yet", or null when there are none (or they were not read). */
export function unsortedWords(d: Pick<SecurityLineData, 'unsorted'>): string | null {
  return d.unsorted ? `+ ${d.unsorted.toLocaleString('en-US')} filed by audits, not sorted yet` : null
}

/** How sure they are. With nothing rated, one sentence that claims neither way. */
export function securityEvidence(d: SecurityLineData): string {
  if (d.notRated >= d.open) return d.open === 1 ? 'Not rated yet, so it may be a false alarm.' : 'Not rated yet, so some may be false alarms.'
  // "Verified" is a second model reading the code; only "reproduced" says it happens (the lead, 2026-12-17).
  const parts: Array<[number, string]> = [[d.reproduced, 'reproduced'], [d.verified, 'read against the code by a second model'], [d.suspected, 'only suspected'], [d.notRated, 'not rated yet']]
  return parts.filter(([n]) => n > 0).map(([n, word]) => `${n} ${word}`).join(' · ')
}

/** "open, 3 of them reproduced"; with nothing rated, the caution instead. */
export function securityUnit(d: SecurityLineData): string {
  if (d.notRated >= d.open) return 'open, not rated yet'
  return d.reproduced > 0 ? `open, ${d.reproduced.toLocaleString('en-US')} reproduced` : 'open, none reproduced'
}

/**
 * The steps a person can take on them now, most serious first, as the first rows of Needs you.
 * Each row opens the Bugs list on exactly the findings it counts (review 2026-12-18 J2: "3 fixes
 * ready" opened all 32 findings, while 20 high-severity ones had no fix started).
 * No second line: this read has counts only, and the row has already said them.
 */
export function securityNeeds(d: SecurityLineData | null | undefined, projectId: string): NeedsYouItem[] {
  if (!d) return []
  const out: NeedsYouItem[] = []
  const critical = d.notStartedCritical ?? 0
  const high = d.notStartedHigh ?? 0
  const problems = (n: number) => (n === 1 ? 'problem' : 'problems')
  const fixes = (n: number) => (n === 1 ? 'fix' : 'fixes')
  const some = (n: number) => (n === 1 ? '' : `${n.toLocaleString('en-US')} `)
  // The button says what opens, in the number the row counts.
  const open = (what: string, to: string) => ({ label: `Open the ${what}`, to })
  if (critical > 0) {
    out.push({ id: 'security_critical_not_started', impact: 100, count: critical, unit: problems(critical), text: `Start the critical security ${problems(critical)} nobody has started`, say: { headline: `Start with the ${some(critical)}critical security ${problems(critical)} nobody has started.` }, action: open(problems(critical), securityStatePath(projectId, 'not_started', 'critical')) })
  }
  if (high > 0) {
    out.push({ id: 'security_high_not_started', impact: 100, count: high, unit: problems(high), text: `Start the high-severity security ${problems(high)} nobody has started`, say: { headline: `Start with the ${some(high)}high-severity security ${problems(high)} nobody has started.` }, action: open(problems(high), securityStatePath(projectId, 'not_started', 'high')) })
  }
  if (d.fixWaiting > 0) {
    out.push({ id: 'security_fixes_waiting', impact: 100, count: d.fixWaiting, unit: fixes(d.fixWaiting), text: d.fixWaiting === 1 ? 'Merge the security fix that is ready' : 'Merge the security fixes that are ready', say: { headline: `Merge the ${some(d.fixWaiting)}security ${fixes(d.fixWaiting)} that ${d.fixWaiting === 1 ? 'is' : 'are'} ready.` }, action: open(fixes(d.fixWaiting), securityStatePath(projectId, 'fix_waiting')) })
  }
  // The rest, new or come back, only when nothing above asks first: Needs you stays short.
  if (out.length === 0 && d.notStarted > 0) {
    out.push({ id: 'security_not_started', impact: 100, count: d.notStarted, unit: problems(d.notStarted), text: `Fix or dismiss the possible security ${problems(d.notStarted)} nobody has started`, say: { headline: `Fix or dismiss the ${some(d.notStarted)}possible security ${problems(d.notStarted)} nobody has started.` }, action: open(problems(d.notStarted), securityStatePath(projectId, 'not_started')) })
  }
  return out
}

/** Red only for what someone checked or made happen (lib/findingEvidence.ts keeps the same rule). */
export function securityTone(d: SecurityLineData): 'danger' | 'warn' {
  return d.reproduced + d.verified > 0 ? 'danger' : 'warn'
}

export interface SecurityStep {
  id: 'fixWaiting' | 'notStarted' | 'held' | 'beingFixed' | 'waitingForRelease'
  status: RunStatus
  label: string
  title: string
}

/** What is being done, the steps a person can move first. They add up to `open`. */
export function securitySteps(d: SecurityLineData): SecurityStep[] {
  const steps: Array<[SecurityStep['id'], RunStatus, string, string]> = [
    ['fixWaiting', 'waiting', d.fixWaiting === 1 ? 'fix waits for a merge' : 'fixes wait for a merge', 'The fix is written. Its pull request waits for a person to read and merge it.'],
    ['notStarted', 'idle', 'not started', 'Nobody has started a fix. Open one to start it or dismiss it.'],
    ['held', 'cancelled', 'held on purpose', 'Put off on purpose, so no agent starts them by itself. Each one says why and until when.'],
    ['beingFixed', 'running', 'being fixed now', 'An agent is writing the fix.'],
    ['waitingForRelease', 'slow', d.waitingForRelease === 1 ? 'waits for a release' : 'wait for a release', 'The fix is merged. It protects nobody until the next release ships it.'],
  ]
  return steps.filter(([id]) => d[id] > 0).map(([id, status, words, title]) => ({ id, status, label: `${d[id]} ${words}`, title }))
}
