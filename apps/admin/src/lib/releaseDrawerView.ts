/**
 * FILE: apps/admin/src/lib/releaseDrawerView.ts
 * PURPOSE: What each tab of a release's panel shows at a glance: one state per
 *          tab (its mark and one or two words), the people grouped once each,
 *          and the fixes by severity. Pure; no React.
 *
 *          Only the notes can hold a release back. Security, video and stores
 *          are optional, so "not set up" is idle grey, never amber or red.
 */

import type { RunStatus } from '../components/signal/StatusMark'
import { proofNeverRan, type ReleaseKitData, type SecurityProofData } from './releaseShipView'

export type ReleaseTab = 'notes' | 'security' | 'video' | 'stores' | 'people'

export interface TabState {
  status: RunStatus
  word: string
}

export const IDLE_TAB: TabState = { status: 'idle', word: 'not set up' }

export interface FixedReport {
  id: string
  title: string
  severity: string | null
}

export interface ReleaseCredit {
  id: string
  end_user_id: string | null
  contribution_type: string
  display_name_at_time: string | null
  notified_at: string | null
}

export function notesTab(o: { loading: boolean; published: boolean; body: string }): TabState {
  if (o.loading) return { status: 'idle', word: 'loading' }
  if (o.published) return { status: 'passed', word: 'published' }
  return o.body.trim() ? { status: 'passed', word: 'written' } : { status: 'waiting', word: 'needs text' }
}

export function securityTab(p: SecurityProofData): TabState {
  if (p.state === 'proven') return { status: 'passed', word: 'proven' }
  if (proofNeverRan(p)) return IDLE_TAB
  if (p.lanes.some((l) => l.tone === 'danger' && l.state !== 'unknown')) return { status: 'failed', word: 'needs a fix' }
  if (p.state === 'not_pinned') return { status: 'idle', word: 'not pinned' }
  return { status: 'waiting', word: 'needs a look' }
}

export function videoTab(d: ReleaseKitData, uploading = false): TabState {
  if (uploading) return { status: 'running', word: 'uploading' }
  if (d.assets.length === 0) return { status: 'idle', word: 'empty' }
  return d.readiness.ready ? { status: 'passed', word: 'ready' } : { status: 'waiting', word: 'needs more' }
}

export function storesTab(d: ReleaseKitData): TabState {
  const has = (s: string) => d.storeActions.some((a) => a.status === s)
  if (has('pending_approval')) return { status: 'waiting', word: 'needs approval' }
  if (has('approved')) return { status: 'waiting', word: 'ready to send' }
  if (has('executing')) return { status: 'running', word: 'sending' }
  if (d.storeActions[0]?.status === 'failed') return { status: 'failed', word: 'failed' }
  if (has('executed')) return { status: 'passed', word: 'sent' }
  return { status: 'idle', word: 'nothing sent' }
}

export function peopleTab(people: readonly Person[], published: boolean): TabState {
  if (people.length === 0) return { status: 'idle', word: 'nobody' }
  if (people.every((p) => p.told)) return { status: 'passed', word: 'all told' }
  return published ? { status: 'waiting', word: 'some not told' } : { status: 'idle', word: 'told when you publish' }
}

export interface Person {
  key: string
  name: string
  /** How many of the release's fixes this person reported. */
  count: number
  told: boolean
  roles: string[]
}

const ROLE_WORD: Record<string, string> = {
  reporter: 'Reported it',
  first_reproducer: 'Reproduced it',
  top_voter: 'Voted for it',
}

/** One row a person: three credits for two people read as three people (owner's screenshot, 2026-12-22). */
export function groupPeople(credits: readonly ReleaseCredit[]): Person[] {
  const byKey = new Map<string, Person>()
  for (const c of credits) {
    const key = c.end_user_id ?? c.id
    const role = ROLE_WORD[c.contribution_type] ?? c.contribution_type
    const p = byKey.get(key)
    if (!p) {
      byKey.set(key, { key, name: c.display_name_at_time ?? `User-${c.end_user_id?.slice(-4) ?? 'anon'}`, count: 1, told: Boolean(c.notified_at), roles: [role] })
      continue
    }
    p.count += 1
    p.told = p.told && Boolean(c.notified_at)
    if (!p.roles.includes(role)) p.roles.push(role)
  }
  return [...byKey.values()].sort((a, b) => b.count - a.count)
}

const SEVERITY_ORDER = ['critical', 'high', 'medium', 'low', 'unscored'] as const
export type SeverityKey = (typeof SEVERITY_ORDER)[number]

const severityKey = (s: string | null): SeverityKey => (SEVERITY_ORDER.includes(s as SeverityKey) ? (s as SeverityKey) : 'unscored')

/** Fixes per severity, worst first, only the ones present. */
export function severityMix(fixes: readonly FixedReport[]): Array<{ severity: SeverityKey; count: number }> {
  return SEVERITY_ORDER.map((severity) => ({ severity, count: fixes.filter((f) => severityKey(f.severity) === severity).length })).filter((x) => x.count > 0)
}

export function worstFirst(fixes: readonly FixedReport[]): FixedReport[] {
  const rank = (f: FixedReport) => SEVERITY_ORDER.indexOf(severityKey(f.severity))
  return [...fixes].sort((a, b) => rank(a) - rank(b))
}

/** "v1.35.0", and the title only when it says something the version does not. */
export function releaseHeading(version: string, title: string): { version: string; title: string | null } {
  const v = `v${version.replace(/^v/i, '')}`
  const t = title.trim()
  return { version: v, title: !t || t.toLowerCase() === v.toLowerCase() || t === version ? null : t }
}

/** Why Publish is off, or null. A publish messages people and cannot be undone. */
export function publishBlock(o: { canEdit: boolean; loading: boolean; body: string }): string | null {
  if (!o.canEdit) return 'Viewers can read but not publish'
  if (o.loading) return 'Loading the notes'
  if (!o.body.trim()) return 'Write the notes first'
  return null
}
