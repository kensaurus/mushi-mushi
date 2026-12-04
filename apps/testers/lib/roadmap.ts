/**
 * /roadmap/?app=<slug> shows one app's public roadmap. With no app chosen it
 * used to load a made-up "demo" app and showed an empty board (F2,
 * 2026-12-04); it now lists the apps a tester can see, each linking to its
 * roadmap. The slug is the marketplace app's own: the API resolves it to the
 * app's project (GET /v1/public/roadmap/:slug).
 */

/** The app whose roadmap to show, or null for the "Pick an app" list. */
export function roadmapSlugFrom(appParam: string | null | undefined): string | null {
  const slug = appParam?.trim()
  return slug ? slug : null
}

/** The roadmap page of one app (the site's trailingSlash form). */
export function roadmapHref(slug: string): string {
  return `/roadmap/?app=${encodeURIComponent(slug)}`
}

export interface RoadmapPickApp {
  slug: string
  name: string
  tagline: string | null
}

/** The marketplace list as "Pick an app" rows: named apps only, sorted by name, each once. */
export function roadmapPickList(apps: ReadonlyArray<{ slug?: unknown; name?: unknown; tagline?: unknown }>): RoadmapPickApp[] {
  const seen = new Set<string>()
  const out: RoadmapPickApp[] = []
  for (const a of apps) {
    if (typeof a.slug !== 'string' || !a.slug || seen.has(a.slug)) continue
    seen.add(a.slug)
    out.push({
      slug: a.slug,
      name: typeof a.name === 'string' && a.name.trim() ? a.name.trim() : a.slug,
      tagline: typeof a.tagline === 'string' && a.tagline.trim() ? a.tagline.trim() : null,
    })
  }
  return out.sort((x, y) => x.name.localeCompare(y.name))
}
