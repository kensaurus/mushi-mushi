// SPDX-License-Identifier: MIT
/**
 * Start paths read from the source, so discovery reaches pages nothing links
 * to (a settings tab only the sidebar opens, a page behind a button).
 *
 * - React Router: absolute `path="/x"` props and `path: '/x'` route objects.
 *   Relative child paths are left to the crawler, which follows the links
 *   their layouts render.
 * - Next.js: `app/**\/page.*` files, and `pages/**\/*.*` files only where
 *   that folder is a Next pages router (`pages/` or `src/pages/` of an app
 *   with `next.config.*`, or a `pages/` holding `_app.*`). A Vite app's
 *   `src/pages/ActivityPage.tsx` is a component, not the route `/ActivityPage`.
 * - Expo Router: every file under an `app/` folder that holds `_layout.*`
 *   (groups like `(tabs)` dropped, `index` is its folder, `_layout` and
 *   `+not-found` skipped).
 * - Anything with a parameter (`:id`, `[id]`, `*`) is skipped as a start
 *   path: there is no safe value to invent for it. routePatternsFromSource
 *   keeps them, for Screens' coverage (ADR 0137).
 * - String literals that are not page paths are dropped: unfilled templates
 *   (`/${path}`), OpenAPI `{param}`, API paths (`/v1/`, `/api/`,
 *   `/functions/v1/`, `/rest/v1/`, `/auth/v1/`, GitHub's `/repos/`), files
 *   (`/og.png`), and component names (`/ActivityPage`).
 * - In a monorepo the routes of one app come back, never a mix: the app (the
 *   nearest folder with a package.json) whose routes match the known paths
 *   best, then the one declaring the most routes. A catch-all
 *   (`[[...mdxPath]]`) matches everything, so it never counts as a match.
 */

import { closeSync, existsSync, fstatSync, openSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, posix, relative } from 'node:path'

const SKIP_DIRS = new Set(['node_modules', '.git', '.next', 'dist', 'build', '.turbo', '.worktrees', '.mushi', '.mushi-ux', 'coverage', '__tests__'])
const SOURCE_RE = /\.(tsx|ts|jsx|js|mjs)$/
const MAX_FILES = 4000

function isStatic(path: string): boolean {
  return path.startsWith('/') && !/[:*[\]]/.test(path) && !path.includes('//')
}

