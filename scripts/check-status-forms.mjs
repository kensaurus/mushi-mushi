#!/usr/bin/env node
/**
 * Console IA guard C4 (r13, "one job per view", rule 5): a status page sets nothing up. Every
 * NAV_REGISTRY entry names its `kind` ('status' | 'list' | 'detail' | 'settings' | 'workspace'),
 * and the code a 'status' page renders holds no form control but search and filters. Setup goes
 * to Settings or to a "Set up …" drawer (owner, 2026-12-07: Security showed the probe endpoint
 * form between the findings and the scan history).
 *
 * The page's code: its module in App.tsx and every file it imports under apps/admin/src, except
 * the primitives (components/ui) and lib/ and hooks/, which define controls but render none.
 *
 * Run: pnpm check:status-forms. check-status-forms.test.mjs keeps it honest.
 */

import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { CONTROL_TAGS, elements, isSearchOrFilter, lineAt, posix, read } from './ia-guards-lib.mjs'

export const KINDS = ['status', 'list', 'detail', 'settings', 'workspace']
const SRC = 'apps/admin/src'
const SKIP = /^apps\/admin\/src\/(components\/ui|lib|hooks)\//
/**
 * Overlays: a form in a drawer, dialog or popover is where rule 5 sends setup, so it is allowed.
 * Whole files that are overlays or shell menus, and overlay elements inside a page's own files.
 */
const OVERLAY_FILES = /\/(ConfirmDialog|Modal|Drawer|ProjectSwitcher|OrgSwitcher|CommandPalette|[A-Za-z]*(Drawer|Dialog|Modal|Popover|Sheet))\.tsx$/
const OVERLAY_TAGS = ['Drawer', 'Modal', 'ConfirmDialog', 'AnchoredPopoverPanel', 'Popover', 'Dialog', 'Sheet']

/**
 * Status pages that held a form when this guard landed (2026-12-07): the burndown, each with
 * the release that moves its setup to Settings or a drawer. A page's count may only go down.
 */
export const KNOWN = new Map([
  // r14: page by page, with the audit table.
  ['/releases', { count: 6, wave: 'r14', reason: 'auto-release and store-review setup move to Settings; a release\'s own forms are in its drawer' }],
  ['/inventory', { count: 17, wave: 'r14', reason: 'crawler settings move to Settings' }],
  ['/credits', { count: 14, wave: 'r14', reason: 'Cursor and Firecrawl levers move to Settings › AI keys; skill-run launcher becomes a drawer' }],
  ['/design', { count: 14, wave: 'r14', reason: 'drift rules config and threshold move to Settings' }],
  ['/recipe', { count: 10, wave: 'r14', reason: 'blueprint change forms become a drawer' }],
  ['/ci', { count: 9, wave: 'r14', reason: 'cost-fix rollout and runner placement move to a drawer' }],
  ['/first-user-test', { count: 3, wave: 'r14', reason: 'run setup moves to a "New test" drawer' }],
  ['/content', { count: 2, wave: 'r14', reason: 'content-check settings move to Settings' }],
  ['/fullstack-audit', { count: 1, wave: 'r14', reason: '"Reports a day" limit moves to Settings' }],
  ['/journeys', { count: 1, wave: 'r14', reason: '"Your live site" address moves to Settings › App' }],
  // Review r7 S1 (2026-12-11): pages inside a route gate (FirstRunGate, OperatorRoute) were not read
  // until routeModules looked past the gate. What that found:
  ['/dashboard', { count: 2, wave: 'r14', reason: 'the starting-point picker on Home (ADR 0128) moves to a "Choose a starting point" drawer' }],
  ['/providers', { count: 1, wave: 'r14', reason: 'the per-provider on/off toggle moves to the Thresholds drawer' }],
])
export const DUE = 'r13'

/** Text from the `{` at `open` to its matching `}`. */
function blockAt(src, open) {
  let depth = 0
  for (let i = open; i < src.length; i += 1) {
    if (src[i] === '{') depth += 1
    else if (src[i] === '}' && --depth === 0) return src.slice(open, i + 1)
  }
  return src.slice(open)
}

