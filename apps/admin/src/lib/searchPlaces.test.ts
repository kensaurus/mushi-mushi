/**
 * FILE: apps/admin/src/lib/searchPlaces.test.ts
 * PURPOSE: Everything with an address is in search, under the name the page shows, for the people who may open
 *          it. A page that starts to read `?tab=` or `?view=` fails here until search knows its tabs. The
 *          searches at the end are the words people typed, with the place each one means.
 */

import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { usePageCopy as pageCopy } from './copy'
import * as pageTabs from './pageTabs'
import { rankSearch, visibleTo } from './searchIndex'
import { COMMON_JOB_IDS, SEARCH_PLACES, SETTINGS_PARTS, TAB_LISTS, WORDS, type SearchPlace } from './searchPlaces'
import { SETTINGS_SECTION_IDS } from './settingsTabs'

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const sources = (dir: string) =>
  readdirSync(join(SRC, dir), { recursive: true, encoding: 'utf8' })
    .filter((f) => /\.tsx?$/.test(f) && !/\.test\./.test(f))
    .map((f) => ({ file: relative(SRC, join(SRC, dir, f)).replaceAll('\\', '/'), text: readFileSync(join(SRC, dir, f), 'utf8') }))

const paths = new Set(SEARCH_PLACES.map((p) => p.path))

/** The file that reads the tab from the address → the pages whose tabs search lists, or why it has none. */
const READS_A_TAB: Readonly<Record<string, readonly string[] | string>> = {
  'components/PageHubView.tsx': 'every hub’s views come from lib/pageHubs (tested below)',
  'components/VerifySetupPanel.tsx': 'only checks where it was opened from',
  'components/health/HealthSectionsBar.tsx': ['/health'],
  'components/inventory/CodeChecksView.tsx': ['/inventory'],
  'components/inventory/inventoryView.ts': ['/inventory'],
  'components/notifications/NotificationsStatusBanner.tsx': ['/notifications'],
  'components/projects/ProjectsStatusBanner.tsx': ['/projects'],
  'pages/AnalyticsPage.tsx': ['/portfolio?view=funnels'],
  'pages/AnomaliesPage.tsx': ['/health?view=spikes'],
  'pages/AntiGamingPage.tsx': 'one section of the page, not a tab',
  'pages/AuditPage.tsx': ['/team?view=audit'],
  'pages/BillingPage.tsx': ['/team?view=billing'],
  'pages/CiPage.tsx': ['/ci'],
  'pages/CompliancePage.tsx': ['/team?view=compliance'],
  'pages/CostPage.tsx': ['/team?view=spend'],
  'pages/CreditsPage.tsx': ['/credits'],
  'pages/DesignPage.tsx': ['/design'],
  'pages/DriftPage.tsx': ['/health?view=schema'],
  'pages/ExplorePage.tsx': ['/explore'],
  'pages/FeedbackPage.tsx': ['/feedback'],
  'pages/FixesPage.tsx': 'old links only; its views are the Fixes hub',
  'pages/HealthPage.tsx': ['/health'],
  'pages/IntelligencePage.tsx': ['/portfolio?view=insights'],
  'pages/IteratePage.tsx': ['/iterate'],
  'pages/JudgePage.tsx': ['/judge'],
  'pages/LessonsPage.tsx': ['/lessons'],
  'pages/McpPage.tsx': ['/mcp'],
  'pages/NotificationsPage.tsx': ['/notifications'],
  'pages/OnboardingPage.tsx': 'steps of one page; the jobs "Set up or fix with one prompt" and "Change the bug button" open them',
  'pages/OrganizationSettingsPage.tsx': 'one page; the job "Invite someone" opens its invites',
  'pages/PipelinePage.tsx': ['/fixes?view=pipeline'],
  'pages/PortfolioPage.tsx': ['/portfolio'],
  'pages/ProjectsPage.tsx': ['/projects'],
  'pages/PromptLabPage.tsx': 'old links to one page',
  'pages/ProvidersPage.tsx': ['/providers'],
  'pages/QueryPage.tsx': ['/query'],
  'pages/RecipePage.tsx': ['/recipe'],
  'pages/ReleasesPage.tsx': ['/releases'],
  'pages/RepoPage.tsx': ['/fixes?view=prs'],
  'pages/ReportsPage.tsx': 'an old link that moves to another page',
  'pages/RewardsPage.tsx': ['/rewards'],
  'pages/ScreensPage.tsx': ['/screens'],
  'pages/SecurityPage.tsx': ['/security'],
  'pages/SettingsPage.tsx': 'every Settings tab is listed (tested below)',
  'pages/SkillPipelinesPage.tsx': 'its three tabs are pages in navRegistry',
  'pages/UxRunsPage.tsx': ['/ux-runs'],
}