/** Pure, for tests: absolute static paths declared in one React Router source file. */
export function reactRouterPaths(source: string): string[] {
  const out: string[] = []
  // `(?:\{\s*)?`, not `\{?\s*`: two adjacent `\s*` made a run of spaces with
  // no quote after it quadratic (CodeQL js/polynomial-redos).
  const re = /\bpath\s*[=:]\s*(?:\{\s*)?(["'`])(\/[^"'`]*)\1/g
  for (const m of source.matchAll(re)) if (isStatic(m[2])) out.push(m[2])
  return out
}

/** Pure, for tests: the URL path a Next.js route file serves, or null. */
export function nextRoutePath(relFile: string): string | null {
  const path = nextRoutePattern(relFile)
  return path && isStatic(path) ? path : null
}

/**
 * Pure: every React Router path in one source file, parameters kept
 * (`/words/:id`): the code map's view of the app for coverage (ADR 0137).
 * @internal Exported for tests only.
 */
export function reactRouterPatterns(source: string): string[] {
  const out: string[] = []
  const re = /\bpath\s*[=:]\s*(?:\{\s*)?(["'`])(\/[^"'`]*)\1/g
  for (const m of source.matchAll(re)) if (!m[2].includes('//') && m[2].length <= 300) out.push(m[2])
  return out
}

/** @internal Exported for tests. Pure: the URL pattern a Next.js route file serves, parameters kept (`/learn/[slug]`), or null. */
export function nextRoutePattern(relFile: string): string | null {
  const parts = relFile.split(/[\\/]/)
  const appAt = parts.lastIndexOf('app')
  const pagesAt = parts.lastIndexOf('pages')
  let segs: string[]
  if (appAt >= 0 && /^page\.(tsx|jsx|ts|js|mdx)$/.test(parts[parts.length - 1])) {
    segs = parts.slice(appAt + 1, -1).filter((s) => !/^\(.*\)$/.test(s) && !s.startsWith('@'))
  } else if (pagesAt >= 0 && SOURCE_RE.test(parts[parts.length - 1])) {
    segs = parts.slice(pagesAt + 1)
    const last = segs.pop()?.replace(SOURCE_RE, '') ?? ''
    if (last.startsWith('_') || segs[0] === 'api') return null
    if (last !== 'index') segs.push(last)
  } else {
    return null
  }
  const path = '/' + segs.join('/')
  return path.includes('//') ? null : path
}

/**
 * Pure, for tests: the URL pattern an Expo Router file serves, or null.
 * `relFile` is under an `app/` folder the caller already knows is Expo's (it
 * has `_layout.*`). Groups (`(tabs)`) are not part of the address; `index` is
 * its folder; `_layout`, `+not-found`, `+html`, API routes (`+api`) and other
 * `_`/`+` files have no address. Parameters stay (`/words/[id]`).
 * @internal Exported for tests.
 */
export function expoRoutePath(relFile: string): string | null {
  const parts = relFile.split(/[\\/]/)
  const appAt = parts.lastIndexOf('app')
  if (appAt < 0) return null
  const file = parts[parts.length - 1] ?? ''
  if (!/\.(tsx|jsx|ts|js)$/.test(file) || /\.d\.ts$/.test(file) || /\+api\.(tsx|jsx|ts|js)$/.test(file)) return null
  const name = file.replace(/\.(tsx|jsx|ts|js)$/, '')
  if (name.startsWith('_') || name.startsWith('+')) return null
  const dirs = parts.slice(appAt + 1, -1)
  if (dirs.some((d) => d.startsWith('_') || d.startsWith('+') || d.startsWith('.') || d === 'components')) return null
  const segs = [...dirs, ...(name === 'index' ? [] : [name])].filter((s) => !/^\(.*\)$/.test(s))
  const path = '/' + segs.join('/')
  return path.includes('//') ? null : path
}

const EXPO_LAYOUT_RE = /^_layout\.(tsx|jsx|ts|js)$/

/** The `app/` folder a file is in, when it is Expo Router's (it holds `_layout.*`; Next's has `layout.*`). */
function expoAppDir(root: string, relFile: string, cache: Map<string, boolean>): boolean {
  const parts = relFile.split(/[\\/]/)
  const appAt = parts.lastIndexOf('app')
  if (appAt < 0) return false
  const dir = join(root, ...parts.slice(0, appAt + 1))
  let is = cache.get(dir)
  if (is === undefined) {
    try {
      is = readdirSync(dir).some((n) => EXPO_LAYOUT_RE.test(n))
    } catch {
      is = false
    }
    cache.set(dir, is)
  }
  return is
}

/**
 * A route worth a screen in the burndown: concrete (no template or dynamic
 * segments) and not an error, auth-callback, API or dev-only page.
 */
export function isWorthVisiting(route: string): boolean {
  return route.startsWith('/') && !/[$[{:*]/.test(route) && !/^\/(api|_|404|500)(\/|$)|\/callback(\/|$)|^\/dev(\/|$)/.test(route)
}

/** First segments of API paths, never pages: Mushi's and Supabase's own, and GitHub's REST API. */
const API_PATH_RE = /^\/(?:(?:v\d+|api|graphql)(?:\/|$)|(?:functions|rest|auth|storage|realtime)\/v\d+(?:\/|$)|repos\/)/i
/** A file, not a page: the last segment ends in an asset or data extension. */
const FILE_PATH_RE = /\.(?:json|xml|txt|csv|png|jpe?g|gif|webp|avif|svg|ico|css|js|mjs|map|webmanifest|pdf|zip|woff2?|ttf|mp4|webm|mp3|wav|md|mdx|html?|ya?ml)$/i
/** A component's name (`ActivityPage`, `AcceptInvitePage`), not an address segment. */
const COMPONENT_SEGMENT_RE = /^[A-Z][a-z0-9]+[A-Z][A-Za-z0-9]*$/

/**
 * A string literal that can be a page of the app: no unfilled template, no
 * OpenAPI `{param}`, no API or file path, no spaces, no component name.
 * Route parameters (`:id`, `[id]`) are allowed; callers decide on them.
 * @internal Exported for tests.
 */
export function isPagePath(path: string): boolean {
  if (!path.startsWith('/') || path.length > 300 || path.includes('//')) return false
  if (/[\s{}$?#\\]/.test(path) || API_PATH_RE.test(path)) return false
  const segs = path.split('/').filter(Boolean)
  const last = segs[segs.length - 1] ?? ''
  if (FILE_PATH_RE.test(last)) return false
  return !segs.some((s) => COMPONENT_SEGMENT_RE.test(s))
}

/** What the caller knows the checked app serves, so a monorepo's right app is chosen. */
interface SourceRouteHints {
  /** App-relative paths known to be pages of the checked address (start pages, routes visitors reached). */
  knownPaths?: readonly string[]
}

/** Static routes declared in the source (React Router, Next.js, Expo Router): discovery's start paths. */
export function routesFromSource(root: string, hints: SourceRouteHints = {}): string[] {
  return sourceRoutes(root, hints).routes
}

/**
 * Every route the source declares, parameters kept (`/words/[id]`,
 * `/team/:id`): the code map that Screens' coverage is reconciled against
 * (ADR 0137). A pattern has no page to open until a real visit fills it in.
 * @internal Exported for tests. Callers that also seed start paths use sourceRoutes.
 */
export function routePatternsFromSource(root: string, hints: SourceRouteHints = {}): string[] {
  return sourceRoutes(root, hints).patterns
}

/**
 * One walk, one app: the start paths (static routes) and the code map
 * (patterns) of the same app, so the two never come from different apps of a
 * monorepo.
 */
export function sourceRoutes(root: string, hints: SourceRouteHints = {}): { routes: string[]; patterns: string[] } {
  const groups = collectRoutes(root)
  const app = chooseApp(groups, hints.knownPaths ?? [])
  const patterns = app ? [...app].sort() : []
  return { patterns, routes: patterns.filter(isStatic) }
}

const CATCH_ALL_SEG_RE = /^\[\[?\.\.\.[^\]]*\]\]?$|^\*$/
const PARAM_SEG_RE = /^\[[^\].]+\]$|^:[^/]+$/

function normalizePath(p: string): string {
  return trimTrailingSlashes(p.split(/[?#]/)[0]!) || '/'
}

/** A pattern that matches every path below it (`/[[...mdxPath]]`, `/docs/*`). */
function isCatchAll(pattern: string): boolean {
  return pattern.split('/').some((s) => CATCH_ALL_SEG_RE.test(s))
}

/** Whether `pattern` (no catch-all) serves `path`: same segment count, parameters match any one segment. */
function patternMatches(pattern: string, path: string): boolean {
  const a = normalizePath(pattern).split('/')
  const b = normalizePath(path).split('/')
  if (a.length !== b.length) return false
  return a.every((s, i) => s === b[i] || (PARAM_SEG_RE.test(s) && b[i] !== ''))
}

/** The one app whose routes are returned: most known paths matched, then most routes declared (catch-alls never count). */
function chooseApp(groups: Map<string, Set<string>>, knownPaths: readonly string[]): Set<string> | null {
  const known = [...new Set(knownPaths.filter((p) => p.startsWith('/')).map(normalizePath))]
  let best: { set: Set<string>; score: number; size: number; key: string } | null = null
  for (const [key, set] of groups) {
    const concrete = [...set].filter((p) => !isCatchAll(p))
    const score = known.filter((k) => concrete.some((p) => patternMatches(p, k))).length
    const size = concrete.length
    if (!set.size) continue
    if (!best || score > best.score || (score === best.score && (size > best.size || (size === best.size && key < best.key)))) best = { set, score, size, key }
  }
  return best?.set ?? null
}

const NEXT_CONFIG_RE = /^next\.config\.(?:js|mjs|cjs|ts|mts)$/
const NEXT_APP_FILE_RE = /^_app\.(?:tsx|jsx|ts|js)$/
const APP_ROUTER_PAGE_RE = /^page\.(tsx|jsx|ts|js|mdx)$/

function listDir(dir: string, cache: Map<string, string[]>): string[] {
  let names = cache.get(dir)
  if (!names) {
    try {
      names = readdirSync(dir)
    } catch {
      names = []
    }
    cache.set(dir, names)
  }
  return names
}

/**
 * Whether a `pages/` file belongs to a real Next.js pages router: the folder
 * is `pages/` or `src/pages/` of an app with `next.config.*`, or it holds
 * `_app.*`. A Vite app's `src/pages/*Page.tsx` components are not routes.
 */
function isNextPagesFile(root: string, relFile: string, cache: Map<string, string[]>): boolean {
  const parts = relFile.split(/[\\/]/)
  const pagesAt = parts.lastIndexOf('pages')
  if (pagesAt < 0) return false
  if (listDir(join(root, ...parts.slice(0, pagesAt + 1)), cache).some((n) => NEXT_APP_FILE_RE.test(n))) return true
  const appParts = pagesAt > 0 && parts[pagesAt - 1] === 'src' ? parts.slice(0, pagesAt - 1) : parts.slice(0, pagesAt)
  return listDir(join(root, ...appParts), cache).some((n) => NEXT_CONFIG_RE.test(n))
}

/** Routes per app: the key is the app folder (nearest package.json, relative to root; '' for the root itself). */
function collectRoutes(root: string): Map<string, Set<string>> {
  const groups = new Map<string, Set<string>>()
  const add = (app: string, path: string) => {
    let set = groups.get(app)
    if (!set) groups.set(app, (set = new Set<string>()))
    set.add(path)
  }
  const expoCache = new Map<string, boolean>()
  const dirCache = new Map<string, string[]>()
  let files = 0
  const walk = (dir: string, depth: number, parentApp: string) => {
    if (depth > 8 || files > MAX_FILES) return
    let names: string[]
    try {
      names = readdirSync(dir)
    } catch {
      return
    }
    const app = names.includes('package.json') ? relative(root, dir) : parentApp
    for (const name of names) {
      if (SKIP_DIRS.has(name)) continue
      const abs = join(dir, name)
      // One handle for the stat and the read, so the size checked is the
      // size of the bytes read (CodeQL js/file-system-race).
      let fd: number
      let isDir: boolean
      let text = ''
      try {
        fd = openSync(abs, 'r')
      } catch {
        continue
      }
      try {
        const st = fstatSync(fd)
        isDir = st.isDirectory()
        if (!isDir && st.size < 400_000 && /\.(tsx|jsx|ts|js)$/.test(name) && !/\.(test|spec|stories)\./.test(name)) {
          text = readFileSync(fd, 'utf8')
        }
      } catch {
        continue
      } finally {
        closeSync(fd)
      }
      if (isDir) {
        walk(abs, depth + 1, app)
        continue
      }
      if (!SOURCE_RE.test(name) && !name.endsWith('.mdx')) continue
      if (/\.(test|spec|stories)\./.test(name)) continue
      files++
      const rel = relative(root, abs)
      const parts = rel.split(/[\\/]/)
      const appRouter = parts.includes('app') && APP_ROUTER_PAGE_RE.test(name)
      const next = appRouter || isNextPagesFile(root, rel, dirCache) ? nextRoutePattern(rel) : null
      if (next) add(app, next)
      else if (expoAppDir(root, rel, expoCache)) {
        const expo = expoRoutePath(rel)
        if (expo) add(app, expo)
      }
      if (text.includes('Route') || text.includes('createBrowserRouter') || text.includes('createRoutesFromElements')) {
        for (const p of reactRouterPatterns(text)) if (isPagePath(p)) add(app, p)
      }
    }
  }
  walk(root, 0, '')
  return groups
}

/** Paths listed in /sitemap.xml on the same origin; empty when there is none. */
export async function sitemapPaths(baseUrl: string): Promise<string[]> {
  try {
    const res = await fetch(new URL('/sitemap.xml', baseUrl), { signal: AbortSignal.timeout(10_000) })
    if (!res.ok || !(res.headers.get('content-type') ?? '').includes('xml')) return []
    const xml = await res.text()
    const origin = new URL(baseUrl).origin
    const out = new Set<string>()
    for (const m of xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)) {
      try {
        const u = new URL(m[1])
        // Production sitemaps list the live domain; map their paths onto this server.
        const path = u.pathname + u.search
        if (u.origin === origin || isStatic(u.pathname)) out.add(path)
      } catch {
        /* not a URL */
      }
    }
    return [...out]
  } catch {
    return []
  }
}


const COMPONENT_DIRS = ['_components', 'components']
const MAX_SCREEN_FILES = 12

/** A loop, not `/\/+$/`: that regex is quadratic on a long run of '/' that does not end the string. */
export function trimTrailingSlashes(s: string): string {
  let end = s.length
  while (end > 0 && s.charCodeAt(end - 1) === 47) end--
  return s.slice(0, end)
}

/** Pages by file name: plain HTML, Astro, Nuxt and SvelteKit. `/menu` is `menu.html`, `menu/index.html` or `menu/+page.svelte`, in whatever folder the site is served from. */
function isPageFileFor(rel: string, want: string): boolean {
  const name = want === '/' ? '' : want
  const ends = [`${name}/index.html`, `${name}/index.astro`, `${name}/index.vue`, `${name}/+page.svelte`]
  if (name) ends.push(`${name}.html`, `${name}.astro`, `${name}.vue`)
  return ends.some((end) => `/${rel}`.endsWith(end))
}

/** `/learn/[slug]` serves `/learn/abc`. */
function patternServes(pattern: string, want: string): boolean {
  const a = pattern.split('/')
  const b = want.split('/')
  return pattern.includes('[') && !pattern.includes('...') && a.length === b.length && a.every((seg, i) => /^\[[^\]]+\]$/.test(seg) || seg === b[i])
}

/** Folders `@/x` and `~/x` stand for, and what an import may leave out. */
const ALIAS_DIRS = ['src/', '', 'app/']
const IMPORT_ENDS = ['', '.tsx', '.jsx', '.ts', '.js', '.vue', '.svelte', '/index.tsx', '/index.jsx', '/index.ts', '/index.js']

function importedFile(root: string, from: string, spec: string): string | null {
  const dir = from.includes('/') ? from.slice(0, from.lastIndexOf('/')) : ''
  const bases = spec.startsWith('.') ? [posix.join(dir, spec)] : /^[@~]\//.test(spec) ? ALIAS_DIRS.map((d) => d + spec.slice(2)) : []
  for (const base of bases) {
    if (base.startsWith('..')) continue
    for (const end of IMPORT_ENDS) {
      try {
        if (statSync(join(root, base + end)).isFile()) return base + end
      } catch {
        // Not this one.
      }
    }
  }
  return null
}

/**
 * The file of the component a React Router (or Vue Router) source names for
 * `want`: `<Route path="/menu" element={<Menu />}>` or `{ path: '/menu',
 * component: Menu }`, followed through its import or `lazy(() => import())`.
 */
function routedComponent(root: string, rel: string, source: string, want: string): string | null {
  const at = [`"${want}"`, `'${want}'`].map((q) => source.search(new RegExp(`\\bpath\\s{0,3}[=:]\\s{0,3}(?:\\{\\s{0,3})?${q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`))).find((i) => i >= 0)
  if (at === undefined) return null
  const rest = source.slice(at, at + 400)
  // Only up to the next route, so a neighbour's component is never taken.
  const next = rest.slice(5).search(/\bpath\s{0,3}[=:]/)
  const own = next >= 0 ? rest.slice(0, next + 5) : rest
  const direct = own.match(/\bimport\(\s{0,3}["']([^"']{1,200})["']/)
  if (direct) return importedFile(root, rel, direct[1]!)
  const names = [...own.matchAll(/<([A-Z]\w{0,80})|\b(?:[Cc]omponent|element)\s{0,3}[:=]\s{0,3}\{?\s{0,3}([A-Z]\w{0,80})/g)].map((m) => m[1] ?? m[2]!)
  // The innermost wrapped component is the page: <RequireAuth><Menu /></RequireAuth>.
  for (const name of names.reverse()) {
    const line = source.split('\n').find((l) => new RegExp(`\\b${name}\\b`).test(l) && /\bfrom\s|\bimport\(/.test(l))
    const spec = line?.match(/(?:\bfrom\s{0,3}|\bimport\(\s{0,3})["']([^"']{1,200})["']/)?.[1]
    const file = spec ? importedFile(root, rel, spec) : null
    if (file) return file
  }
  return null
}

/** The page's own stylesheets and scripts, for a page in plain HTML. */
function linkedFiles(root: string, rel: string): string[] {
  let html = ''
  try {
    html = readFileSync(join(root, rel), 'utf8')
  } catch {
    return []
  }
  const dir = rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : ''
  const out: string[] = []
  for (const m of html.matchAll(/\b(?:href|src)="([^":?#]{1,200}\.(?:css|js|mjs|tsx?|jsx))"/g)) {
    const tries = m[1]!.startsWith('/') ? [m[1]!.slice(1), posix.join(dir, m[1]!.slice(1)), `public${m[1]}`] : [posix.join(dir, m[1]!)]
    const hit = tries.find((t) => !t.startsWith('..') && existsSync(join(root, t)))
    if (hit && !out.includes(hit)) out.push(hit)
  }
  return out
}

/**
 * The source files that render one URL path, so the agent starts editing
 * instead of searching: the page file (Next.js, plain HTML, Astro, Nuxt,
 * SvelteKit, or the component React Router names), the layout beside it, and
 * the components kept next to it. Empty when the router is not one we read
 * (the agent then finds the files itself). On glot.it an attempt spent its
 * whole 15 minutes searching for /practice's files (2026-10-06).
 */
export function screenFiles(root: string, urlPath: string): string[] {
  const want = trimTrailingSlashes(urlPath.split(/[?#]/)[0]!) || '/'
  let page: string | null = null
  let files = 0
  // Weaker matches, used when no Next.js page has exactly this address.
  const byName: string[] = []
  const byPattern: string[] = []
  const routers: string[] = []
  const walk = (dir: string, depth: number) => {
    if (page || depth > 8 || files > MAX_FILES) return
    let names: string[]
    try {
      names = readdirSync(dir)
    } catch {
      return
    }
    for (const name of names) {
      if (page) return
      if (SKIP_DIRS.has(name)) continue
      const abs = join(dir, name)
      let st
      try {
        st = statSync(abs)
      } catch {
        continue
      }
      if (st.isDirectory()) {
        walk(abs, depth + 1)
        continue
      }
      files++
      const rel = relative(root, abs).replace(/\\/g, '/')
      if (nextRoutePath(rel) === want) page = rel
      else if (isPageFileFor(rel, want)) byName.push(rel)
      else if (patternServes(nextRoutePattern(rel) ?? '', want)) byPattern.push(rel)
      else if (SOURCE_RE.test(name) && st.size < 200_000 && /rout|app|main/i.test(name)) routers.push(rel)
    }
  }
  walk(root, 0)
  if (!page) {
    for (const rel of routers) {
      try {
        page = routedComponent(root, rel, readFileSync(join(root, rel), 'utf8'), want)
      } catch {
        // Unreadable: the next one.
      }
      if (page) break
    }
    const depth = (p: string) => p.split('/').length
    page ??= byPattern[0] ?? byName.sort((a, b) => depth(a) - depth(b))[0] ?? null
    if (page && /\.html$/.test(page)) return [page as string, ...linkedFiles(root, page)].slice(0, MAX_SCREEN_FILES)
  }
  // Set inside walk(), which TypeScript's narrowing does not follow.
  const found = page as string | null
  if (!found) return []
  const dir = found.includes('/') ? found.slice(0, found.lastIndexOf('/')) : ''
  const out: string[] = [found]
  const list = (d: string) => {
    try {
      return readdirSync(join(root, d))
    } catch {
      return []
    }
  }
  for (const name of list(dir)) if (/^layout\.(tsx|jsx|ts|js)$/.test(name)) out.push(dir ? `${dir}/${name}` : name)
  for (const sub of COMPONENT_DIRS) {
    const d = dir ? `${dir}/${sub}` : sub
    for (const name of list(d)) if (SOURCE_RE.test(name) && !/\.(test|spec|stories)\./.test(name)) out.push(`${d}/${name}`)
  }
  return out.slice(0, MAX_SCREEN_FILES)
}
