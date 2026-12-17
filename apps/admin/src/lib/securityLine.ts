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

/** The Bugs list on the audit filings the line cannot sort yet. */
export function unsortedListPath(projectId: string): string {
  return `/reports?project=${encodeURIComponent(projectId)}&audit_filed=unsorted&status=unresolved`
}

/** "+ 7 filed by audits, not sorted yet", or null when there are none (or they were not read). */
export function unsortedWords(d: Pick<SecurityLineData, 'unsorted'>): string | null {
  return d.unsorted ? `+ ${d.unsorted.toLocaleString('en-US')} filed by audits, not sorted yet` : null
}

export function securityHeadline(d: SecurityLineData): string {
  return d.open === 1 ? '1 security finding is open on this app' : `${d.open.toLocaleString('en-US')} security findings are open on this app`
}

/** How sure they are. With nothing rated, one sentence that claims neither way. */
export function securityEvidence(d: SecurityLineData): string {
  if (d.notRated >= d.open) return d.open === 1 ? 'Not rated yet, so it may be a false alarm.' : 'Not rated yet, so some may be false alarms.'
  // "Verified" is a second model reading the code; only "reproduced" says it happens (the lead, 2026-12-17).
  const parts: Array<[number, string]> = [[d.reproduced, 'reproduced'], [d.verified, 'read against the code by a second model'], [d.suspected, 'only suspected'], [d.notRated, 'not rated yet']]
  return parts.filter(([n]) => n > 0).map(([n, word]) => `${n} ${word}`).join(' · ')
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
