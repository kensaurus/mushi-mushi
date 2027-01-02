/**
 * FILE: apps/admin/src/lib/creditsView.ts
 * PURPOSE: Pure view rules for /credits (round-2 review 2026-11-18):
 *          - the real blocker (local workers offline while credits expire)
 *            leads the page in red; "spend-down is off" is a config nudge in
 *            amber, never red;
 *          - an expiry countdown is a warning (amber), not a failure;
 *          - an expired Cursor key has no live switch; a key no app uses
 *            reads as an amber "Unused" pill, not a sentence;
 *          - the status line says every expiring key is being spent only
 *            when each Cursor key that still has credits is in its window
 *            and an app sends bugs through it;
 *          - Firecrawl apps are one status table, worst first, with the last
 *            audit drawn as a pill ("4 failing" red, "Passed" green only when
 *            a run passed, hollow when never run).
 */

import type { RunStatus } from '../components/signal/StatusMark'
import type { CreditCountdown } from './creditPlan'
import { codingLanes, laneNow, type WorkLanesData } from './workers'

type Tone = CreditCountdown['tone']

/**
 * A countdown card's colour. Out of credits (Cursor refused the runs) stays
 * red: that is a failure. Few days left with spend-down off is a nudge: amber.
 */
export function countdownDisplayTone(card: Pick<CreditCountdown, 'tone' | 'idle'>): Tone {
  return card.idle && card.tone === 'danger' ? 'warn' : card.tone
}

/** The countdown status row: red only when the agents are out of credits; idle keys amber. */
export function countdownStatusTone(out: boolean, idleCount: number): 'danger' | 'warn' | 'ok' {
  if (out) return 'danger'
  return idleCount > 0 ? 'warn' : 'ok'
}

export interface CreditsBlocker {
  severity: 'critical' | 'serious'
  title: string
  cause: string
  /** Lanes on machines that are offline. */
  offlineLanes: number
  offlineHosts: string[]
  /** Whole hours since a local agent last worked, when the flag knows. */
  idleHours: number | null
}

/**
 * The page-level blocker: the worker flag `credits_idle` (no local agent has
 * worked while Cursor credits expire; ADR 0048). The out-of-credits flag
 * (`credits_out`) has its own card at the top already. Null without the flag.
 */
export function creditsBlocker(data: WorkLanesData | null | undefined): CreditsBlocker | null {
  if (!data || !Array.isArray(data.lanes)) return null
  const flag = (data.flags ?? []).find((f) => f.kind === 'credits_idle' && f.id !== 'credits_out')
  if (!flag) return null
  const hosts = new Map((data.hosts ?? []).map((h) => [h.id, h]))
  // The same lanes as the list under it (LocalWorkerModels): 60 on top stood over 57 in the list.
  const offline = codingLanes(data.lanes).filter((l) => laneNow(l, hosts.get(l.hostId)) === 'offline')
  const offlineHosts = [...new Set(offline.map((l) => hosts.get(l.hostId)?.hostname ?? 'unknown machine'))]
  return {
    severity: flag.severity === 'danger' ? 'critical' : 'serious',
    title: flag.title,
    cause: flag.cause,
    offlineLanes: offline.length,
    offlineHosts,
    // Rounded like the flag's own title (minutes rounded, hours floored): "idle for 34 h" sat over
    // "35 h idle" (2026-11-19).
    idleHours: flag.sinceSec != null && flag.sinceSec >= 0 ? Math.floor(Math.round(flag.sinceSec / 60) / 60) : null,
  }
}

/** The spend-down key states the switch row needs. */
interface KeyLike {
  state: 'off' | 'expired' | 'key_unusable' | 'not_started' | 'active'
  enabled: boolean
  creditsExpireAt: string | null
  projects: ReadonlyArray<unknown>
  otherApps?: number
  idleNote?: string | null
}

/** Expired credits cannot be spent: the switch is not offered as live. */
export function spendDownSwitchLocked(k: Pick<KeyLike, 'state' | 'enabled' | 'creditsExpireAt'>): boolean {
  return k.state === 'expired' || (!k.enabled && !k.creditsExpireAt)
}

