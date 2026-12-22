/**
 * FILE: packages/server/supabase/functions/_shared/release-body.ts
 * PURPOSE: The changelog no model writes: fixed reports as an escaped, link-free
 *          list. release-builder stores it for automatic drafts and when the AI
 *          wrote nothing; the console offers it for a draft that has no text.
 */

export interface ReleaseBodyReport {
  summary: string | null
  description: string | null
}

/** Cut at a word, with an ellipsis; one endless word is cut where it stands. */
function clipAtWord(text: string, max: number): string {
  if (text.length <= max) return text
  const cut = text.slice(0, max - 1)
  const space = cut.lastIndexOf(' ')
  return `${(space > max / 2 ? cut.slice(0, space) : cut).replace(/[\s,;:.\u2014-]+$/, '')}…`
}

/** A summary reads "What broke — the longer explanation"; the notes need the first part. */
function headline(summary: string): string {
  const at = summary.search(/\s\u2014\s/)
  return at >= 12 ? summary.slice(0, at) : summary
}

/** The short name of a fixed bug in the release panel: the same words the plain list uses, unescaped. */
export function releaseItemTitle(r: ReleaseBodyReport & { title?: string | null }, max = 160): string {
  const text = r.title?.trim() || headline(r.summary?.trim() ?? '') || r.description?.trim() || 'A reported bug'
  return clipAtWord(text.replace(/\s+/g, ' '), max)
}

/**
 * One line of reporter-supplied text made safe to publish unread: control
 * characters and line breaks flattened, links removed (GFM autolinks bare
 * URLs and `www.` hosts), and every inline markdown / HTML metacharacter
 * backslash-escaped, so no link, image, emphasis, code span, table cell,
 * entity, email autolink or tag survives. The text always follows
 * "- Fixed: ", so line-start syntax (#, 1., -, +, >) cannot apply.
 */
export function sanitizeReleaseLine(text: string, max = 160): string {
  const flat = text
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, '[link removed]')
    .replace(/\bwww\.\S+/gi, '[link removed]')
    .replace(/\s+/g, ' ')
    .trim()
  return clipAtWord(flat, max).replace(/[\\`*_{}[\]()<>|~&@]/g, (ch) => `\\${ch}`)
}

/** The body of an automatic release: fixed reports listed verbatim, escaped. */
export function deterministicReleaseBody(reports: readonly ReleaseBodyReport[]): string {
  if (reports.length === 0) return 'No changes tracked for this release.'
  const lines = reports.map((r) => {
    const text = sanitizeReleaseLine(headline(r.summary?.trim() ?? '') || r.description?.trim() || 'A reported bug')
    return `- Fixed: ${text || 'a reported bug'}`
  })
  return `## Bug fixes\n\n${lines.join('\n')}`
}
