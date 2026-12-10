/**
 * FILE: apps/admin/src/lib/foldView.ts
 * PURPOSE: Which fix a report's fold note is about, and what to call it (F8, R11).
 *
 * `reports.custom_metadata.folded_into` records that ONE fix PR (`from_pr_number`) closed because
 * it was folded into a batch PR. The note stays on the report after that fix. Review r3 P1-1
 * (report 156e1414, 2026-12-10): the bug page put it on the NEXT fix, "PR #1457 closed, folded
 * into #1418 (not merged yet)", although #1414 was the PR folded, #1418 had merged on 7 Dec, and
 * Decide for me had closed #1457. A note applies to a fix only when it names that fix's PR; a
 * note written before `from_pr_number` existed applies only to a fix started before the fold.
 * Mirrors the server's bug-state.ts `foldIsAbout`.
 */

export interface FoldNote {
  /** The batch PR. */
  number: number
  url: string | null
  /** When the batch merged without proof it carried this fix (fix-release-ship.ts, R11). */
  mergedAt: string | null
  /** When the fold was recorded. */
  at: string | null
}

interface FoldAttempt {
  pr_number?: number | null
  created_at?: string | null
}

function str(v: unknown): string | null {
  return typeof v === 'string' && v ? v : null
}

/** The fold note when it is about this attempt's PR; null otherwise. */
export function foldForAttempt(customMetadata: unknown, attempt: FoldAttempt | null | undefined): FoldNote | null {
  if (!attempt) return null
  const meta = customMetadata && typeof customMetadata === 'object' ? (customMetadata as Record<string, unknown>) : null
  const f = meta?.folded_into && typeof meta.folded_into === 'object' ? (meta.folded_into as Record<string, unknown>) : null
  if (!f || typeof f.pr_number !== 'number') return null
  const at = str(f.at)
  if (typeof f.from_pr_number === 'number') {
    if (attempt.pr_number == null || f.from_pr_number !== attempt.pr_number) return null
  } else {
    const foldMs = Date.parse(at ?? '')
    const startMs = Date.parse(attempt.created_at ?? '')
    if (Number.isFinite(foldMs) && Number.isFinite(startMs) && foldMs < startMs) return null
  }
  return { number: f.pr_number, url: str(f.pr_url), mergedAt: str(f.merged_at), at }
}

/**
 * The fix trail's words for a closed fix PR and its batch, true to what happened:
 *   shipped (the batch carried it, `merged_via_pr_number`) → "… folded into #N (merged)"
 *   the fold was recorded after the batch merged → "… which had already merged, so this change did not ship"
 *   the batch merged and Mushi Mushi found none of its lines → "… which merged without this change"
 *   otherwise → "… (not merged yet)"
 */
export function foldTrailText(prNumber: number | null | undefined, batch: number, opts: { shipped: boolean; fold: FoldNote | null }): string {
  const own = prNumber != null ? `PR #${prNumber}` : 'Its PR'
  if (opts.shipped) return `${own} closed, folded into #${batch} (merged)`
  const merged = Date.parse(opts.fold?.mergedAt ?? '')
  if (Number.isFinite(merged)) {
    const at = Date.parse(opts.fold?.at ?? '')
    return Number.isFinite(at) && at > merged
      ? `${own} closed, folded into #${batch}, which had already merged, so this change did not ship`
      : `${own} closed, folded into #${batch}, which merged without this change`
  }
  return `${own} closed, folded into #${batch} (not merged yet)`
}
