/**
 * FILE: packages/server/supabase/functions/_shared/time-text.ts
 * PURPOSE: Keep dates and times through the PII scrub at ingest, so a stored
 *          report says when things happened. The scrubber's number patterns
 *          take `12:30:45` for an IPv6 address, `20261217123045`, a date range
 *          or epoch milliseconds for a card, and the end of
 *          `12:30:45.123-0500` for a phone.
 *
 * The scrubber itself is unchanged: it also feeds the model prompts, whose
 * recorded evaluation covers that exact file. scrub-host-fields.test.ts runs
 * this and the SDK's scrubber on the same cases.
 */
const DAY = String.raw`(?:19|20)\d\d-?(?:0[1-9]|1[0-2])-?(?:0[1-9]|[12]\d|3[01])`
const CLOCK = String.raw`(?:[01]?\d|2[0-3]):[0-5]\d:[0-5]\d(?:[.,]\d{1,9})?(?:Z|[+-]\d\d:?\d\d)?`
const COMPACT = String.raw`(?:[01]\d|2[0-3])[0-5]\d(?:[0-5]\d(?:\d{3})?)?`

/**
 * A day with a clock or a compact time, a day range, a day, a clock, or epoch
 * milliseconds, standing alone: next to a letter, a digit or a colon it is
 * part of something else (an IPv6 address, an ID). No card or phone starts
 * 19, 20 or 1 at these lengths.
 */
const TIME_IN_TEXT = new RegExp(
  String.raw`(?<![\w:.+-])(?:${DAY}(?:[T ]+${CLOCK}|[ -]+${DAY}|[ -]?${COMPACT})?|${CLOCK}|1\d{12})(?![\w:]|[.-]\d)`,
  'g',
)

/** Stands in for a time while the scrub runs: a private-use character, so no pattern matches it. */
const HOLD = '\uE0FF'

/** `scrub(text)` with the dates and times in it left as written. */
export function keepTimes(text: string, scrub: (text: string) => string): string {
  // Text that already holds the stand-in could not be put back in order.
  if (!text || text.includes(HOLD)) return scrub(text)
  const times: string[] = []
  const held = text.replace(TIME_IN_TEXT, (time) => (times.push(time), HOLD))
  if (times.length === 0) return scrub(text)
  return scrub(held).replaceAll(HOLD, () => times.shift() ?? '')
}
