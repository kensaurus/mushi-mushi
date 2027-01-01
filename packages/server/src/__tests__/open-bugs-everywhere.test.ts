/**
 * One number for "open bugs", on every page and in every message (Kenji's developer feedback, 2027-01-01).
 * Bugs said "11 Open" beside "3 open bugs" on All apps and Home: eight of them were library updates, which
 * two pages counted apart and the others did not.
 *
 * The lists below name every place that reads reports by the open statuses, and every console file that says
 * "open bugs" beside a number. A new place fails here until it reads openBugsQuery (_shared/open-bugs.ts), or is
 * listed with the reason why its number is another one.
 */
import { readFileSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { makeFakeDb, type FakeDb, type Row } from './__stubs__/fake-supabase.ts'

const ROOT = resolve(__dirname, '../../../..')
const FUNCTIONS = join(ROOT, 'packages/server/supabase/functions')
const CONSOLE = join(ROOT, 'apps/admin/src')

/** Source files under `dir` without their comments and imports: path from `dir` → code. */
function sources(dir: string): Map<string, string> {
  const out = new Map<string, string>()
  for (const e of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    const path = join(e.parentPath, e.name).slice(dir.length + 1).replaceAll('\\', '/')
    if (!e.isFile() || !/\.tsx?$/.test(e.name) || /\.test\.|(^|\/)node_modules\//.test(path)) continue
    const code = readFileSync(join(dir, path), 'utf8').replace(/^\s*(\/\/|\/?\*|\{\/\*).*$/gm, '').replace(/^import [^;'"]*from ['"].*$/gm, '')
    out.set(path, code)
  }
  return out
}

/** Places that show or send a number of open bugs. Each reads the one query. */
const ONE_QUERY = {
  'api/routes/project-home.ts': 'Home: the open bugs, their severities, the bugs on each page, and the menu',
  'api/routes/portfolio.ts': 'All apps: the open bugs of each app, its library updates beside them',
  'api/routes/dashboard.ts': 'the Open tab of an older console (/stats), Activity and Overview',
  'api/routes/projects-crud.ts': 'the critical count in the app switcher and the projects list',
  'api/routes/project-codebase.ts': 'the open bugs on each file of the heat map',
  'api/routes/repo-diagram.ts': 'the open bugs on each part of the diagram',
  'api/routes/sync.ts': 'the count the CLI shows (whoami)',
  '_shared/operator-digest.ts': 'the daily message',
  '_shared/ops-commands.ts': 'the Slack status and bugs commands',
} as const

/** Other reads by the open statuses: how many each file has, and why none of them is the number of open bugs. */
const OTHER_READS: Readonly<Record<string, readonly [number, string]>> = {
  '_shared/open-bugs.ts': [4, 'the one query itself'],
  'api/shared.ts': [1, 'passes the statuses on'],
  'api/routes/reports.ts': [3, 'the Bugs list: its Open tab leaves the updates out (tested below); the signals; and what Sorted lists'],
  '_shared/report-list-facets.ts': [1, "the Bugs page's tab counts, which leave the updates out (tested below)"],
  'api/routes/pipeline.ts': [1, 'the work in the pipeline: a library update waits for a fix there like a bug does'],
  'api/routes/dashboard.ts': [4, 'urgent and 14-day counts of the older dashboard and inbox, and a list of ten reports'],
  '_shared/pipeline-view.ts': [1, 'the order of the steps of a report'],
  'mcp/report-shapes.ts': [1, 'whether one bug an agent opened still waits for work: no number'],
  '_shared/report-status.ts': [1, 'the statuses a report may have'],
  '_shared/read-in-code.ts': [1, 'the bugs whose code is read, updates among them'],
  '_shared/modernizer-known.ts': [1, 'whether a library update has its report already'],
  '_shared/sdk-health.ts': [1, 'whether a setup task has its report already'],
  'api/routes/sdk-health.ts': [1, 'whether a setup task has its report already'],
  '_shared/vuln-watch-db.ts': [4, 'whether a finding has its report already'],
  '_shared/security-proof-db.ts': [1, 'security findings, whose advisories are library updates'],
  '_shared/security-check/read.ts': [1, 'security findings, whose advisories are library updates'],
  '_shared/ai-scan/settings.ts': [1, 'the findings of the AI check'],
  '_shared/native-playbook.ts': [1, 'the findings of the phone app check'],
  '_shared/ux-scorecard-io.ts': [1, 'the findings of the screen check'],
  '_shared/work-modes.ts': [1, 'the findings of the code audit'],
  '_shared/agent-verdict.ts': [1, 'which reports an agent may close'],
  '_shared/duplicate-merge.ts': [1, 'which reports a duplicate may join'],
  '_shared/fix-together-fanout.ts': [1, 'which reports one fix may close'],
  '_shared/stuck-causes.ts': [1, 'which reports may expire'],
  'api/routes/held-fixes.ts': [1, 'which reports a held fix may open again'],
  'api/routes/query-fixes-repo.ts': [1, 'which reports a new pull request moves to fixing'],
  'api/routes/ops-sweep.ts': [1, 'reports of people that wait too long'],
  'api/routes/work.ts': [1, 'which reports a worker may close'],
  'api/routes/work-audit.ts': [1, 'which findings a second look may close'],
}

/** Console files that say "open bugs" beside a number, and where the number comes from. */
const CONSOLE_PLACES = {
  'components/ground/HomeGround.tsx': 'GET home',
  'components/home/ReleaseCard.tsx': 'GET home',
  'components/home/SitemapCard.tsx': 'GET home',
  'components/ground/AppsGround.tsx': 'GET portfolio',
  'components/portfolio/AppSignalGrid.tsx': 'GET portfolio',
  'components/portfolio/portfolioView.ts': 'GET portfolio',
  'lib/appSignals.ts': 'GET portfolio',
  'lib/bugCounts.ts': 'GET home and its view=needs, for the line on the pages of the steps',
  'components/fixes/FixesSnapshotStrip.tsx': 'the total of GET reports?status=open',
  'components/explore/ExploreDiagramCanvas.tsx': 'GET codebase/diagram/overlay',
  'components/explore/ExploreDiagramPanel.tsx': 'GET codebase/diagram/overlay',
  'components/explore/ExploreHeatPanel.tsx': 'GET codebase/heat',
  'pages/ActivityPage.tsx': 'GET activity',
  'pages/OverviewPage.tsx': 'GET portfolio of Overview (withOpenBugCounts)',
} as const

describe('every place that counts open bugs', () => {
  const ONE = /\b(openBugsQuery|openBugsAndUpdatesQuery|openAndFixingBugsQuery|withOpenBugCounts)\s*[<(]/
  const byStatus = (code: string): number =>
    (code.match(/(?<!\w)OPEN_REPORT_STATUSES\b(?! =)/g) ?? []).length +
    (code.match(/\[[^[\]]{0,400}\]/g) ?? []).filter((list) => list.includes("'classified'") && list.includes("'reopened'") && /'(new|grouped)'/.test(list)).length
  const server = sources(FUNCTIONS)

  it('on the server reads the one query', () => {
    const found = [...server].filter(([path, code]) => path !== '_shared/open-bugs.ts' && ONE.test(code)).map(([path]) => path)
    expect(found.sort()).toEqual(Object.keys(ONE_QUERY).sort())
  })

  it('or is listed with the reason why it counts something else', () => {
    const found = Object.fromEntries([...server].map(([path, code]) => [path, byStatus(code)] as const).filter(([, n]) => n > 0))
    expect(found).toEqual(Object.fromEntries(Object.entries(OTHER_READS).map(([path, [n]]) => [path, n])))
  })

  it('in the console shows a number the server counted', () => {
    const SAYS = /\}\+?\s+open (bug|report|\{[^}]*'bug)|\$\{n\} open |(['"`])[Oo]pen (bugs?|bug reports|reports)\2|title="Open (bugs|reports)"|[Oo]pen bug reports? \(|open bug report\$|'open (bug|report)'/
    // Names of pages and buttons, with no number beside them.
    const NO_NUMBER = ['components/graph/GraphStatusBanner.tsx', 'components/reports/OpenBugPane.tsx', 'components/ui/titleIcons.tsx', 'lib/copy.ts', 'lib/doctorView.ts']
    const found = [...sources(CONSOLE)].filter(([, code]) => SAYS.test(code)).map(([path]) => path)
    expect(found.filter((p) => !NO_NUMBER.includes(p)).sort()).toEqual(Object.keys(CONSOLE_PLACES).sort())
  })
})

// ── The Bugs page, from the real routes ─────────────────────────────────────

const P = '1000000b-0000-4000-8000-000000000000'
const USER = '2000000b-0000-4000-8000-000000000000'
let db: FakeDb

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => db }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))
vi.mock('../../supabase/functions/_shared/auth.ts', async (importOriginal) => {
  const pass = async (c: { set: (k: string, v: string) => void }, next: () => Promise<void>) => {
    c.set('userId', USER)
    c.set('authMethod', 'jwt')
    await next()
  }
  return { ...(await importOriginal<Record<string, unknown>>()), jwtAuth: pass, adminOrApiKey: () => pass, getOrgIdFromContext: () => null }
})
vi.mock('../../supabase/functions/api/shared.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  callerProjectIds: async () => [P],
  scopedOwnedProjectIds: async () => [P],
  resolveOwnedProject: async () => ({ project: { id: P, name: 'App', owner_id: USER, organization_role: 'owner' } }),
}))

let app: Hono
beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
  const { registerDashboardRoutes } = await import('../../supabase/functions/api/routes/dashboard.ts')
  const { registerReportsRoutes } = await import('../../supabase/functions/api/routes/reports.ts')
  app = new Hono()
  registerDashboardRoutes(app as never)
  registerReportsRoutes(app as never)
}, 120_000)