/** On, and no app sends bugs through it: the amber "Unused" pill. */
export function spendDownUnused(k: Pick<KeyLike, 'state' | 'projects' | 'otherApps' | 'idleNote'>): boolean {
  return k.state === 'active' && k.projects.length === 0 && (k.otherApps ?? 0) === 0 && !k.idleNote
}

/** @internal Exported for tests. On, inside the window, and an app sends bugs through it. */
export function spendDownPaying(k: Pick<KeyLike, 'state' | 'projects' | 'otherApps'>): boolean {
  return k.state === 'active' && (k.projects.length > 0 || (k.otherApps ?? 0) > 0)
}

type ExpiringCard = Pick<CreditCountdown, 'id' | 'provider' | 'name' | 'daysLeft' | 'verb'>
type ExpiringKey = Pick<KeyLike, 'state' | 'projects' | 'otherApps' | 'idleNote'> & { id: string }

function dayCount(days: number): string {
  return `${days} ${days === 1 ? 'day' : 'days'}`
}

function joinClauses(parts: string[]): string {
  if (parts.length <= 1) return parts[0] ?? ''
  if (parts.length === 2) return `${parts[0]}, and ${parts[1]}`
  return `${parts.slice(0, -1).join(', ')}, and ${parts[parts.length - 1]}`
}

function soonestLine(pool: readonly Pick<CreditCountdown, 'name' | 'daysLeft' | 'verb'>[]): string {
  const soonest = [...pool].sort((a, b) => a.daysLeft - b.daysLeft)[0]
  return `The soonest, ${soonest.name}, ${soonest.verb} in ${dayCount(soonest.daysLeft)}.`
}

/**
 * The status line once no key is simply waiting for spend-down to be turned
 * on. "Every key with an expiry date is being spent" only when each Cursor
 * key that still has credits is paying for an app. An unused key, or one
 * whose credits have ended, is not being spent.
 */
export function expiringSpendStatus(
  cards: readonly ExpiringCard[],
  keys: readonly ExpiringKey[],
): { sentence: string; tone: 'ok' | 'warn' | 'neutral' } {
  const cursor = cards.filter((c) => c.provider === 'cursor')
  if (cursor.length === 0) {
    return { sentence: `Every key with an expiry date is being spent. ${soonestLine(cards)}`, tone: 'ok' }
  }

  const ended = (c: Pick<CreditCountdown, 'verb' | 'daysLeft'>) => c.verb === 'expires' && c.daysLeft === 0
  const byId = new Map(keys.map((k) => [k.id, k]))
  const live = cursor.filter((c) => !ended(c))
  const spending = live.filter((c) => {
    const k = byId.get(c.id)
    return k != null && spendDownPaying(k)
  })
  const endedCards = cursor.filter(ended)

  if (live.length > 0 && spending.length === live.length) {
    const pool = cards.filter((c) => !(c.provider === 'cursor' && ended(c)))
    const lead = endedCards.length > 0
      ? 'Every Cursor key that still has credits is being spent.'
      : 'Every key with an expiry date is being spent.'
    return { sentence: `${lead} ${soonestLine(pool)}`, tone: 'ok' }
  }

  const held = { unused: 0, notStarted: 0, paused: 0, other: 0 }
  const spendingIds = new Set(spending.map((c) => c.id))
  for (const c of live) {
    if (spendingIds.has(c.id)) continue
    const k = byId.get(c.id)
    if (k && spendDownUnused(k)) held.unused += 1
    else if (k?.state === 'not_started') held.notStarted += 1
    else if (k?.state === 'key_unusable') held.paused += 1
    else held.other += 1
  }
  const parts: string[] = []
  if (held.unused) parts.push(`${held.unused} ${held.unused === 1 ? 'is' : 'are'} unused`)
  if (held.notStarted) parts.push(`${held.notStarted} ${held.notStarted === 1 ? 'has' : 'have'} not started`)
  if (held.paused) parts.push(`${held.paused} ${held.paused === 1 ? 'is' : 'are'} paused`)
  if (held.other) parts.push(`${held.other} ${held.other === 1 ? 'is' : 'are'} not spending`)
  if (endedCards.length) parts.push(`${endedCards.length} ${endedCards.length === 1 ? "key's credits have" : "keys' credits have"} ended`)
  const why = joinClauses(parts)

  if (spending.length === 0) {
    return {
      sentence: why ? `No Cursor key with an expiry date is being spent: ${why}.` : 'No Cursor key with an expiry date is being spent.',
      tone: live.length > 0 ? 'warn' : 'neutral',
    }
  }

  const spendingCards = cards.filter((c) => spendingIds.has(c.id))
  const noun = live.length === 1 ? 'key' : 'keys'
  const verb = spending.length === 1 ? 'is' : 'are'
  const detail = why ? ` ${why[0].toUpperCase()}${why.slice(1)}.` : ''
  return {
    sentence: `${spending.length} of ${live.length} Cursor ${noun} with credits left ${verb} being spent.${detail} ${soonestLine(spendingCards)}`,
    tone: 'warn',
  }
}

