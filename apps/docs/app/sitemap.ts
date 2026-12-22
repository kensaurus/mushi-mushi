import { execFileSync } from 'node:child_process'
import type { MetadataRoute } from 'next'
import type { PageMapItem } from 'nextra'
import { getPageMap } from 'nextra/page-map'
import { isNoindexFrontMatter } from '../lib/noindex'
import { lastModifiedFromFrontMatter, lastModifiedFromGit, newestDatePerFile } from '../lib/sitemap-dates'
import { DOCS_SITE, PRODUCT_ROOT } from '../lib/structured-data'

// Canonical docs origin — matches `metadataBase` + openGraph in app/layout.tsx.
const SITE = DOCS_SITE

type FrontMatter = Readonly<Record<string, unknown>> | undefined

function frontMatterOf(item: PageMapItem): FrontMatter {
  return 'frontMatter' in item ? (item.frontMatter as FrontMatter) : undefined
}

/**
 * Walk Nextra’s nested page map and collect every route that is a real PAGE.
 *
 * A folder appears in the page map with a `route` whether or not it has an
 * index page, so adding every route emitted `/integrations` — a directory
 * holding only `_meta.ts` and `cursor.mdx` — and the sitemap advertised a URL
 * that 404s. Checked against production: every content folder carrying an
 * `index.mdx` returns 200 and `integrations`, the only one without, is the
 * single 404. So a folder counts only when it has an index child, and its
 * front matter (for `<lastmod>`) is that index page's.
 */
function collectRoutes(items: PageMapItem[], acc: Map<string, Date | undefined>): void {
  for (const item of items) {
    const children = 'children' in item && Array.isArray(item.children) ? item.children : null
    // A leaf is always a page. A folder is one only if it has an index child.
    const index = children?.find((c) => 'name' in c && c.name === 'index')
    const isPage = !children || index !== undefined
    // A page whose front matter sets `robots: { index: false }` is noindex
    // (lib/noindex.ts) and a sitemap may submit only indexable URLs.
    const frontMatter = frontMatterOf(index ?? item)
    if (
      isPage &&
      'route' in item &&
      item.route.startsWith('/') &&
      !item.route.includes('#') &&
      !isNoindexFrontMatter(frontMatter)
    ) {
      acc.set(item.route, lastModifiedFromFrontMatter(frontMatter))
    }
    if (children) {
      collectRoutes(children, acc)
    }
  }
}

/**
 * App routes that set `robots: { index: false }` in their own metadata. The
 * page map lists them like any page, and a sitemap may only submit indexable
 * URLs: Search Console flagged `/r` as "submitted URL marked noindex".
 * Add a route here whenever its page.tsx opts out of indexing.
 */
const NOINDEX_ROUTES: ReadonlySet<string> = new Set(['/r'])

/**
 * Newest commit per content file. Empty in a shallow clone (every file would
 * carry the same, wrong date) and where git is missing, as in a Docker build.
 */
function gitDates(): ReadonlyMap<string, Date> {
  const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] })
  try {
    if (git('rev-parse', '--is-shallow-repository').trim() !== 'false') return new Map()
    return newestDatePerFile(git('-c', 'core.quotePath=false', 'log', '--format=%x00%cI', '--name-only', '--relative', '--', 'content'))
  } catch {
    return new Map()
  }
}

export const dynamic = 'force-static'

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const routes = new Map<string, Date | undefined>()
  collectRoutes(await getPageMap(), routes)
  for (const route of NOINDEX_ROUTES) {
    routes.delete(route)
  }

  // The landing's canonical is the product root (see [[...mdxPath]]/page.tsx),
  // so the sitemap must list that URL — not the /docs duplicate — for `/`.
  // `lastModified` only when front matter or git dates the page (lib/sitemap-dates.ts).
  const dates = gitDates()
  return [...routes.keys()].sort().map((route) => {
    const lastModified = routes.get(route) ?? lastModifiedFromGit(route, dates)
    return {
      url: route === '/' ? PRODUCT_ROOT : `${SITE}${route}`,
      ...(lastModified ? { lastModified } : {}),
      changeFrequency: 'weekly',
      priority: route === '/' ? 1 : 0.7,
    }
  })
}
