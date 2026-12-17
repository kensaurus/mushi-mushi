/**
 * FILE: packages/server/supabase/functions/_shared/time-text.ts
 * PURPOSE: A date or a time that the scrubber's number patterns would take for
 *          a card, a phone or an IPv6 address, so a report keeps when things
 *          happened. Server twin of isTimeText in
 *          packages/core/src/pii-scrubber.ts (scrub-host-fields.test.ts runs
 *          both on the same cases).
 *
 * Covered: a compact stamp (`20261217123045`, `2026-12-17 1230`), a date
 * range, epoch milliseconds, a clock (`12:30:45`), and the seconds and offset
 * of `12:30:45.123-0500`. No card starts 19, 20 or 1 at these lengths.
 */
const DAY = '(?:19|20)\\d\\d-?(?:0[1-9]|1[0-2])-?(?:0[1-9]|[12]\\d|3[01])'
const STAMP = new RegExp(
  `^(?:${DAY}(?:[ -]+${DAY}|[ -]?(?:[01]\\d|2[0-3])[0-5]\\d(?:[0-5]\\d(?:\\d{3})?)?)|1\\d{12})$`,
)
const CLOCK = /^(?:[01]?\d|2[0-3]):[0-5]\d:[0-5]\d$/

/** `before` and `after` are the characters around the match: a clock next to a colon is an address. */
export function isTimeText(match: string, before = '', after = ''): boolean {
  return (
    STAMP.test(match) ||
    (CLOCK.test(match) && before !== ':' && after !== ':') ||
    (before === ':' && /^\d\d\.\d{3,4}-\d{4}$/.test(match))
  )
}