const report = (id: string, p: Row): Row => ({ id, project_id: P, lane: 'bug', status: 'classified', severity: 'medium', source: null, custom_metadata: null, environment: null, created_at: '2026-12-30T00:00:00Z', ...p })
beforeEach(() => {
  db = makeFakeDb({
    reports: [
      report('from-a-person', { severity: 'critical' }),
      report('from-sentry', { source: 'sentry', status: 'new' }),
      report('from-a-check', { source: 'code_audit', severity: 'high' }),
      report('advisory', { source: 'security_advisory', severity: 'critical' }),
      report('newer-library', { source: 'library_modernizer', status: 'new', severity: 'high' }),
      report('live', { status: 'fixed' }),
    ],
  } as never, { rpc: (name: string) => (name === 'project_activity_summary' ? { reports: { open: 5, critical: 2, high: 2, total: 9 } } : []) } as never)
})

async function get(path: string) {
  const res = await app.request(path)
  const json = (await res.json()) as { data: any; error?: unknown }
  expect(res.status, JSON.stringify(json.error)).toBe(200)
  return json.data
}
const ids = (data: { reports: Array<{ id: string }> }) => data.reports.map((r) => r.id).sort()

describe('the library updates stand beside the bugs', () => {
  it('Open lists and counts the bugs, and says how many updates are apart', async () => {
    const data = await get('/v1/admin/reports?status=open&facets=1')
    expect(ids(data)).toEqual(['from-a-check', 'from-a-person', 'from-sentry'])
    expect(data.total).toBe(3)
    expect(data.facets).toMatchObject({ openCount: 3, byStatus: { new: 1, classified: 2, fixed: 1 }, bySeverityOpen: { critical: 1, medium: 1, high: 1 }, bySourceKind: { user: 1, sentry: 1, check: 1, update: 2 } })
  })

  it('From: Library updates lists them, and the count is theirs', async () => {
    const data = await get('/v1/admin/reports?status=open&source=update&facets=1')
    expect(ids(data)).toEqual(['advisory', 'newer-library'])
    expect(data.facets).toMatchObject({ openCount: 2, bySourceKind: { update: 2 } })
  })

  it('From: checks leaves them out, whatever the status', async () => {
    expect(ids(await get('/v1/admin/reports?source=check'))).toEqual(['from-a-check'])
  })

  it('New is a part of Open on the Bugs page, and everything new for an agent or the CLI', async () => {
    expect(ids(await get('/v1/admin/reports?status=new&updates=apart'))).toEqual(['from-sentry'])
    expect(ids(await get('/v1/admin/reports?status=new'))).toEqual(['from-sentry', 'newer-library'])
  })

  it('All lists everything', async () => {
    expect((await get('/v1/admin/reports')).total).toBe(6)
  })

  it('Activity says the same number as the list it opens', async () => {
    expect((await get('/v1/admin/activity')).reports).toEqual({ open: 3, critical: 1, high: 1, total: 9 })
  })

  it('so does the count an older console asks for', async () => {
    // The counts by column come from a database function, whose answer the route selects from.
    Object.assign(db, { rpc: () => ({ select: async () => ({ data: [], error: null }) }) })
    expect((await get('/v1/admin/stats')).openCount).toBe(3)
  })
})
