/**
 * FILE: apps/admin/src/lib/personLabels.ts
 * PURPOSE: The Judge page's blind labels (ADR 0138): the choices a person picks from and the shape
 *          GET /v1/admin/projects/:id/breakdown-labels/next returns. The person sees Stage 1's
 *          extract only, never Jev's or Stage 2's answer. Pure, for tests.
 *          Codes mirror packages/server/supabase/functions/_shared/person-labels.ts.
 */

import { EB_CODES, EB_LABEL, REPORTER_FEELING_LABEL, type EbCode } from './experienceBreakdown'

export type PersonLabelCode = EbCode | 'unlisted' | 'cant_tell'

/** One line per kind, from docs/experience/breakdowns.md ("One line"), shown on hover. */
const ONE_LINE: Readonly<Record<EbCode, string>> = {
  ack: 'The person acted and got no sign it was received.',
  wait: 'A sign came, but the wait was long or showed no progress.',
  con: 'Context before saving was lost: typing, scroll, filters, selection, session.',
  reg: 'Something saved or sent later shows old, disappears, or differs between devices.',
  dup: 'One intended action took effect more than once.',
  exp: 'There was a response, but the result was not what the person expected.',
  mis: 'A number, status or success message contradicts another screen or reality.',
  dead: 'After a failure there is no next step at all.',
  void: 'An empty, zero or missing state whose meaning the person cannot tell.',
  lang: "Words, units, formats or culture do not match the person's world.",
  hab: 'A change broke something the person had learned to do.',
  body: 'Hard to press, see, reach or read.',
  other: 'An AI, an automation or another person acted without visibility or a way to undo.',
  none: 'Clean-ups, dependency bumps, test or verification reports.',
}

/** The buttons, in the rubric's order, then "None of these" and "Can't tell". */
export const LABEL_CHOICES: ReadonlyArray<{ code: PersonLabelCode; label: string; hint: string }> = [
  ...EB_CODES.map((code) => ({ code, label: EB_LABEL[code], hint: ONE_LINE[code] })),
  { code: 'unlisted', label: 'None of these', hint: 'A broken experience none of the kinds above fits.' },
  { code: 'cant_tell', label: "Can't tell", hint: 'The words are not enough to choose. Not counted toward the 200.' },
]

export interface LabelExtract {
  symptom: string | null
  action: string | null
  expected: string | null
  actual: string | null
  feeling: string | null
}

export interface NextLabelResponse {
  item: { reportId: string; extract: LabelExtract | null } | null
  remaining: number
  /**
   * `unverified` (R4-2): labels saved without "Verify it's you", kept but never counted; absent
   * from an older server.
   */
  counts: { labelled: number; target: number; mineThisWeek: number; perWeek: number; unverified?: number }
}

/** What POST …/breakdown-labels answers: `verified` only with a person's check (R4-2). */
export interface SaveLabelResponse {
  saved?: boolean
  verified?: boolean
  upgraded?: boolean
  /** Why a check was refused, when one was asked for. */
  proof?: string
}

/** The extract's rows, in the order Stage 2 reads them; empty fields left out. */
export function extractRows(e: LabelExtract): Array<{ label: string; text: string }> {
  const rows: Array<{ label: string; text: string }> = []
  if (e.symptom) rows.push({ label: 'What they saw', text: e.symptom })
  if (e.action) rows.push({ label: 'What they did', text: e.action })
  if (e.expected) rows.push({ label: 'What they expected', text: e.expected })
  if (e.actual) rows.push({ label: 'What happened', text: e.actual })
  if (e.feeling) rows.push({ label: 'They chose', text: REPORTER_FEELING_LABEL[e.feeling] ?? e.feeling })
  return rows
}

/** "N of 200 toward the System One check". */
export function counterLine(c: NextLabelResponse['counts']): string {
  return `${Math.min(c.labelled, c.target)} of ${c.target} toward the System One check`
}
