/**
 * FILE: packages/server/supabase/functions/_shared/time-text.ts
 * PURPOSE: Keep a full ISO time (`2026-12-17T12:30:45.123-0500`) through the
 *          PII scrub at ingest. The scrubber's phone pattern takes its end,
 *          `45.123-0500`, for a number.
 *
 * Only this form, with the date, the T and the zone, is kept: nothing else
 * looks like it. A bare clock, a compact stamp, a date range or epoch
 * milliseconds can also be a national ID, a phone or part of an email, and
 * what could be personal data is redacted (2026-12-18).
 *
 * The scrubber itself is unchanged: it also feeds the model prompts, whose
 * recorded evaluation covers that exact file. scrub-hostile-cases.test.ts runs
 * this and the SDK's scrubber on the same cases.
 */

/** Standing alone: next to a letter, a digit, an @ or another mark it is part of something else. */
const ISO_TIME =
  /(?<![\w@.+:/-])\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,9})?(?:Z|[+-](?:0\d|1[0-4]):?[0-5]\d)(?![\w@:/+-]|\.\w|\s\d{3})/g

/** Stands in for a time while the scrub runs: a private-use character, so no pattern matches it. */
const HOLD = '\uE0FF'

/** `scrub(text)` with the full ISO times in it left as written. Run it on text already free of emails and keys. */
export function keepTimes(text: string, scrub: (text: string) => string): string {
  // Text that already holds the stand-in could not be put back in order.
  if (!text || text.includes(HOLD)) return scrub(text)
  const times: string[] = []
  const held = text.replace(ISO_TIME, (time) => (times.push(time), HOLD))
  if (times.length === 0) return scrub(text)
  return scrub(held).replaceAll(HOLD, () => times.shift() ?? '')
}
