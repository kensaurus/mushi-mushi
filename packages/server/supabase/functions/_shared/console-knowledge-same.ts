/**
 * FILE: _shared/console-knowledge-same.ts
 * PURPOSE: Whether the live help index already holds exactly the texts of this release, so the
 * daily refill spends nothing on a day without a change. A hash covers the page, section and text.
 */
export function sameTexts(
  docs: ReadonlyArray<{ content_hash: string }>,
  live: ReadonlyArray<{ content_hash: string | null }>,
): boolean {
  const have = new Set(live.map((row) => row.content_hash));
  return docs.length === live.length && docs.every((d) => have.has(d.content_hash));
}
