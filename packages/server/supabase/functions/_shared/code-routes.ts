/**
 * FILE: packages/server/supabase/functions/_shared/code-routes.ts
 * PURPOSE: The web pages an app's code defines, read from the file paths the
 *          codebase index keeps (project_codebase_files.file_path), so
 *          Screens' website check can tell the app's own pages from the
 *          public pages its site map lists (glot.it, 5 Dec 2026: 20 of 25
 *          tiles were public SEO pages, and the page said "Every screen of
 *          your app").
 *
 *          Next.js only: `app/**\/page.*` and, when the repo has a
 *          next.config file or a pages/_app, `pages/**`. Expo Router's `app/` folder is a
 *          phone app's screens, not web pages (a website check of one took 17
 *          copies of its 404 page, 2026-12-04), so it is left to the worker's
 *          own capture; phoneAppAddresses only says which visited addresses
 *          are such screens. React Router needs the file contents, so it is
 *          worker-only too.
 *
 *          A route keeps its parameters as a pattern (`/words/[id]`): the
 *          check never opens a pattern, it uses it to fold look-alike pages
 *          ("1 of 214 pages like this").
 *
 * Pure, no imports: vitest imports it directly.
 */

/** File paths read per check, at most. */
export const CODE_ROUTE_FILES_MAX = 3000
/** Routes kept per app, at most. */
export const CODE_ROUTES_MAX = 300

const APP_PAGE_RE = /(?:^|\/)app\/(?:(.*)\/)?page\.(?:tsx|jsx|ts|js|mdx)$/
const PAGES_RE = /(?:^|\/)pages\/(.+)\.(?:tsx|jsx|ts|js|mdx)$/
const PAGES_APP_RE = /(?:^|\/)pages\/_app\.(?:tsx|jsx|ts|js)$/
const NEXT_CONFIG_RE = /(?:^|\/)next\.config\.(?:js|mjs|cjs|ts|mts)$/
/** A URL segment, or a [param], [...param] or [[...param]] pattern. */
const SEG_RE = /^(?:[A-Za-z0-9._~-]+|\[\[?(?:\.\.\.)?[A-Za-z0-9_]+\]?\])$/
const SKIP_DIR_RE = /(?:^|\/)(?:node_modules|\.next|dist|build|out|coverage|__tests__|test|tests|e2e)\//

/** The folder a route file belongs to: everything before its `app/` or `pages/` folder ('' at the repo root). */
function rootOf(path: string): string {
  const m = APP_PAGE_RE.exec(path) ?? PAGES_RE.exec(path)
  return m ? path.slice(0, m.index) : ''
}

/**
 * Pure: the route a Next.js file defines, or null. Route groups `(marketing)`
 * and parallel slots `@modal` are not in the address; `[id]` stays as a
 * pattern. API routes, `_app`, `_document`, `_error`, tests and build output
 * are not pages.
 */
export function codeRouteOfFile(filePath: string, opts: { pagesRouter?: boolean } = {}): string | null {
  const f = filePath.replace(/\\/g, '/')
  if (SKIP_DIR_RE.test(f) || /\.(?:test|spec|stories)\.[a-z]+$/i.test(f)) return null
  let segs: string[]
  const app = APP_PAGE_RE.exec(f)
  if (app) segs = (app[1] ?? '').split('/').filter(Boolean)
  else {
    const pages = opts.pagesRouter ? PAGES_RE.exec(f) : null
    if (!pages) return null
    const rel = pages[1]!
    if (/^(?:api\/|_app$|_document$|_error$|404$|500$)/.test(rel)) return null
    segs = rel.split('/').filter(Boolean)
    // A React component folder ("pages/SettingsPage.tsx") is not a Next.js page.
    if (segs.some((s) => /^[A-Z]/.test(s))) return null
    if (segs[segs.length - 1] === 'index') segs.pop()
  }
  segs = segs.filter((s) => !/^\(.*\)$/.test(s) && !s.startsWith('@'))
  if (segs.some((s) => !SEG_RE.test(s) || s.startsWith('_'))) return null
  return `/${segs.join('/')}`
}

/**
 * Pure: the app's web routes from its indexed file paths, sorted, at most
 * CODE_ROUTES_MAX. In a repo with several Next.js apps the one with the most
 * pages is kept (a monorepo's docs site is not the app being checked).
 */
export function codeRoutesFromFiles(filePaths: readonly string[]): string[] {
  const files = filePaths.slice(0, CODE_ROUTE_FILES_MAX).map((p) => p.replace(/\\/g, '/'))
  // A pages-router app: a next.config file, or a pages/_app (the server reads only paths that say "page").
  const pagesRouter = files.some((p) => (NEXT_CONFIG_RE.test(p) || PAGES_APP_RE.test(p)) && !SKIP_DIR_RE.test(p))
  const byRoot = new Map<string, Set<string>>()
  for (const f of files) {
    const route = codeRouteOfFile(f, { pagesRouter })
    if (!route) continue
    const root = rootOf(f)
    const set = byRoot.get(root) ?? new Set<string>()
    set.add(route)
    byRoot.set(root, set)
  }
  let best: Set<string> | null = null
  for (const set of byRoot.values()) if (!best || set.size > best.size) best = set
  return [...(best ?? [])].sort().slice(0, CODE_ROUTES_MAX)
}

/** Pure: a route with a parameter (`/words/[id]`, `/blog/[...slug]`). */
export function isCodePattern(route: string): boolean {
  return /\[[^\]]*\]/.test(route)
}

