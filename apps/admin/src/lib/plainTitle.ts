/**
 * FILE: apps/admin/src/lib/plainTitle.ts
 * PURPOSE: A PR or fix title, as the console shows it: one plain line.
 *          A fix attempt's `summary` is often an agent's whole message
 *          (markdown, backticks, several paragraphs). On 2026-12-01 nine
 *          "Revert …" PRs from the Mushi bot read as paragraphs with
 *          asterisks in the console. Same rules as the server's
 *          _shared/plain-title.ts, which titles the revert PRs it opens.
 */

import { packageFirst, trackerIdLast } from './format'
import { plainText } from './proposedFix'

/** Default length of a one-line title. */
const PLAIN_TITLE_MAX = 80

/** Index just past the first sentence end at or after `min` ("x. ", "y!"), never a version or list number. */
function firstSentenceEnd(text: string, min: number): number | null {
  const re = /[^\s\d][.!?](?=\s|$)/g
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const end = m.index + 2
    if (end >= min) return end
  }
  return null
}

/**
 * One plain line: markdown stripped, cut at the first sentence, at most `max`
 * characters (cut at a word, with "…"). A trailing full stop is dropped, as
 * titles have none. `Revert "X"` reads `Revert: X`.
 */
export function plainTitle(raw: string | null | undefined, max = PLAIN_TITLE_MAX): string {
  let text = plainText(raw ?? '').replace(/(^|\s)__(\S)/g, '$1$2').replace(/(\S)__(?=\s|$|[.,;:!?])/g, '$1')
  if (!text) return ''
  const revert = /^revert\s*[:"“']\s*/i.exec(text)
  if (revert) text = `Revert: ${text.slice(revert[0].length).replace(/["”']\s*$/, '').trim()}`
  const end = firstSentenceEnd(text, 12)
  if (end != null && end < text.length) text = text.slice(0, end)
  text = text.replace(/\.$/, '').trim()
  if (text.length <= max) return text
  const space = text.lastIndexOf(' ', max - 1)
  return `${(space > max / 2 ? text.slice(0, space) : text.slice(0, max - 1)).replace(/[\s,;:–-]+$/, '')}…`
}

/** A title to show, or `fallback` when the text is empty once plain. */
export function plainTitleOr(raw: string | null | undefined, fallback: string, max = PLAIN_TITLE_MAX): string {
  return plainTitle(raw, max) || fallback
}

/**
 * A bug's one-line title. An audit finding's summary is "Title — Description", so only the
 * part before the dash is the title (scorecard 2026-12-02). Not part of `plainTitle`: a PR
 * title such as "release: b10 — density" keeps its second half.
 */
export function bugTitle(raw: string, max = PLAIN_TITLE_MAX): string {
  const dash = raw.indexOf(' — ')
  return plainTitleOr(packageFirst(dash >= 12 ? raw.slice(0, dash) : raw), raw, max)
}

/** Guards a description with no sentence end; the same number as the server's reportTitle. */
const REPORT_TITLE_MAX = 300

/** A bug's title text, from the server or a row, as one line; a leading tracker id goes last. Empty stays empty. */
export function reportHeadline(raw: string, max = REPORT_TITLE_MAX): string {
  return trackerIdLast(bugTitle(raw.trim(), max))
}

/**
 * A bug's title, the one way the console picks it: its title, else its summary, else what the reporter
 * wrote. REGRESSION (2027-01-01): one bug had its title on Bugs and its summary on Fixes and in the search.
 * The server's _shared/report-display-title.ts `reportTitle` gives the same words (reportTitle.parity.test.ts).
 */
export function reportTitle(row: { title?: string | null; summary?: string | null; description?: string | null } | null | undefined, max = REPORT_TITLE_MAX): string | null {
  const raw = [row?.title, row?.summary, row?.description].map((t) => t?.trim()).find(Boolean)
  return raw ? reportHeadline(raw, max) : null
}
