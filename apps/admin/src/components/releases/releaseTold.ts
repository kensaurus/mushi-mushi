/**
 * FILE: apps/admin/src/components/releases/releaseTold.ts
 * PURPOSE: How many reporters heard about a release, in words, for its row under Drafts and Published.
 *          Without the server's credit summary it says "unknown", never "0 told".
 */

import { pluralizeWithCount } from '../../lib/format'
import type { CHIP_TONE } from '../../lib/chipTone'

/** The part of a release that says who heard about it. */
interface ToldRelease {
  status: 'draft' | 'published'
  credited_reporter_ids: string[]
  credit_summary?: { credited: number; told: number }
}

/** How many reporters heard about this release. */
export function toldText(r: ToldRelease): { text: string; tone: keyof typeof CHIP_TONE } {
  if (r.status === 'draft') {
    const n = r.credited_reporter_ids.length
    return { text: n > 0 ? `${pluralizeWithCount(n, 'reporter')} to tell` : 'No reporters to tell', tone: 'neutral' }
  }
  const s = r.credit_summary
  if (!s) return { text: 'Reporters told: unknown', tone: 'neutral' }
  if (s.credited === 0) return { text: 'No reporters to tell', tone: 'neutral' }
  if (s.told >= s.credited) return { text: `All ${pluralizeWithCount(s.credited, 'reporter')} told`, tone: 'ok' }
  return { text: `${s.told} of ${pluralizeWithCount(s.credited, 'reporter')} told`, tone: 'warn' }
}

/**
 * A release has reporters to tell (credited, or told): only then does its
 * row say how many heard (lead, on the owner's delegation, 2026-12-10: "No reporters to tell" on every
 * row said nothing).
 */
export function hasReportersToTell(r: Omit<ToldRelease, 'status'>): boolean {
  return (r.credit_summary?.credited ?? r.credited_reporter_ids.length) > 0
}