type StatusTone = 'ok' | 'warn' | 'danger' | 'neutral'
const TONE_RANK: Record<StatusTone, number> = { neutral: 0, ok: 1, warn: 2, danger: 3 }

/**
 * The status line led by the worst condition on the cards. A Firecrawl balance that runs out
 * before its reset comes first and makes the line at least amber, whatever the Cursor keys say:
 * the page read "Every key with credits left is being spent" in green above a forecast that
 * Firecrawl runs out first (scorecard 2026-12-03 C4).
 */
export function worstFirstStatus(
  status: { sentence: string; tone: StatusTone },
  cards: readonly Pick<CreditCountdown, 'provider' | 'name' | 'date' | 'runsOut'>[],
): { sentence: string; tone: StatusTone } {
  const short = cards.find((c) => c.provider === 'firecrawl' && c.runsOut)
  if (!short) return status
  return {
    sentence: `${short.name} runs out about ${short.runsOut}, before its reset on ${short.date}. ${status.sentence}`,
    tone: TONE_RANK[status.tone] >= TONE_RANK.warn ? status.tone : 'warn',
  }
}

export interface AuditLike {
  enabled: boolean
  batch_id: string | null
  next_run_at: string | null
  last_run_at: string | null
  last_error: string | null
}

/** The last audit as a pill. "Passed" only for a run that finished with every rule passing. */
export function auditRunStatus(audit: AuditLike | null, openFindings: number, now = Date.now()): { status: RunStatus; label: string } {
  if (!audit) return { status: 'idle', label: 'No audit' }
  if (audit.batch_id) return { status: 'running', label: 'Running' }
  if (audit.enabled && audit.next_run_at && Date.parse(audit.next_run_at) <= now) return { status: 'waiting', label: 'Starting' }
  if (audit.last_error) return { status: 'failed', label: 'Error' }
  if (!audit.last_run_at) return { status: 'idle', label: 'Not run yet' }
  if (openFindings > 0) return { status: 'failed', label: `${openFindings} failing` }
  return { status: 'passed', label: 'Passed' }
}

/** How bad an app's row is, for sorting worst first. */
function badness(a: { audit: AuditLike | null; auditFindings: number; error?: string }): number {
  if (a.error) return 1000
  const s = auditRunStatus(a.audit, a.auditFindings)
  if (s.status === 'failed') return 100 + a.auditFindings
  if (s.status === 'waiting' || s.status === 'running') return 10
  return 0
}

/** Apps worst first (an error, then the most failing rules); ties keep their order. */
export function appsWorstFirst<T extends { audit: AuditLike | null; auditFindings: number; error?: string }>(apps: readonly T[]): T[] {
  return apps
    .map((a, i) => ({ a, i, b: badness(a) }))
    .sort((x, y) => y.b - x.b || x.i - y.i)
    .map((x) => x.a)
}

/** "Daily · 100 pages" for the watch column; null when the watch is off. */
export function watchSummary(watch: { page_limit: number } | null): string | null {
  return watch ? `Daily · ${watch.page_limit} pages` : null
}

/** "Weekly · 200 pages" for the audit column; null when the audit is off. */
export function auditScheduleSummary(audit: { enabled: boolean; cadence_days: number; page_limit: number } | null): string | null {
  if (!audit?.enabled) return null
  const cadence = audit.cadence_days === 1 ? 'Daily' : audit.cadence_days === 7 ? 'Weekly' : `Every ${audit.cadence_days} days`
  return `${cadence} · ${audit.page_limit} pages`
}
