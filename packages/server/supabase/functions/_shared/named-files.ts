/**
 * FILE: packages/server/supabase/functions/_shared/named-files.ts
 * PURPOSE: The file paths a report's text names. Its own file, with no imports: report-risk.ts needs the
 *          quality gate's path rules beside it, repo-target.ts must not carry them into api-loop and
 *          api-ext (upload budgets).
 */

const FILE_EXT = /\.(?:tsx?|jsx?|[cm]js|[cm]ts|vue|svelte|astro|css|scss|less|html?|sql|json|jsonc|ya?ml|toml|mdx?|py|rb|go|rs|java|kt|swift|php|sh|prisma|xml|plist|gradle|lock|env)$/i
const MAX_TEXT = 20_000

/** The files a text names: tokens of path characters that end in a known file extension, without ":line". */
export function namedFiles(text: string): string[] {
  const out = new Set<string>()
  for (const raw of text.slice(0, MAX_TEXT).split(/[^\w@.()[\]/:-]+/)) {
    const t = raw.replace(/:\d+(?::\d+)?(?:-\d+)?$/, '').replace(/^[(.:/-]+(?=[\w@[(.])/, '').replace(/[).:,-]+$/, '')
    if (t.length >= 4 && t.length <= 200 && FILE_EXT.test(t) && !/^https?:/i.test(raw)) out.add(t)
  }
  return [...out]
}
