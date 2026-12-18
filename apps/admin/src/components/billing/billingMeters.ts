/**
 * FILE: apps/admin/src/components/billing/billingMeters.ts
 * PURPOSE: Team → Billing answers "what am I paying, and how close am I to my
 *          limits?" with one meter per limit (console journeys 2026-10-27),
 *          instead of four tiles of raw ratios.
 *
 *          Fixes are counted as merged fix PRs. The old tile showed
 *          "Fixes · period 4/0": fixes_succeeded is written when any Mushi Mushi fix
 *          PR merges, fixes_attempted only by the server fix agent, so local
 *          `mushi work` and editor fixes were merged but never "attempted"
 *          (report 1c802df2). No meter ever shows a numerator larger than its
 *          denominator.
 */

import type { BillingStats } from './types'

export type MeterTone = 'ok' | 'warn' | 'danger' | 'neutral'

export interface UsageMeter {
  id: 'diagnoses' | 'reports' | 'seats' | 'fixes' | 'spend'
  label: string
  value: string
  /** 0–100 when the meter has a limit; null for a plain count. */
  pct: number | null
  tone: MeterTone
  detail: string
  to?: string
}

export interface SeatUsage {
  used: number
  limit: number | null
}

const DAY_MS = 24 * 60 * 60 * 1000

function pctOf(used: number, limit: number): number {
  if (limit <= 0) return 100
  return Math.min(100, Math.round((used / limit) * 100))
}

function toneFor(pct: number, over?: boolean, approaching?: boolean): MeterTone {
  if (over || pct >= 100) return 'danger'
  if (approaching || pct >= 80) return 'warn'
  return 'ok'
}

/** @internal Exported for tests. "resets in 5 days" from the period end, or null when unknown. */
export function resetsIn(periodEnd: string | null, now: number = Date.now()): string | null {
  if (!periodEnd) return null
  const end = Date.parse(periodEnd)
  if (!Number.isFinite(end)) return null
  const days = Math.max(0, Math.ceil((end - now) / DAY_MS))
  if (days === 0) return 'resets today'
  return `resets in ${days} day${days === 1 ? '' : 's'}`
}

/** @internal Exported for tests. The fixes line: merged this period, never a ratio. */
export function fixesMeter(stats: Pick<BillingStats, 'fixesSucceeded' | 'fixesAttempted'>): UsageMeter {
  const merged = Math.max(0, stats.fixesSucceeded)
  const byServer = Math.max(0, stats.fixesAttempted)
  return {
    id: 'fixes',
    // "this period" in the label: beside Home's "merged this week" and the Fixes
    // queue's "bugs fixed in the last 30 days" (bugs, not PRs), a bare "Fixes merged" read as a contradiction.
    label: 'Fixes merged this period',
    value: merged.toLocaleString(),
    pct: null,
    tone: 'neutral',
    // Same period as Diagnoses (usage_events since the period start), but from any agent: editor
    // and local-lane fixes need no server diagnosis, so 191 merged beside 24 diagnoses is real.
    // The detail says the scope first, so the two don't read as a contradiction (2026-11-19).
    detail:
      byServer > 0
        ? `This period, from any agent · ${byServer.toLocaleString()} by the server agent`
        : 'Fix PRs from Mushi Mushi merged this period, from any agent',
    to: '/fixes',
  }
}

export function billingMeters(stats: BillingStats, seats: SeatUsage | null = null, now: number = Date.now()): UsageMeter[] {
  const meters: UsageMeter[] = []
  // The allowance resets with the gate's month; an annual plan's period end is a year away.
  const reset = resetsIn(stats.quotaResetsAt ?? stats.periodEnd, now)

  if (stats.diagnosesLimit != null && stats.diagnosesUsed != null) {
    const pct = stats.diagnosesUsagePct ?? pctOf(stats.diagnosesUsed, stats.diagnosesLimit)
    meters.push({
      id: 'diagnoses',
      label: 'Diagnoses',
      value: `${stats.diagnosesUsed.toLocaleString()} / ${stats.diagnosesLimit.toLocaleString()}`,
      pct: Math.min(100, pct),
      tone: toneFor(pct, stats.overDiagnosisQuota, stats.approachingDiagnosisQuota),
      detail: [`${pct}% used`, reset].filter(Boolean).join(' · '),
    })
  } else if (stats.reportsLimit != null) {
    const pct = stats.usagePct ?? pctOf(stats.reportsUsed, stats.reportsLimit)
    meters.push({
      id: 'reports',
      label: 'Reports',
      value: `${stats.reportsUsed.toLocaleString()} / ${stats.reportsLimit.toLocaleString()}`,
      pct: Math.min(100, pct),
      tone: toneFor(pct, stats.overQuota, stats.approachingQuota),
      detail: [`${pct}% used`, reset].filter(Boolean).join(' · '),
    })
  } else {
    meters.push({
      id: 'reports',
      label: 'Reports',
      value: stats.reportsUsed.toLocaleString(),
      pct: null,
      tone: 'neutral',
      detail: 'No report limit on this plan',
    })
  }

  if (seats && seats.limit != null) {
    const pct = pctOf(seats.used, seats.limit)
    // One person on a plan for one is the normal state, not a full red meter (review 2026-12-18).
    const solo = seats.limit === 1 && seats.used <= 1
    meters.push({
      id: 'seats',
      label: 'Seats',
      value: `${seats.used} / ${seats.limit}`,
      pct: solo ? null : pct,
      tone: solo ? 'neutral' : toneFor(pct),
      detail: solo ? 'Just you on this plan' : seats.used >= seats.limit ? 'Full: upgrade to invite more' : `${seats.limit - seats.used} left`,
    })
  }

  meters.push(fixesMeter(stats))

  // A complimentary account has no spend tile: "no charges" is the banner
  // line above, and was said four ways on the page (review 2026-11-18).
  if (stats.isComplimentary) return meters

  // No overage (Free, annual): nothing extra is ever charged, so there is no cap to set (review
  // 2026-12-18: Free was told to set one). Free has no subscription; annual stops at its allowance.
  const hasOverage = stats.overageRateDiagnoses != null && stats.overageRateDiagnoses > 0
  if (!hasOverage) {
    meters.push({
      id: 'spend',
      label: 'Extra charges',
      value: 'None',
      pct: null,
      tone: 'neutral',
      detail:
        stats.billingInterval === 'annual'
          ? 'Annual plans stop at the monthly allowance'
          : stats.planId === 'free_cloud' || stats.planId === 'hobby'
            ? 'Free pauses new diagnoses at the limit'
            : 'No charge per diagnosis on this plan',
    })
    return meters
  }

  meters.push(
    stats.monthlySpendCapUsd != null
        ? {
            id: 'spend',
            label: 'Spend cap',
            value: `$${stats.monthlySpendCapUsd.toLocaleString()} / month`,
            pct: null,
            tone: 'neutral',
            detail: 'Diagnoses pause before extra usage passes this',
          }
        : {
            id: 'spend',
            label: 'Spend cap',
            value: 'Not set',
            pct: null,
            tone: 'neutral',
            detail: 'Set one so extra usage can never surprise you',
          },
  )

  return meters
}
