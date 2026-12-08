/**
 * FILE: apps/admin/src/lib/experienceBreakdown.ts
 * PURPOSE: The console's copy of the Experience Breakdown labels (ADR 0131,
 *          docs/experience/breakdowns.md). People see these words, never the codes.
 *          Source of truth: packages/server/supabase/functions/_shared/experience-breakdown.ts;
 *          packages/server/src/__tests__/experience-breakdown.test.ts fails if the two drift.
 */

export const EB_CODES = [
  'ack', 'wait', 'con', 'reg', 'dup', 'exp', 'mis', 'dead', 'void', 'lang', 'hab', 'body', 'other', 'none',
] as const
export type EbCode = (typeof EB_CODES)[number]

const EB_FAMILIES = ['T', 'R', 'F', 'W', 'B', 'O', 'N'] as const
export type EbFamily = (typeof EB_FAMILIES)[number]

export const EB_FAMILY: Readonly<Record<EbCode, EbFamily>> = {
  ack: 'T', wait: 'T', con: 'T',
  reg: 'R', dup: 'R', exp: 'R', mis: 'R',
  dead: 'F', void: 'F',
  lang: 'W',
  hab: 'B', body: 'B',
  other: 'O',
  none: 'N',
}

/** @internal Exported for tests. */
export const EB_LABEL: Readonly<Record<EbCode, string>> = {
  ack: 'Nothing happened',
  wait: 'Kept waiting',
  con: 'Lost my place',
  reg: 'It went back',
  dup: 'It happened twice',
  exp: 'Not what I expected',
  mis: "Numbers don't agree",
  dead: 'Stuck, no way forward',
  void: 'Empty, no idea why',
  lang: "Doesn't speak my language",
  hab: 'Moved what I knew',
  body: 'Hard to use',
  other: 'Something acted behind my back',
  none: 'No experience impact',
}

export const EB_FAMILY_LABEL: Readonly<Record<EbFamily, string>> = {
  T: 'Time',
  R: 'Reality',
  F: 'Failure',
  W: 'Words',
  B: 'Body and habit',
  O: 'Others',
  N: 'No impact',
}

export const REPORTER_FEELING_LABEL: Readonly<Record<string, string>> = {
  nothing_happened: 'Nothing happens or it takes forever',
  lost_or_reverted: 'Something disappeared, went back, or happened twice',
  not_expected: "Not what I expected",
  stuck_after_error: 'Stuck after an error',
  dont_know_what_to_do: "I don't know what to do",
  changed_on_its_own: 'Something changed on its own',
  numbers_dont_add_up: "The numbers or status don't add up",
}

export const isEbCode = (v: unknown): v is EbCode =>
  typeof v === 'string' && (EB_CODES as readonly string[]).includes(v)

/** The plain label for a stored code; null for anything unknown, so a bad value never renders. */
export function ebLabel(code: unknown): string | null {
  return isEbCode(code) ? EB_LABEL[code] : null
}
