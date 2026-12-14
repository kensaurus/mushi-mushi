/**
 * FILE: apps/admin/src/lib/evidenceRung.ts
 * PURPOSE: The bug page's evidence rung (North Star G6, the owner's spec 2026-12-14): every claim
 *          shows how far it was proven, on three rungs:
 *            ○ not reproduced yet  (a description, a picture, a trace: the bug may be real, nothing
 *                                  made it happen again)
 *            ◐ reproduced          (the stored grade says a test or an agent made it happen again,
 *                                  ADR 0133 E3)
 *            ● a test failed before the fix and passed after it
 *                                  (the check that found the bug passed again once the fix went live,
 *                                  `live_confirmation.by === 'check'`, or an active bug guard: ADR 0129
 *                                  creates a guard only from a fail-to-pass proof)
 *          A person saying it works, Sentry going quiet or an acceptance check passing proves the fix
 *          works (ADR 0139 Confirmed), not that a test failed before it, so none of them fills ●.
 *          A guard that may no longer catch the bug (`lax_suspect`) or was removed does not either.
 *          Pure, so the strip and the "Why Mushi Mushi thinks this" card read the same answer.
 */

import { happenedEvidence, type AssessableReport } from './assessment'

export type EvidenceRung = 'unreproduced' | 'reproduced' | 'proven'

/** The guard fields the rung reads (lib/bugGuards.ts GuardRow). */
interface RungGuard {
  state: string
  testPath?: string | null
}

export interface RungReport extends AssessableReport {
  experience?: unknown
  live_confirmation?: { by?: string | null } | null
}

export const EVIDENCE_RUNG: Readonly<Record<EvidenceRung, { glyph: string; label: string }>> = {
  unreproduced: { glyph: '○', label: 'Not reproduced yet' },
  reproduced: { glyph: '◐', label: 'Reproduced' },
  proven: { glyph: '●', label: 'A test failed before the fix and passed after it' },
}

/** The rungs in one line, for the key under the Saw column. */
export const RUNG_KEY_LINE = '○ not reproduced · ◐ reproduced · ● a test failed before the fix and passed after'

export interface RungView {
  rung: EvidenceRung
  /** Where the rung comes from, for a hover. */
  hint: string
}

/** The report's rung, from what is stored: the live re-check, the bug guards and the graded evidence. */
export function evidenceRung(report: RungReport, guards?: ReadonlyArray<RungGuard> | null): RungView {
  if (report.live_confirmation?.by === 'check') {
    return { rung: 'proven', hint: 'The check that found this bug failed before the fix and passed again once the fix went live.' }
  }
  const guard = (guards ?? []).find((g) => g.state === 'active')
  if (guard) {
    const by = guard.testPath ? `The test ${guard.testPath}` : 'Its guard test'
    return { rung: 'proven', hint: `${by} failed before the fix and passed after it.` }
  }
  if (happenedEvidence(report).level === 'E3') {
    return { rung: 'reproduced', hint: 'A test or an agent made it happen again. No test has yet failed before a fix and passed after it.' }
  }
  return { rung: 'unreproduced', hint: 'Nothing has made it happen again yet. The signs on the report are all there is.' }
}
