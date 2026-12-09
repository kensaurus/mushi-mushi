/**
 * FILE: apps/admin/src/lib/firecrawlServer.ts
 * PURPOSE: Where a Firecrawl key sends its pages, and what that server can do,
 *          in plain words (Settings → Web tools). The server's
 *          _shared/web-fetch-provider.ts holds the same capability table.
 */

/**
 * Pure: where the key sends its pages and what that server can do, in plain
 * words.
 */
export function firecrawlServerLine(baseUrl: string | null | undefined): { where: string; can: string; cannot: string | null } {
  const b = (baseUrl ?? '').trim().replace(/\/+$/, '')
  if (!b || /^https:\/\/api\.firecrawl\.dev$/i.test(b)) {
    return { where: 'Firecrawl cloud', can: 'Reads, maps and searches pages, takes screenshots and watches pages for changes.', cannot: null }
  }
  return {
    where: `Your server at ${b.replace(/^https:\/\//i, '')}`,
    can: 'Reads, maps and searches pages.',
    cannot: 'A self-hosted Firecrawl cannot take screenshots, click inside pages or watch pages for changes; Screens uses your own computer for pictures.',
  }
}
