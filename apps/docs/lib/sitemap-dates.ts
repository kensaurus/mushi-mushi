/**
 * FILE: apps/docs/lib/sitemap-dates.ts
 * PURPOSE: Dates a page states about itself in front matter — the sitemap's
 *          `<lastmod>` and a blog post's `datePublished` — or none at all; and the date
 *          git has for a page's file.
 *
 * The sitemap used to stamp every URL with the build time (`new Date()`), so
 * all ~200 `<lastmod>` values were identical and changed on every deploy.
 * Search engines learn to ignore a lastmod that is never accurate, so a page
 * gets the date in its front matter, else the day its file last changed in git
 * (a build without the full history gives none, never a wrong one).
 */

/** A YAML date (already parsed to `Date`) or an ISO-ish string; anything else is no date. */
export function dateFromFrontMatter(value: unknown): Date | undefined {
  const date = value instanceof Date ? value : typeof value === 'string' ? new Date(value) : undefined
  return date && !Number.isNaN(date.getTime()) ? date : undefined
}

/** Front-matter keys checked in order: an explicit update date wins over the publish date. */
const DATE_KEYS = ['lastModified', 'updated', 'date'] as const

export function lastModifiedFromFrontMatter(frontMatter: Readonly<Record<string, unknown>> | undefined): Date | undefined {
  if (!frontMatter) return undefined
  for (const key of DATE_KEYS) {
    const date = dateFromFrontMatter(frontMatter[key])
    if (date) return date
  }
  return undefined
}

/**
 * `git log --format=%x00%cI --name-only` (newest first) to the newest commit
 * date per file.
 */
export function newestDatePerFile(log: string): Map<string, Date> {
  const dates = new Map<string, Date>()
  for (const commit of log.split('\0').slice(1)) {
    const [stamp = '', ...files] = commit.split('\n')
    const date = dateFromFrontMatter(stamp.trim())
    if (!date) continue
    for (const file of files) if (file && !dates.has(file)) dates.set(file, date)
  }
  return dates
}

/** When the page behind a docs route last changed in git; no date for a page git does not know. */
export function lastModifiedFromGit(route: string, dates: ReadonlyMap<string, Date>): Date | undefined {
  const path = route.replace(/^\/|\/$/g, '')
  return dates.get(`content/${path || 'index'}.mdx`) ?? dates.get(`content/${path}/index.mdx`)
}