/**
 * Pure: a matcher for a pattern route (`/words/[id]` matches `/words/42`;
 * `[...slug]` takes one or more segments; `[[...slug]]` none or more).
 */
export function codePatternMatcher(pattern: string): RegExp {
  const parts = pattern.split('/').filter(Boolean)
  let src = ''
  for (const p of parts) {
    if (/^\[\[\.\.\.[^\]]+\]\]$/.test(p)) src += '(?:/[^?#]*)?'
    else if (/^\[\.\.\.[^\]]+\]$/.test(p)) src += '/[^?#]+'
    else if (/^\[[^\]]+\]$/.test(p)) src += '/[^/?#]+'
    else src += `/${p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`
  }
  return new RegExp(`^${src || '/'}/?$`, 'i')
}

/** Expo Router's own marker: its `app/` folder has a root `_layout` (Next.js calls it `layout`). */
const PHONE_LAYOUT_RE = /^(.*\/)?app\/_layout\.(?:tsx|jsx|ts|js)$/
const PHONE_SCREEN_RE = /^(.+)\.(?:tsx|jsx|ts|js)$/

/** Pure: the folders of the repository's phone apps, "apps/mobile" ('' at the repo root). */
export function phoneAppFolders(filePaths: readonly string[]): string[] {
  const found = filePaths.flatMap((p) => {
    const m = PHONE_LAYOUT_RE.exec(p.replace(/\\/g, '/'))
    return m && !SKIP_DIR_RE.test(p) ? [(m[1] ?? '').replace(/\/$/, '')] : []
  })
  return [...new Set(found)]
}

/** Pure: the addresses one Expo Router file answers to (`app/(tabs)/index.tsx`: "/" and, as the SDK reports it, "/index"). */
function phoneRoutesOf(rel: string): string[] {
  const file = PHONE_SCREEN_RE.exec(rel)?.[1]
  if (!file || /\.(?:test|spec|stories)$/i.test(file)) return []
  const segs = file.split('/').filter((s) => !/^\(.*\)$/.test(s))
  if (segs.some((s) => !SEG_RE.test(s) || s.startsWith('_'))) return []
  const full = `/${segs.join('/')}`
  return segs[segs.length - 1] === 'index' ? [`/${segs.slice(0, -1).join('/')}`, full] : [full]
}

/** A web app whose routes are not in its file paths: Vite, Angular, webpack and the like. A dot folder (`.ladle/`) is a tool's. */
const OTHER_WEB_RE = /^(?!\.|.*\/\.)(?:.*\/)?(?:(?:vite|webpack|rsbuild|rspack|craco|astro|nuxt|svelte|vue|remix|react-router|gatsby)[.-]config\.[cm]?[jt]s|angular\.json|app\/app\.config\.ts)$/
/** The folder a serve command names: `pnpm --filter @x/web`, `npm --prefix web`, `cd apps/web`. */
const SERVE_TARGET_RE = /(?:^|[\s;&])(?:--filter|-F|--prefix|--dir|--cwd|-C|--workspace|-w|cd)[=\s]+["']?([^\s"';&]+)/g
const SERVE_OTHER_RE = /(?:^|[\s;&/])(?:vite|ng|react-scripts|react-router|remix|astro|nuxt|webpack|gatsby|parcel|expo)(?=$|[\s;&:])/

/** Pure: whether a serve command serves the web app in this folder. Unsure is no. */
function servesFolder(serve: string, folder: string): boolean {
  if (SERVE_OTHER_RE.test(serve)) return false
  const target = [...serve.matchAll(SERVE_TARGET_RE)].at(-1)?.[1]?.replace(/^\.\//, '').replace(/\/$/, '')
  if (!target) return folder === ''
  return folder !== '' && (target === folder || target.split('/').at(-1) === folder.split('/').at(-1))
}

/**
 * Pure: which of these addresses are screens of a phone app in the same repository and no page of its web
 * app, by where the route files live. The visits of both apps are counted together, so a phone screen was
 * opened in the web app and showed its not-found page. Empty when it is not sure that the pages
 * found are all the pages of the app that is served: another web app is there whose routes are not in its
 * file paths, or the serve command names another folder, or none for an app in a folder.
 */
export function phoneAppAddresses(addresses: readonly string[], filePaths: readonly string[], serve: string): Map<string, string> {
  const out = new Map<string, string>()
  const files = filePaths.map((p) => p.replace(/\\/g, '/'))
  const pagesRouter = files.some((p) => PAGES_APP_RE.test(p) && !SKIP_DIR_RE.test(p))
  const phones = phoneAppFolders(files)
  const inPhone = (f: string) => phones.some((p) => p !== '' && f.startsWith(`${p}/`))
  if (files.some((f) => OTHER_WEB_RE.test(f) && !SKIP_DIR_RE.test(f) && !inPhone(f))) return out
  const web = new Set<string>()
  for (const f of files) {
    const route = inPhone(f) ? null : codeRouteOfFile(f, { pagesRouter })
    if (route !== null && servesFolder(serve, rootOf(f).replace(/(?:^|\/)src$/, ''))) web.add(route)
  }
  if (web.size === 0) return out
  const webMatchers = [...web].map(codePatternMatcher)
  for (const app of phones) {
    const dir = app ? `${app}/app/` : 'app/'
    const screens = [...new Set(files.filter((f) => f.startsWith(dir)).flatMap((f) => phoneRoutesOf(f.slice(dir.length))))].map(codePatternMatcher)
    for (const a of addresses) if (!out.has(a) && screens.some((m) => m.test(a)) && !webMatchers.some((m) => m.test(a))) out.set(a, app)
  }
  return out
}