describe('every address is in search', () => {
  const listed = new Set(TAB_LISTS.map((l) => l.page))

  it('knows every file that reads a tab or a view from the address', () => {
    const readers = [...sources('pages'), ...sources('components')].filter((s) => /\.get\(\s*['"](?:tab|view)['"]\s*\)/.test(s.text)).map((s) => s.file)
    expect(readers.filter((f) => !(f in READS_A_TAB)), 'Add its tabs to TAB_LISTS in lib/searchPlaces.ts, then name the file in this test.').toEqual([])
    for (const file of readers) {
      const pages = READS_A_TAB[file]!
      if (typeof pages !== 'string') for (const page of pages) expect(listed.has(page), `${file}: ${page}`).toBe(true)
    }
    expect(Object.keys(READS_A_TAB).filter((f) => !readers.includes(f)), 'These no longer read a tab.').toEqual([])
  })

  it('lists every tab row of lib/pageTabs', () => {
    const used = TAB_LISTS.map((l) => l.tabs as unknown)
    for (const [name, list] of Object.entries(pageTabs)) expect(used.includes(list), name).toBe(true)
  })

  it('has a result for every tab but the one the page opens on', () => {
    for (const { page, param, tabs, first } of TAB_LISTS) {
      for (const t of tabs) {
        if (t.id === first || t.id === 'overview') continue
        expect(paths.has(`${page}${page.includes('?') ? '&' : '?'}${param}=${t.id}`), `${page} ${t.id}`).toBe(true)
      }
    }
    for (const p of ['/fixes?view=attempts', '/health?view=safety', '/releases?tab=store']) expect(paths.has(p), p).toBe(true)
  })

  it('calls a tab what the page calls it', () => {
    for (const { page, tabs } of TAB_LISTS) {
      const shown = pageCopy(page.split('?')[0]!)?.tabLabels
      if (!shown || page.includes('?')) continue
      for (const t of tabs) if (t.id !== 'overview' && shown[t.id]) expect(t.label, `${page} ${t.id}`).toBe(shown[t.id])
    }
  })

  it('gives each result its own id and never the same tab twice', () => {
    const ids = SEARCH_PLACES.map((p) => p.id)
    expect(ids.filter((id, i) => ids.indexOf(id) !== i)).toEqual([])
    const places = SEARCH_PLACES.filter((p) => p.kind !== 'action').map((p) => p.path)
    expect(places.filter((p, i) => places.indexOf(p) !== i)).toEqual([])
  })

  it('has words only for places that exist', () => {
    expect(Object.keys(WORDS).filter((p) => !paths.has(p))).toEqual([])
    expect(COMMON_JOB_IDS.length).toBeGreaterThan(4)
  })
})

describe('Settings', () => {
  const files = [...sources('components/settings'), ...sources('components/security'), ...sources('components/ops'), ...sources('pages').filter((s) => s.file === 'pages/SettingsPage.tsx')]
  const all = files.map((f) => f.text).join('\n')
  const known = new Set(SETTINGS_PARTS.map((s) => s.id))

  /** Parts with an address that are not a result of their own. */
  const LEFT_OUT: Readonly<Record<string, string>> = {
    'starting-point': 'the job "Change starting point", where the starting point applies',
    'settings-advanced': 'a fold, its parts are listed',
    'self-host-setup': 'only on a self-hosted server',
    'crawl-pages': 'a field of Daily limits', 'crawl-runs': 'a field of Daily limits', 'tdd-gens': 'a field of Daily limits',
    'stage1-confidence': 'a field of Bug sorting', 'fix-branch': 'a field of Bug sorting', 'widget-brand-footer': 'the switch of its row',
  }

  it('lists every part of Settings with an address', () => {
    const written = [...all.matchAll(/<Settings(?:List|Row)\b[^>]*?\sid="([a-z0-9-]+)"/g)].map((m) => m[1]!)
    const ids = new Set([...written, ...Object.values(SETTINGS_SECTION_IDS)])
    expect([...ids].filter((id) => !known.has(id) && !(id in LEFT_OUT))).toEqual([])
  })

  it('names each part as the page does, and each address exists', () => {
    const constants = new Set<string>(Object.values(SETTINGS_SECTION_IDS))
    for (const s of SETTINGS_PARTS) {
      expect(all.includes(`id="${s.id}"`) || constants.has(s.id), s.id).toBe(true)
      expect(all.includes(`"${s.label}"`) || all.includes(`'${s.label}'`), s.label).toBe(true)
    }
  })

  it('opens the fold a part is in', () => {
    const folded = /GENERAL_ADVANCED_ANCHORS[^[]*\[\]\s*=\s*\[([^\]]*)\]/.exec(all)![1]!
    for (const id of ['slack-webhook', 'error-tracking', 'supabase', 'bug-sorting', 'dedup', 'daily-limits', 'widget', 'close-account']) expect(folded, id).toContain(`'${id}'`)
  })

  it('always names the tab: a bare /settings opens the one shown last', () => {
    for (const p of SEARCH_PLACES) if (p.path?.startsWith('/settings') && p.kind !== 'page') expect(p.path).toMatch(/^\/settings\?tab=[a-z]+/)
  })
})

describe('who may open it', () => {
  const builder = visibleTo({ isSuperAdmin: false, isOperator: false, canEditProject: true }, SEARCH_PLACES)
  it('hides the tabs of a page the viewer may not open', () => {
    const hidden = SEARCH_PLACES.filter((p) => p.kind === 'page' && (p.operatorOnly || p.superAdmin)).map((p) => p.path)
    expect(hidden.length).toBeGreaterThan(5)
    // A menu page of its own under an operator hub (/health?view=code) is open to everyone.
    const open = new Set(builder.filter((p) => p.kind === 'page').map((p) => p.path))
    expect(builder.filter((p) => p.page && !open.has(p.page)).map((p) => p.id)).toEqual([])
    expect(builder.some((p) => p.path === '/ci?view=cost' || p.path === '/health?view=safety')).toBe(false)
  })
  it('hides from a reader what the page hides from a reader', () => {
    const reader = visibleTo({ isSuperAdmin: true, isOperator: true, canEditProject: false }, SEARCH_PLACES).map((p) => p.path)
    for (const p of ['/releases?tab=draft', '/lessons?tab=query', '/health?view=schema&tab=scanner']) expect(reader.includes(p), p).toBe(false)
    expect(reader).toContain('/releases?tab=store')
  })
})

/** The words people typed (2026-12-30), and where each one should lead first. */
const SEARCHES: ReadonlyArray<readonly [string, ...string[]]> = [
  ['app stores', '/releases?tab=store'], ['app store', '/releases?tab=store'], ['google play', '/releases?tab=store'], ['review status', '/releases?tab=store'],
  ['apstore', '/releases?tab=store'], ['one prompt', '/onboarding'], ['release notes', '/releases'], ['speed', '/health?view=code'],
  ['delete account', '/settings?tab=general#close-account'], ['version', '/releases'], ['api key', '/settings?tab=byok'], ['slack', '/settings?tab=general#slack'],
  ['dark mode', '/settings?tab=display', 'action:theme'], ['cancel plan', '/team?view=billing'], ['invite', '/team?view=members'], ['change the bug button', '/onboarding?tab=sdk'],
  ['log out', 'action:sign-out'], ['setings', '/settings'], ['thme', '/settings?tab=display', 'action:theme'], ['who changed this', '/team?view=audit'], ['turn off notifications', '/settings?tab=display#notices'],
]

describe.each([['a builder', false], ['an operator', true]])('the searches of 2026-12-30, for %s', (_, operator) => {
  const places = visibleTo<SearchPlace>({ isSuperAdmin: operator, isOperator: operator, canEditProject: true }, SEARCH_PLACES)
  it.each(SEARCHES.map((s) => [s[0], s.slice(1)] as const))('"%s"', (query, wanted) => {
    const best = rankSearch(query, places)[0]?.item
    expect(wanted.some((w) => best?.id === w || best?.path?.startsWith(w)), `${best?.label} (${best?.path})`).toBe(true)
  })
})

describe('searches written by somebody who never saw this list', () => {
  it.each([
    ['relases', '/releases'],
    ['code editor', '/mcp'],
    ['look', '/settings?tab=display'],
    ['account', '/settings?tab=general#settings-account-wide'],
    ['health check', '/checks'],
    ['fix bug', '/reports'],
    ['how people use', '/portfolio?view=funnels'],
    ['gihub', '/integrations/config'],
    ['bill', '/team?view=billing'],
    ['ai costs', '/team?view=spend'],
    ['ai kye', '/settings?tab=byok'],
    ['merge', '/fixes'],
    ['stats', '/portfolio?view=funnels'],
    ['spend limit', '/settings?tab=general#spend-limits'],
    ['one click configuration', '/onboarding?tab=prompt'],
    ['i am stuck', '/onboarding?tab=prompt'],
    ['fix my setup', '/onboarding?tab=prompt'],
    ['app store versions', '/portfolio?tab=releases'],
  ])('"%s" opens %s', (words, path) => {
    const places = visibleTo({ isSuperAdmin: false, isOperator: false, canEditProject: true, isSelfHosted: false }, SEARCH_PLACES)
    expect(rankSearch(words, places)[0]?.item.path).toBe(path)
  })
})

describe('typing the name of a place', () => {
  const all = visibleTo({ isSuperAdmin: true, isOperator: true, canEditProject: true, isSelfHosted: false }, SEARCH_PLACES)
  it.each(all.filter((p) => p.kind !== 'tab').map((p) => [p.label, p.path]))('"%s" opens it', (label) => {
    expect(rankSearch(label, all)[0]?.item.label).toBe(label)
  })

  it('lists every tab in the first eight for its name and its page', () => {
    const lost = all.filter((p) => p.kind === 'tab' && !rankSearch(`${p.trail[0]} ${p.label}`, all).slice(0, 8).some((h) => h.item.path === p.path) && !rankSearch(p.label, all).slice(0, 8).some((h) => h.item.path === p.path))
    expect(lost.map((p) => p.trail.join(' › '))).toEqual([])
  })
})
