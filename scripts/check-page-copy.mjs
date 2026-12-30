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

/**
 * "Settings → X" in the console, a server message, a command-line message or the docs must name something the
 * console's Settings has: a tab (SETTINGS_TAB_LABELS) or a sidebar group under Settings. Readers were
 * sent to "Settings → Fixes" and "Settings → API keys" long after both were gone (2026-12-24).
 * A page that has another name now (RENAMED_PAGES) may not be named by its old one either.
 * Read by check-page-copy.test.mjs. Returns `{ names, wrong, stale }`.
 */
export function checkSettingsPaths(files, tabsSrc, navSrc, known = KNOWN_SETTINGS_PATHS) {
  const tabs = /SETTINGS_TAB_LABELS[^=]*= \{([\s\S]*?)\n\}/.exec(tabsSrc)?.[1] ?? ''
  const names = [
    ...[...tabs.matchAll(/^\s*\w+: '([^']+)'/gm)].map((m) => m[1]),
    ...[...navSrc.matchAll(/parent: 'settings', title: '([^']+)'/g)].map((m) => m[1]),
  ]
  const right = [...names, ...OTHER_SETTINGS]
  // A name the sidebar uses again is right again.
  const renamed = RENAMED_PAGES.filter((page) => !navSrc.includes(`label: '${page.was}'`))
  const used = new Set()
  const wrong = []
  for (const { path, text } of files) {
    // One line of text: joined strings, comment margins and wrapped Markdown read as one sentence.
    const flat = text
      .replace(/\\u2192/g, '→')
      .replace(/&(?:rarr|gt);/g, '→')
      .replace(/&amp;/g, '&')
      .replace(/['"`] ?\+\s*\n\s*['"`]/g, '')
      .replace(/\s*\n\s*(?:(?:\*|\/\/|#|--) )?/g, ' ')
    for (const m of flat.matchAll(SETTINGS_PATH)) {
      const rest = m[1] ?? m[2]
      if (right.some((name) => rest.startsWith(name) && !/^\w/.test(rest.slice(name.length)))) continue
      if (OTHER_PRODUCT.test(flat.slice(0, m.index + m[0].indexOf('Settings')).slice(-40))) continue
      const exception = known.find((k) => k.path === path && rest.startsWith(k.name))
      if (exception) used.add(exception)
      else wrong.push(`${path}: Settings → ${rest.trim()}`)
    }
    for (const page of renamed) {
      for (const m of flat.matchAll(page.old)) {
        if (OTHER_PRODUCT.test(flat.slice(0, m.index + m[0].indexOf(page.was)).slice(-40))) continue
        const exception = known.find((k) => k.path === path && m[0].includes(k.name))
        if (exception) used.add(exception)
        else wrong.push(`${path}: "${m[0].trim()}" is ${page.now} now`)
      }
    }
  }
  return { names, wrong, stale: known.filter((k) => !used.has(k)).map((k) => `${k.path}: ${k.name}`) }
}

/** "Settings → X", with any arrow and any quotes or asterisks; "(Settings, X" and "in Settings, X" too. */
const SETTINGS_PATH =
  /\bSettings["'`*]{0,3} ?(?:→|›|»|>|->|=>) ?["'`*]{0,3}([A-Z][\w&/ -]{0,40})|(?:[(>→] ?|\b(?:in|under|from|open|Check) )["'`*]{0,3}Settings["'`*]{0,3}, ["'`*]{0,3}([A-Z][\w&/ -]{0,40})/g

/** Pages people were sent to by a name the sidebar no longer has: "Projects → X", "from Projects", "MCP → X", "MCP page". */
const RENAMED_PAGES = [
  {
    was: 'Projects',
    now: 'Manage apps',
    old: /\bProjects["'`*]{0,3} ?(?:→|›|»|>|->|=>)["'`* ]{0,4}[A-Za-z][\w&/ -]{0,40}|\b(?:[Ii]n|[Uu]nder|[Ff]rom|[Oo]n|[Oo]pen|or|console) (?:the )?["'`*]{0,3}Projects\b(?! (?!page\b)[a-z])["'`*]{0,3}|\bProjects page\b/g,
  },
  {
    was: 'MCP',
    now: 'Editor agents',
    old: /\bMCP["'`*]{0,3} ?(?:→|›|»|>|->|=>)["'`* ]{0,4}(?:[A-Z]|account)[\w&/ -]{0,40}|\bMCP page\b/g,
  },
  { was: 'Connect & Update', now: 'Connect', old: /\bConnect (?:&|and) Update\b/g },
  // The page itself says "formerly Bug clusters", for people who look for the old name.
  { was: 'Bug clusters', now: 'Same bug, many reports', old: /(?<!\bformerly )\bBug clusters\b/g },
]

/** Pages only another product's Settings has: GitHub's and Sentry's. */
const OTHER_SETTINGS = ['Actions', 'Webhooks', 'WebHooks', 'Secrets and variables', 'Developer Settings', 'Environment Variables', 'Edge Functions']

/** The words right before "Settings" say whose it is: "Supabase → Project Settings", "GitHub → Settings". */
const OTHER_PRODUCT =
  /(?:\bProject|\bTeam|\bWindows|Claude's|\b(?:GitHub|Sentry|Linear|Jira|Stripe|Vercel|Supabase|Langfuse|Database|Rewards|Your project|npmjs\.com|the package|bsky\.app)\*{0,2} ?(?:→|›|>|:|,|\())[ *`]*$/

/** Named one by one: another product's Settings, or a text only a person may change. A line that no longer applies must go. */
export const KNOWN_SETTINGS_PATHS = [
  // A legal text, changed by its owner only. A Mushi Mushi key is rotated on Manage apps.
  { path: 'apps/docs/content/legal/terms.mdx', name: 'API keys' },
  // Replit's own Settings.
  { path: 'apps/docs/content/quickstart/replit.mdx', name: 'Integrations' },
  // The Settings of Supabase, Discord, Linear and Langfuse, in the console's own steps for them.
  { path: 'apps/admin/src/components/integrations/DeploymentReadinessCard.tsx', name: 'Branches' },
  { path: 'apps/admin/src/components/integrations/DiscordIntegrationCard.tsx', name: 'Integrations' },
  { path: 'apps/admin/src/components/integrations/LinearIntegrationCard.tsx', name: 'API' },
  { path: 'apps/admin/src/components/integrations/types.ts', name: 'API Keys' },
  // Sentry's own Settings.
  { path: 'packages/server/supabase/functions/_shared/radar.ts', name: 'Integrations' },
  // A list of screen names, not a path.
  { path: 'packages/server/supabase/functions/_shared/release-kit-db.ts', name: 'Pricing' },
  // The example app of a click path, not the console.
  { path: 'apps/docs/content/admin/screens.mdx', name: 'Billing tab' },
  { path: 'apps/docs/content/sdks/ux-reference.mdx', name: 'Billing tab' },
]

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
