/**
 * FILE: packages/server/supabase/functions/_shared/site-not-found.ts
 * PURPOSE: Whether a page is the site's own not-found page. No imports, so a
 *          small function can use it without the scorecard's schemas.
 */

const NOT_FOUND_TEXT_RE = /^(?:404|410)\b|^(?:page )?not found\b|\b(?:404|410)\b.{0,40}\b(?:not found|does not exist|doesn['’]t exist|no such page)\b|\b(?:page|that page) (?:does not|doesn['’]t) exist\b/i

/**
 * Pure: the page is the site's not-found page: the server said 404 or 410,
 * or its title or first heading reads as one ("404 · yen-yen", "Page not
 * found"). A single-page app answers every address with 200 and draws its own
 * not-found page, so the words count as much as the status.
 */
export function siteNotFound(input: { statusCode?: unknown; title?: string | null; headings?: readonly string[] | null }): boolean {
  const code = Number(input.statusCode)
  if (code === 404 || code === 410) return true
  return [input.title ?? '', input.headings?.[0] ?? ''].some((t) => NOT_FOUND_TEXT_RE.test(t.trim()))
}
