/**
 * FILE: packages/server/supabase/functions/_shared/first-read-rules.ts
 * PURPOSE: Rules for Stage 1's first read that run after the model (review r7 S4, 2026-12-11,
 *          lead, on the owner's delegation):
 *            - border rule R1 in code: "if a workaround exists (another action reaches the goal),
 *              it is not `dead`" (docs/experience/breakdowns.md). Stage 1 answers `eb_workaround`
 *              beside its code; a `dead` with a workaround is refused whatever the model chose;
 *            - the first-read history: a first read replaced by another first read is kept, so
 *              the bug page can say it changed (the 2026-12-10 redo rewrote 43 codes and kept none).
 *          Used by the write-back (experience-writeback.ts), the eval (prompt-eval.ts) and
 *          fast-filter. Kept out of experience-breakdown.ts because `api` loads that file and
 *          does not need these (api upload budget).
 *
 * Pure: no Deno, database or zod imports.
 */

import { isEbCode, type EbCode, type FirstReadChange } from './experience-breakdown.ts'

/**
 * R1 after the model. R1 names no replacement, so this takes the read's own next yes (its
 * secondary) when that is a breakdown, else `exp`, the decision order's last resort ("not as
 * expected"). Anything other than a `dead` with `workaround === true` is unchanged.
 */
export function refuseDeadWithWorkaround(
  primary: EbCode,
  secondary: EbCode | null,
  workaround: unknown,
): { primary: EbCode; secondary: EbCode | null; refused: boolean } {
  if (primary !== 'dead' || workaround !== true) return { primary, secondary, refused: false }
  const next = secondary && secondary !== 'dead' && secondary !== 'none' ? secondary : 'exp'
  return { primary: next, secondary: null, refused: true }
}

/**
 * A Stage 1 answer with R1 applied to its `eb_primary` / `eb_secondary`, as the write-back will
 * store them; any other answer is returned as it is. Fix first's check (firstReadNeedsCheck) and
 * the eval read this, so both see the code that is written, not the model's raw `dead`.
 */
export function ruledFirstRead<T>(answer: T): T {
  if (!answer || typeof answer !== 'object') return answer
  const o = answer as Record<string, unknown>
  if (!isEbCode(o.eb_primary)) return answer
  const ruled = refuseDeadWithWorkaround(o.eb_primary, isEbCode(o.eb_secondary) && o.eb_primary !== 'none' ? o.eb_secondary : null, o.eb_workaround)
  return ruled.refused ? ({ ...o, eb_primary: ruled.primary, eb_secondary: ruled.secondary } as T) : answer
}

/** At most this many replaced first reads are kept, the newest. */
export const FIRST_READ_HISTORY_MAX = 5

/** Stored first-read history: unknown entries dropped, the newest FIRST_READ_HISTORY_MAX kept. */
export function normalizeFirstReadHistory(v: unknown): FirstReadChange[] {
  return (Array.isArray(v) ? v : [])
    .map((x): FirstReadChange | null => {
      const o = x && typeof x === 'object' ? (x as Record<string, unknown>) : {}
      const at = typeof o.at === 'string' && !Number.isNaN(Date.parse(o.at)) ? o.at : null
      if (!isEbCode(o.code) || !at) return null
      const why = typeof o.why === 'string' && o.why.trim() ? o.why.trim().slice(0, 200) : null
      return { code: o.code, at, why }
    })
    .filter((x): x is FirstReadChange => x !== null)
    .slice(-FIRST_READ_HISTORY_MAX)
}

/**
 * The history to store when a breakdown from `source` with code `to` replaces the stored one: the
 * stored history, plus the stored first read when a first read with a different code replaces it.
 */
export function nextFirstReadHistory(
  stored: { eb_primary?: unknown; experience?: unknown },
  source: string,
  to: EbCode,
  at: string,
): FirstReadChange[] {
  const exp = stored.experience && typeof stored.experience === 'object' ? (stored.experience as Record<string, unknown>) : {}
  const history = normalizeFirstReadHistory(exp.history)
  const from = stored.eb_primary
  if (source !== 'stage1' || exp.source !== 'stage1' || !isEbCode(from) || from === to) return history
  const why = Array.isArray(exp.evidence) && typeof exp.evidence[0] === 'string' ? exp.evidence[0] : null
  return normalizeFirstReadHistory([...history, { code: from, at, why }])
}

/** The committed agreement record's shape (first-read-agreement.json). */
export interface FirstReadAgreementRecord {
  bar: number
  minN: number
  gatePath: string
  measurements: Array<{ path: string; measuredOn: string; n: number; familiesKappa: number | null }>
}

/**
 * May a first read be named in full (lead, on the owner's delegation, review r7 S4)? Only the
 * newest measurement on the gate path (stored first reads) counts, and only with at least minN
 * person-written reports and a family κ at or above the bar; anything less is not measured.
 * The console's copy is apps/admin/src/lib/firstReadAgreement.ts speciesWordsAllowed;
 * first-read-r7.test.ts checks the two decide alike.
 */
export function firstReadSpeciesShown(r: FirstReadAgreementRecord): boolean {
  const onPath = r.measurements.filter((m) => m.path === r.gatePath).sort((a, b) => b.measuredOn.localeCompare(a.measuredOn))
  const m = onPath[0]
  if (!m || !Number.isInteger(m.n) || m.n < r.minN) return false
  return typeof m.familiesKappa === 'number' && Number.isFinite(m.familiesKappa) && m.familiesKappa >= r.bar
}
