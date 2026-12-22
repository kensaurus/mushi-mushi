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

/**
 * One line of reporter-supplied text made safe to publish unread: control
 * characters and line breaks flattened, links removed (GFM autolinks bare
 * URLs and `www.` hosts), and every inline markdown / HTML metacharacter
 * backslash-escaped, so no link, image, emphasis, code span, table cell,
 * entity, email autolink or tag survives. The text always follows
 * "- Fixed: ", so line-start syntax (#, 1., -, +, >) cannot apply.
 */
export function sanitizeReleaseLine(text: string, max = 160): string {
  return text
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, '[link removed]')
    .replace(/\bwww\.\S+/gi, '[link removed]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max)
    .replace(/[\\`*_{}[\]()<>|~&@]/g, (ch) => `\\${ch}`)
}

/** The body of an automatic release: fixed reports listed verbatim, escaped. */
export function deterministicReleaseBody(reports: readonly ReleaseBodyReport[]): string {
  if (reports.length === 0) return 'No changes tracked for this release.'
  const lines = reports.map((r) => {
    const text = sanitizeReleaseLine(r.summary?.trim() || r.description?.trim() || 'A reported bug')
    return `- Fixed: ${text || 'a reported bug'}`
  })
  return `## Bug fixes\n\n${lines.join('\n')}`
}
