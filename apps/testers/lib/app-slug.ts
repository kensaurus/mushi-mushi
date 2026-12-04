/**
 * The app slug of an /apps/<slug>/ page.
 *
 * `output: export` can only pre-render a fixed placeholder page, and the
 * CloudFront router (scripts/cloudfront-mushi-spa-router.js) serves that same
 * `_shell` page for EVERY /apps/<slug>/ request. On the live site useParams()
 * therefore returns `_shell`, never the slug the visitor asked for, and the
 * page loaded no app. The real slug is in the address bar, so it is read from
 * there whenever the route param is the placeholder. Any basePath and an
 * optional trailing slash are allowed: only the segment after /apps/ counts.
 */

/** The pre-rendered page every /apps/<slug>/ request is served. */
export const PLACEHOLDER_SLUG = '_shell'

function decodeSegment(s: string): string {
  try {
    return decodeURIComponent(s)
  } catch {
    return s
  }
}

/**
 * The slug to load: the route param when it is a real slug, else the
 * /apps/<slug>/ segment of `pathname`. Null when neither names an app (the
 * shell itself opened directly).
 */
export function appSlugFrom(paramSlug: string | string[] | undefined, pathname: string | null | undefined): string | null {
  const param = Array.isArray(paramSlug) ? paramSlug[0] : paramSlug
  if (param && decodeSegment(param) !== PLACEHOLDER_SLUG) return decodeSegment(param)
  const m = /\/apps\/([^/?#]+)\/?(?:index\.html)?$/.exec(pathname ?? '')
  const fromPath = m ? decodeSegment(m[1]!) : null
  return fromPath && fromPath !== PLACEHOLDER_SLUG ? fromPath : null
}
