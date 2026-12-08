/**
 * FILE: apps/admin/src/lib/reviewExperience.ts
 * PURPOSE: The AI review's experience findings (ADR 0131, N3/N6) as status rows: one shared word
 *          (ADR 0118) and a plain label each. Show-only until 2027-01-05: the verdict, the merge
 *          gate and every count ignore them; the console shows them beside the findings.
 *          Breakdown codes are shown as their plain labels (lib/experienceBreakdown.ts), never raw.
 */

import { ebLabel } from './experienceBreakdown'
import type { FixReviewExperience } from './fixReview'
import type { StatusWordState } from './statusWords'

interface ReviewExperienceRow {
  key: 'restores_flow' | 'new_breakdowns' | 'vertical_fit' | 'hypothesis_tested' | 'hides_useful_seam'
  label: string
  state: StatusWordState
  /** A short reason after the word; null when the word says it all. */
  reason: string | null
}

const TRI: Record<'yes' | 'no' | 'unknown', StatusWordState> = { yes: 'ok', no: 'needs_you', unknown: 'not_checked' }
const FLOW: Record<'yes' | 'partly' | 'no' | 'unknown', StatusWordState> = { ...TRI, partly: 'needs_you' }

/** The rows, in a fixed order. Empty for a review with no experience findings (an older review). */
export function reviewExperienceRows(exp: FixReviewExperience | null | undefined): ReviewExperienceRow[] {
  if (!exp) return []
  const breakdowns = (exp.new_breakdowns ?? []).map(ebLabel).filter((l): l is string => !!l)
  return [
    {
      key: 'restores_flow',
      label: 'Gets people back to what they were doing',
      state: FLOW[exp.restores_flow] ?? 'not_checked',
      reason: exp.restores_flow === 'partly' ? 'Only partly' : null,
    },
    {
      key: 'new_breakdowns',
      label: 'New ways it may break for people',
      state: breakdowns.length ? 'needs_you' : 'ok',
      reason: breakdowns.length ? breakdowns.join(' · ') : 'None seen',
    },
    { key: 'vertical_fit', label: 'Fixes the layer the diagnosis blamed', state: TRI[exp.vertical_fit] ?? 'not_checked', reason: null },
    { key: 'hypothesis_tested', label: "Tests run the diagnosis's check", state: TRI[exp.hypothesis_tested] ?? 'not_checked', reason: null },
    {
      key: 'hides_useful_seam',
      label: 'Keeps errors people need visible',
      state: exp.hides_useful_seam ? 'needs_you' : 'ok',
      reason: exp.hides_useful_seam ? 'It may hide one' : null,
    },
  ]
}
