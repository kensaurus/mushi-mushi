/**
 * Live-refresh subscriptions listen to one app's rows (housekeeping P1.10, 2026-12-06).
 *
 * Production runs on a small database. A subscription with no project filter
 * reloads the page on every write to that table in every app the user can
 * see, and agent tabs used to multiply that. This test lists every
 * useRealtimeReload / useStagedRealtime call that passes no projectId and no
 * `project_id=eq.` filter. The list below may only shrink: a new unscoped
 * call fails here, and a call that gains a scope must leave the list.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { describe, expect, it } from 'vitest'

const SRC = join(__dirname, '..')

/** Unscoped on 2026-12-06, each with the reason it is still unscoped. */
const UNSCOPED_ALLOWED: Readonly<Record<string, string>> = {
  'components/ActivityDrawer.tsx': 'console-design batch 3 scopes it',
  'pages/FixesPage.tsx': 'console-design batch 3 scopes /fixes',
  'components/rewards/tabs/panels.tsx': 'ContributorsTab lists contributors across apps',
  'lib/useNavCounts.ts': 'nav counts span every app in the team',
  'pages/AuditPage.tsx': 'team audit log (console-design branch)',
  'pages/BillingPage.tsx': 'team billing (console-design branch)',
  'pages/CompliancePage.tsx': 'team compliance (console-design branch)',
  'pages/CostPage.tsx': 'llm_invocations: to refresh on focus (console-design branch)',
  'pages/FeedbackPage.tsx': "the user's own support tickets",
  'pages/GraphPage.tsx': 'console-design branch',
  'pages/IntelligencePage.tsx': 'console-design branch',
  'pages/IteratePage.tsx': 'console-design branch; page hidden while its Lab is off',
  'pages/MarketplacePage.tsx': 'retired page, code goes in P2.6',
  'pages/McpPage.tsx': 'console-design branch',
  'pages/NotificationsPage.tsx': 'console-design branch',
  'pages/OnboardingPage.tsx': 'console-design branch',
  'pages/OrganizationSettingsPage.tsx': 'team members, not app rows',
  'pages/ProjectsPage.tsx': 'every app in the team',
  'pages/QueryPage.tsx': "the user's own query history",
  'pages/ReleasesPage.tsx': 'console-design branch',
  'pages/RepoPage.tsx': 'console-design branch',
  'pages/ResearchPage.tsx': 'console-design branch',
  'pages/SettingsPage.tsx': 'console-design branch',
  'pages/StoragePage.tsx': 'console-design branch',
  'pages/VoicePage.tsx': 'console-design branch; page hidden while its Lab is off',
}

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) walk(p, out)
    else if (/\.tsx?$/.test(name) && !/\.test\./.test(name)) out.push(p)
  }
  return out
}

function calls(text: string, fn: string): string[] {
  const out: string[] = []
  let i = 0
  while ((i = text.indexOf(`${fn}(`, i)) >= 0) {
    if (/[\w.]/.test(text[i - 1] ?? '') || text.slice(i - 9, i) === 'function ') {
      i += fn.length
      continue
    }
    let depth = 0
    let j = i + fn.length
    for (; j < text.length; j++) {
      if (text[j] === '(') depth++
      else if (text[j] === ')' && --depth === 0) break
    }
    out.push(text.slice(i, j + 1))
    i = j
  }
  return out
}

function unscopedFiles(): string[] {
  const files = new Set<string>()
  for (const file of walk(SRC)) {
    const rel = relative(SRC, file).split(sep).join('/')
    if (rel === 'lib/realtime.ts' || rel === 'lib/useStagedRealtime.ts') continue
    const text = readFileSync(file, 'utf8')
    for (const call of [...calls(text, 'useRealtimeReload'), ...calls(text, 'useStagedRealtime')]) {
      if (!/projectId|project_id=eq\./.test(call)) files.add(rel)
    }
  }
  return [...files].sort()
}

describe('live-refresh subscriptions are scoped to one app', () => {
  it('adds no new unscoped subscription', () => {
    const extra = unscopedFiles().filter((f) => !(f in UNSCOPED_ALLOWED))
    expect(extra).toEqual([])
  })

  it('drops a file from the allowance once it is scoped (the list only shrinks)', () => {
    const now = new Set(unscopedFiles())
    const stale = Object.keys(UNSCOPED_ALLOWED).filter((f) => !now.has(f))
    expect(stale).toEqual([])
  })

  it('scopes the Bugs list, its quick filters, discovery and the rewards overview', () => {
    const now = new Set(unscopedFiles())
    for (const f of ['pages/ReportsPage.tsx', 'components/reports/ReportsQuickFilters.tsx', 'components/inventory/DiscoveryTab.tsx']) {
      expect(now.has(f), f).toBe(false)
    }
  })
})