/** NAV_REGISTRY entries: { path, kind } (query stripped). */
export function navEntries(navSrc) {
  const out = []
  for (const m of navSrc.matchAll(/\n {2}\{\n/g)) {
    const block = blockAt(navSrc, m.index + 3)
    const path = block.match(/\n {4}path: '([^']+)'/)?.[1]
    if (!path || !/\n {4}id: 'nav:/.test(block)) continue
    out.push({ path: path.split('?')[0], kind: block.match(/\n {4}kind: '([^']+)'/)?.[1] ?? null })
  }
  return out
}

/**
 * Route → page module file, from App.tsx: `<Route path="/x" element={<XPage />}` and its lazy import.
 * A page inside a gate (`<FirstRunGate><DashboardPage /></FirstRunGate>`, `<OperatorRoute>…`) maps
 * to the first element that is a page import: Home and Judge were skipped before (review r7 S1).
 */
export function routeModules(appSrc) {
  const imports = new Map([...appSrc.matchAll(/const (\w+) = lazy\(\(\) => import\('\.\/([^']+)'\)/g)].map((m) => [m[1], m[2]]))
  for (const m of appSrc.matchAll(/import \{([^}]+)\} from '\.\/(pages\/[^']+)'/g)) for (const n of m[1].split(',')) imports.set(n.trim(), m[2])
  const out = new Map()
  for (const m of appSrc.matchAll(/<Route path="([^"]+)" element=\{/g)) {
    const element = blockAt(appSrc, m.index + m[0].length - 1)
    const tag = [...element.matchAll(/<(\w+)/g)].map((t) => t[1]).find((t) => imports.has(t))
    const mod = tag ? imports.get(tag) : null
    if (mod && !out.has(m[1])) out.set(m[1], `${SRC}/${mod}${/\.tsx?$/.test(mod) ? '' : '.tsx'}`)
  }
  return out
}

function resolveImport(root, fromFile, spec) {
  if (!spec.startsWith('.')) return null
  const base = posix(join(dirname(fromFile), spec))
  for (const c of [base, `${base}.tsx`, `${base}.ts`, `${base}/index.tsx`, `${base}/index.ts`]) {
    if (/\.(tsx|ts)$/.test(c) && existsSync(join(root, c))) return c
  }
  return null
}

/** Every .tsx file a module renders from, following relative imports (primitives, lib, hooks left out). */
export function moduleGraph(root, entry) {
  const seen = new Set()
  const stack = [entry]
  while (stack.length) {
    const f = stack.pop()
    if (!f || seen.has(f) || SKIP.test(f) || /\.test\.tsx?$/.test(f)) continue
    seen.add(f)
    // An overlay and everything it renders is overlay content (rule 5 sends setup there).
    if (OVERLAY_FILES.test(f)) continue
    const src = read(root, f)
    for (const m of src.matchAll(/(?:^|\n)\s*import\s+(?!type\b)[^'"]*?from\s+'([^']+)'/g)) stack.push(resolveImport(root, f, m[1]))
  }
  return [...seen].filter((f) => f.endsWith('.tsx')).sort()
}

/** Form controls (not search or filter) rendered in one file: { line, tag }. */
export function controlsIn(src, file = '') {
  if (OVERLAY_FILES.test(file)) return []
  const overlays = OVERLAY_TAGS.flatMap((t) => elements(src, t)).map((e) => [e.start, e.end])
  const inOverlay = (i) => overlays.some(([a, b]) => i > a && i < b)
  const out = []
  for (const tag of CONTROL_TAGS) {
    for (const e of elements(src, tag)) if (!isSearchOrFilter(e.attrs, tag) && !inOverlay(e.start)) out.push({ line: lineAt(src, e.start), tag })
  }
  return out.sort((a, b) => a.line - b.line)
}

export function checkStatusForms(root, { kinds = null, known = KNOWN, due = DUE } = {}) {
  const nav = navEntries(read(root, `${SRC}/lib/navRegistry.ts`))
  const modules = routeModules(read(root, `${SRC}/App.tsx`))
  const kindOf = (p) => kinds?.get(p) ?? nav.find((e) => e.path === p)?.kind ?? null
  const missingKind = [...new Set(nav.filter((e) => !KINDS.includes(kindOf(e.path))).map((e) => e.path))]
  const found = new Map()
  for (const e of nav.filter((x, i) => nav.findIndex((y) => y.path === x.path) === i)) {
    if (kindOf(e.path) !== 'status' || !modules.has(e.path)) continue
    const hits = moduleGraph(root, modules.get(e.path)).flatMap((f) => controlsIn(read(root, f), f).map((c) => `${f.replace(`${SRC}/`, '')}:${c.line} <${c.tag}>`))
    if (hits.length) found.set(e.path, hits)
  }
  const violations = []
  for (const [p, hits] of found) {
    const k = known.get(p)
    if (hits.length > (k?.count ?? 0) || k?.wave === due) violations.push(...hits.map((h) => `${p}: ${h}${k?.wave === due ? `, due in ${due}` : ''}`))
  }
  const stale = [...known].filter(([p, k]) => (found.get(p)?.length ?? 0) < k.count).map(([p]) => p)
  return { pages: nav.length, missingKind, found, violations, stale }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
  const r = checkStatusForms(root)
  if (r.missingKind.length) console.error(`✗ ${r.missingKind.length} pages (${r.pages} NAV_REGISTRY entries) have no kind (${KINDS.join(' | ')}): ${r.missingKind.join(' ')}`)
  for (const v of r.violations) console.error(`✗ ${v}`)
  for (const p of r.stale) console.error(`✗ ${p}: fewer form controls than KNOWN allows. Lower or remove its line in KNOWN.`)
  if (r.missingKind.length || r.violations.length || r.stale.length) {
    console.error('\nA status page renders no form control but search and filters (IA rule 5). Move setup to Settings or a "Set up …" drawer.')
    process.exit(1)
  }
  console.log(`✅ check-status-forms: ${r.pages} pages have a kind; no status page renders a form beyond its burndown line (${KNOWN.size} pages, each with its release).`)
}
