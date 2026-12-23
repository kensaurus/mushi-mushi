/**
 * FILE: packages/server/supabase/functions/_shared/plain-title.ts
 * PURPOSE: A PR title is one plain line. A fix attempt's `summary` is often an
 *          agent's whole message (markdown, backticks, several paragraphs),
 *          and the revert PRs Mushi opened used it as their title: nine
 *          "Revert …" PRs on glot.it read as paragraphs with asterisks
 *          (live walk 2026-12-01). The console's lib/plainTitle.ts does the
 *          same for titles it shows.
 *
 * Pure: no imports, no Deno globals; vitest imports it directly.
 */

/** Default length of a one-line title. */
const PLAIN_TITLE_MAX = 80

/** A link or picture as its words. One read: what is not a whole link stays, and nothing after the last ")" can be one. */
function linksAsWords(md: string): string {
  const last = md.lastIndexOf(')') + 1
  return md.slice(0, last).replace(/!?\[([^\]]*)(?:\](\([^)]*\))?|$)/g, (all, words: string, target?: string) => (target ? words : all)) + md.slice(last)
}

/** Markdown to one line of plain text: no fences, emphasis, backticks, headings, quotes, links or list markers. */
function flatten(md: string): string {
  // Takes the mark at a line's start, read once per run of blanks.
  const unmarked = (all: string, start: string, mark?: string) => (mark ? start : all)
  return linksAsWords(md.replace(/```[\s\S]*?```/g, ' ').replace(/```[\s\S]*$/, ' '))
    .replace(/`/g, '')
    .replace(/\*+/g, '')
    .replace(/(^|\s)__(\S)/g, '$1$2')
    .replace(/(\S)__(?=\s|$|[.,;:!?])/g, '$1')
    .replace(/(^|\n)\s*(#{1,6}\s+)?/g, unmarked)
    .replace(/(^|\n)\s*(>\s?)?/g, unmarked)
    .replace(/(^|\n)\s*((?:[-+•]|\d{1,2}[.)])\s+)?/g, unmarked)
    .replace(/\s+/g, ' ')
    .trim()
}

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
 * @internal Exported for unit tests only (callers title a revert with revertPrTitle).
 */
export function plainTitle(raw: string | null | undefined, max = PLAIN_TITLE_MAX): string {
  let text = flatten(raw ?? '')
  if (!text) return ''
  const revert = /^revert\s*[:"“'](?:\s*)/i.exec(text)
  if (revert) text = `Revert: ${text.slice(revert[0].length).replace(/["”']\s*$/, '').trim()}`
  const end = firstSentenceEnd(text, 12)
  if (end != null && end < text.length) text = text.slice(0, end)
  text = text.replace(/\.$/, '').trim()
  if (text.length <= max) return text
  const space = text.lastIndexOf(' ', max - 1)
  return `${(space > max / 2 ? text.slice(0, space) : text.slice(0, max - 1)).replace(/[\s,;:–-]+$/, '')}…`
}

/**
 * A bug's one-line title. An audit finding's summary is "Title — Description", so only the part
 * before the dash is the title (Fixes rows read "… pages. — Text and controls are too small…",
 * scorecard 2026-12-02). Not part of `plainTitle`: a PR title such as "release: b10 — density"
 * keeps its second half. Same rule as the console's lib/plainTitle.ts bugTitle.
 */
export function bugTitle(raw: string, max = PLAIN_TITLE_MAX): string {
  const dash = raw.indexOf(' — ')
  return plainTitle(dash >= 12 ? raw.slice(0, dash) : raw, max) || raw.trim()
}

/** Room for "Revert: " inside the 80-character title. */
const REVERT_PREFIX = 'Revert: '

/**
 * The title of a revert PR: "Revert: <the fix's short title>". The fix's
 * summary can be an agent's whole message; it goes in the PR body instead.
 */
export function revertPrTitle(fixTitle: string | null | undefined): string {
  const inner = plainTitle(fixTitle, PLAIN_TITLE_MAX - REVERT_PREFIX.length).replace(/^revert:\s*/i, '')
  return `${REVERT_PREFIX}${inner || 'a Mushi Mushi fix'}`
}
