#!/usr/bin/env node
/**
 * Dev check: every sidebar route in lib/navRegistry.ts has a page-copy entry in lib/copy.ts
 * (PAGE_COPY), and an entry's `title` is the sidebar label (one page, one name).
 * Run: pnpm check:page-copy (part of check:design)
 *
 * It read Layout.tsx for `path:` and so found 0 routes after the sidebar moved to the registry:
 * a check that checked nothing (lead, 2026-12-06). check-page-copy.test.mjs keeps it honest.
 */

import { readFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * Sidebar pages that state their header copy inline (PageHeaderBar fallbacks) and had no entry
 * when this check was revived (2026-12-06). A ratchet: it may only shrink. A new sidebar route
 * adds a PAGE_COPY entry; a page listed here that gains one must leave the list.
 */
export const KNOWN_WITHOUT_COPY = new Set([
  '/voice', '/ux-runs', '/screens', '/security', '/journeys', '/first-user-test', '/personas', '/checks',
  '/recipe', '/ci', '/providers', '/design', '/portfolio', '/ops', '/credits', '/team',
])

/** Text from the `{` at `open` to its matching `}` (inclusive). */
function blockAt(src, open) {
  let depth = 0
  for (let i = open; i < src.length; i += 1) {
    if (src[i] === '{') depth += 1
    else if (src[i] === '}' && --depth === 0) return src.slice(open, i + 1)
  }
  return src.slice(open)
}

/**
 * Sidebar entries of NAV_REGISTRY: `{ path, label }`, inSidebar: false left out. A row that opens a
 * view of another page (`/reports?view=signals`, Signals) is left out too: its copy is that page's.
 */
export function sidebarRoutes(navSrc) {
  const out = []
  for (const m of navSrc.matchAll(/\n {2}\{\n/g)) {
    const block = blockAt(navSrc, m.index + 3)
    const path = block.match(/\n {4}path: '([^']+)'/)?.[1]
    const label = block.match(/\n {4}label: '([^']+)'/)?.[1]
    if (!path || !label || /\n {4}inSidebar: false/.test(block) || path.includes('?')) continue
    out.push({ path: path.split('?')[0], label })
  }
  return out
}

/** PAGE_COPY entries: route → its page `title` (fields at 4 spaces; help.title is deeper). */
export function pageCopyTitles(copySrc) {
  const start = copySrc.indexOf('const PAGE_COPY')
  if (start < 0) return null
  const body = blockAt(copySrc, copySrc.indexOf('{', start))
  const out = new Map()
  for (const m of body.matchAll(/\n {2}'([^']+)': \{/g)) {
    const entry = blockAt(body, m.index + m[0].length - 1)
    out.set(m[1], entry.match(/\n {4}title: '([^']*)'/)?.[1] ?? null)
  }
  return out
}

/**
 * Pure: the routes read, the ones with no copy entry (outside the ratchet), ratchet entries that
 * now have one, and the titles that are not the sidebar label.
 */
export function checkPageCopy(navSrc, copySrc, known = KNOWN_WITHOUT_COPY) {
  const routes = sidebarRoutes(navSrc)
  const titles = pageCopyTitles(copySrc)
  if (!titles) return { routes, missing: [], stale: [], mismatched: [], error: 'no PAGE_COPY in copy.ts' }
  const missing = []
  const stale = [...known].filter((p) => titles.has(p) || !routes.some((r) => r.path === p))
  const mismatched = []
  for (const r of routes) {
    if (!titles.has(r.path)) {
      if (!known.has(r.path)) missing.push(r.path)
    } else if (titles.get(r.path) !== null && titles.get(r.path) !== r.label) mismatched.push(`${r.path}: title "${titles.get(r.path)}", sidebar "${r.label}"`)
  }
  return { routes, missing, stale, mismatched, error: null }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
  const nav = readFileSync(resolve(ROOT, 'apps/admin/src/lib/navRegistry.ts'), 'utf8')
  const copy = readFileSync(resolve(ROOT, 'apps/admin/src/lib/copy.ts'), 'utf8')
  const { routes, missing, stale, mismatched, error } = checkPageCopy(nav, copy)
  const problems = [
    ...(error ? [error] : []),
    ...(routes.length === 0 ? ['read 0 sidebar routes from navRegistry.ts'] : []),
    ...missing.map((p) => `no copy entry: ${p}`),
    ...stale.map((p) => `KNOWN_WITHOUT_COPY lists ${p}, which has an entry or is no sidebar route: remove it`),
    ...mismatched,
  ]
  if (problems.length) {
    console.error('check-page-copy: FAILED')
    for (const p of problems) console.error(`  - ${p}`)
    process.exit(1)
  }
  console.log(`OK — ${routes.length} sidebar routes; ${routes.length - KNOWN_WITHOUT_COPY.size} have copy entries and their titles match the sidebar.`)
}
