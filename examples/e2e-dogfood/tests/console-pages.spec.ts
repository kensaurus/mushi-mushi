/**
 * Console pages: every page and view the sidebar, hubs and deep links open.
 *
 * Replaces the per-page `*-enhanced` and `*-mode-smoke` specs (2026-12-05).
 * Those asserted UI the console no longer has:
 *   - Quick / Beginner / Advanced modes (removed in 6f772b5ea, 2026-10-20;
 *     `apps/admin/src/lib/mode.ts` now always answers one mode);
 *   - "<PAGE> SNAPSHOT" / "At a glance" strips and per-page tab strips that
 *     the flat console folded away;
 *   - stand-alone pages that are now views of one hub (`lib/pageHubs.ts`,
 *     ADR 0075 batch 2): Activity log, Billing, AI spend, Compliance and
 *     Storage under Team; Schema changes and Unusual spikes under Health;
 *     Weekly insights under Apps; To-do and Pull requests under Fixes.
 *
 * For each page this asserts what a user sees on arrival:
 *   - the address it settles on (retired routes redirect to their hub view,
 *     query kept);
 *   - the page heading;
 *   - the view or section switcher, with the asked-for view selected
 *     (`?tab=` / `?view=`);
 *   - the page's status banner, where the page has one;
 *   - no uncaught page error, no "Page not found", and at most one
 *     PagePosture block (the chrome budget, PagePosture.tsx).
 *
 * Read-only: no spec here clicks anything that writes.
 */
import { type Page } from '@playwright/test'
import { test, expect } from './fixtures'
import { ADMIN_URL, E2E_PROJECT_ID, seedConsoleSession, shouldSkipAdminUi } from './admin-polish.helpers'

interface PageCase {
  url: string
  /** Pathname the page settles on. */
  path: string
  /** `?view=` it settles on (hub pages), or null. */
  view: string | null
  /** The page's level-2 heading; null where a plan gate replaces the page. */
  heading: string | null
  /**
   * Switchers on the page as [accessible name, selected option]. Option names
   * are matched as a prefix, since a switcher option may carry a count badge.
   */
  checked: Array<[string, string]>
  /** Query names the redirect leaves out on purpose. */
  drops?: string[]
  /** The page's status banner region, where it has one. */
  status?: string
  /** What the view shows (a heading, labelled control, text, test id or a filter's value). */
  shows?: Array<{ heading?: string; label?: string; text?: string; testId?: string; combobox?: string; value?: string }>
}

const PAGES: PageCase[] = [
  { url: "/anti-gaming?tab=devices", path: "/anti-gaming", view: null, heading: "Spam & abuse", checked: [] },
  { url: "/checks", path: "/checks", view: null, heading: "Health", checked: [], status: "Checks status" },
  { url: "/dashboard", path: "/dashboard", view: null, heading: "Home", checked: [] },
  { url: "/explore", path: "/explore", view: null, heading: "Code map", checked: [["Explore sections","Understand"]] },
  { url: "/explore?tab=index", path: "/explore", view: null, heading: "Code map", checked: [["Explore sections","Index"]] },
  { url: "/explore?tab=overview", path: "/explore", view: null, heading: "Code map", checked: [["Explore sections","Summary"]] },
  { url: "/feedback", path: "/feedback", view: null, heading: "Help & support", checked: [] },
  { url: "/fixes", path: "/fixes", view: null, heading: "Fixes", checked: [["Fixes view","Queue"]] },
  { url: "/fixes?tab=attempts", path: "/fixes", view: "attempts", heading: "Fixes", checked: [["Fixes view","All attempts"]], status: "Fixes status" },
  { url: "/fixes?view=pipeline", path: "/fixes", view: "pipeline", heading: "Fix progress", checked: [["Fixes view","Progress"]], status: "Fix progress status" },
  { url: "/fixes?view=prs", path: "/fixes", view: "prs", heading: "Pull requests", checked: [["Fixes view","Pull requests"],["Repo sections","Pull requests"]], status: "Pull requests status" },
  { url: "/graph", path: "/graph", view: null, heading: "Similar bugs", checked: [["Similar bugs","Groups"]] },
  { url: "/graph?tab=map", path: "/graph", view: null, heading: "Similar bugs", checked: [["Similar bugs","Map"]] },
  { url: "/graph?view=regressions", path: "/graph", view: "regressions", heading: "Similar bugs", checked: [["Similar bugs","Groups"]] },
  { url: "/health", path: "/health", view: null, heading: "Mushi Mushi health", checked: [["Mushi Mushi health view","Overview"]], status: "Mushi Mushi health status" },
  { url: "/health?tab=cron", path: "/health", view: null, heading: "Mushi Mushi health", checked: [["Mushi Mushi health view","Scheduled jobs"]], status: "Mushi Mushi health status" },
  { url: "/health?tab=llm", path: "/health", view: null, heading: "Mushi Mushi health", checked: [["Mushi Mushi health view","AI calls"]], status: "Mushi Mushi health status" },
  { url: "/health?view=schema", path: "/health", view: "schema", heading: "Schema changes", checked: [["Mushi Mushi health view","Schema changes"]] },
  { url: "/health?view=spikes", path: "/health", view: "spikes", heading: "Unusual spikes", checked: [["Mushi Mushi health view","Unusual spikes"],["Anomalies sections","Summary"]], status: "Unusual spikes status" },
  { url: "/integrations/config", path: "/integrations/config", view: null, heading: "Integrations", checked: [], status: "Connection status" },
  { url: "/inventory", path: "/inventory", view: null, heading: "User stories", checked: [["Inventory sections","User stories"]] },
  { url: "/inventory?tab=discovery", path: "/inventory", view: null, heading: "User stories", checked: [["Inventory sections","Discovery"]] },
  { url: "/iterate", path: "/iterate", view: null, heading: "Improvement runs", checked: [] },
  { url: "/iterate?tab=new", path: "/iterate", view: null, heading: "Improvement runs", checked: [["Improvement run sections","New Run"]] },
  { url: "/judge", path: "/judge", view: null, heading: "Triage grading", checked: [["Judge sections","Overview"]], status: "Triage grading status" },
  { url: "/judge?tab=evaluations", path: "/judge", view: null, heading: "Triage grading", checked: [["Judge sections","Grades"]], status: "Triage grading status" },
  { url: "/judge?tab=trend", path: "/judge", view: null, heading: "Triage grading", checked: [["Judge sections","Trend"]], status: "Triage grading status" },
  { url: "/lessons", path: "/lessons", view: null, heading: "Lessons", checked: [["Lessons sections","Rules in use"]], status: "Lessons status" },
  { url: "/lessons?tab=clusters", path: "/lessons", view: null, heading: "Lessons", checked: [["Lessons sections","Recurring patterns"]], status: "Lessons status" },
  { url: "/mcp", path: "/mcp", view: null, heading: "Editor agents", checked: [["MCP sections","Summary"]], status: "Editor agents status" },
  { url: "/mcp?tab=catalog", path: "/mcp", view: null, heading: "Editor agents", checked: [["MCP sections","Catalog"],["MCP catalog sections","Tools"]], status: "Editor agents status", shows: [{ testId: 'mcp-tool-catalog' }] },
  { url: "/mcp?tab=setup", path: "/mcp", view: null, heading: "Editor agents", checked: [["MCP sections","Setup"]], status: "Editor agents status", shows: [{ heading: 'Get an agent talking in 60 seconds' }] },
  { url: "/notifications", path: "/notifications", view: null, heading: "Reporter updates", checked: [["Notification sections","Summary"]], status: "Reporter updates status" },
  { url: "/notifications?tab=inbox", path: "/notifications", view: null, heading: "Reporter updates", checked: [["Notification sections","Sent"]], status: "Reporter updates status" },
  { url: "/notifications?tab=setup", path: "/notifications", view: null, heading: "Reporter updates", checked: [["Notification sections","Setup"]], status: "Reporter updates status", shows: [{ heading: 'Pipeline checklist' }, { text: 'Reporter loop prerequisites' }] },
  { url: "/onboarding", path: "/onboarding", view: null, heading: "Set up", checked: [] },
  { url: "/onboarding?tab=sdk", path: "/onboarding", view: null, heading: "Set up", checked: [] },
  { url: "/onboarding?tab=steps", path: "/onboarding", view: null, heading: "Set up", checked: [] },
  { url: "/onboarding?tab=verify", path: "/onboarding", view: null, heading: "Set up", checked: [] },
  { url: "/portfolio", path: "/portfolio", view: null, heading: "All apps", checked: [["Apps view","All apps"]], status: "Apps status" },
  { url: "/portfolio?view=insights", path: "/portfolio", view: "insights", heading: "Weekly insights", checked: [["Apps view","Weekly insights"],["Intelligence sections","Summary"]], status: "Weekly insights status" },
  { url: "/projects", path: "/projects", view: null, heading: "Manage apps", checked: [["Manage apps sections","Overview"]] },
  { url: "/projects?tab=create", path: "/projects", view: null, heading: "Manage apps", checked: [["Manage apps sections","New app"]] },
  { url: "/projects?tab=list", path: "/projects", view: null, heading: "Manage apps", checked: [["Manage apps sections","Your apps"]] },
  { url: "/prompt-lab", path: "/prompt-lab", view: null, heading: "AI prompts", checked: [], status: "AI prompts status" },
  { url: "/qa-coverage", path: "/qa-coverage", view: null, heading: "Scheduled tests", checked: [], status: "Scheduled tests status" },
  { url: "/query", path: "/query", view: null, heading: "SQL query", checked: [["Query sections","Ask"]], status: "SQL query status", shows: [{ label: 'Question composer' }] },
  { url: "/query?tab=history", path: "/query", view: null, heading: "SQL query", checked: [["Query sections","History"]], status: "SQL query status", shows: [{ label: 'Switch between saved, recent, and team queries' }] },
  { url: "/query?tab=schema", path: "/query", view: null, heading: "SQL query", checked: [["Query sections","Schema"]], status: "SQL query status", shows: [{ text: 'Approved tables' }] },
  { url: "/queue?tab=backlog", path: "/queue", view: null, heading: "Processing jobs", checked: [] },
  { url: "/releases", path: "/releases", view: null, heading: "Releases", checked: [["Releases sections","Drafts"]], status: "Releases status" },
  { url: "/releases?tab=published", path: "/releases", view: null, heading: "Releases", checked: [["Releases sections","Published"]], status: "Releases status" },
  { url: "/reports", path: "/reports", view: null, heading: "Bugs", checked: [] },
  { url: "/research", path: "/research", view: null, heading: "Research", checked: [["Research sections","History"]], status: "Research status" },
  { url: "/research?tab=search", path: "/research", view: null, heading: "Research", checked: [["Research sections","Search"]], status: "Research status", shows: [{ label: 'Web query' }] },
  { url: "/rewards", path: "/rewards", view: null, heading: "Tester rewards", checked: [["Rewards sections","Overview"]], status: "Tester rewards status" },
  { url: "/rewards?tab=rules", path: "/rewards", view: null, heading: "Tester rewards", checked: [["Rewards sections","Activity rules"]], status: "Tester rewards status" },
  { url: "/rewards?tab=settings", path: "/rewards", view: null, heading: "Tester rewards", checked: [["Rewards sections","Settings"]], status: "Tester rewards status" },
  { url: "/screens", path: "/screens", view: null, heading: "Screens", checked: [["Screens sections","Screens"]] },
  { url: "/security", path: "/security", view: null, heading: "Security", checked: [] },
  { url: "/settings", path: "/settings", view: null, heading: "Settings", checked: [["Settings sections","General"]] },
  { url: "/settings?tab=byok", path: "/settings", view: null, heading: "Settings", checked: [["Settings sections","AI keys"]] },
  { url: "/team", path: "/team", view: null, heading: "Team members", checked: [["Team view","Members"]], status: "Team status" },
  { url: "/team?view=audit", path: "/team", view: "audit", heading: "Activity log", checked: [["Team view","Activity log"],["Audit sections","Overview"]], status: "Audit log status" },
  { url: "/team?view=billing", path: "/team", view: "billing", heading: "Your plan & usage", checked: [["Team view","Billing"],["Billing sections","Summary"]] },
  { url: "/team?view=compliance", path: "/team", view: "compliance", heading: null, checked: [["Team view","Compliance"]] },
  { url: "/team?view=spend", path: "/team", view: "spend", heading: "What AI calls cost", checked: [["Team view","AI spend"],["LLM cost sections","Summary"]] },
  { url: "/team?view=storage", path: "/team", view: "storage", heading: "Storage", checked: [["Team view","Storage"],["Storage sections","Overview"]], status: "Storage status" },
]

/** Retired routes: each redirects to a hub view with its query kept (lib/pageHubs.ts). */
const REDIRECTS: PageCase[] = [
  // Pages that are gone (lib/retiredPages.tsx): the old page's own `tab` is dropped.
  { url: "/experiments", path: "/settings", view: null, heading: "Settings", checked: [["Settings sections","General"]] },
  { url: "/experiments?tab=new", path: "/settings", view: null, heading: "Settings", checked: [["Settings sections","General"]], drops: ["tab"] },
  { url: "/feature-board", path: "/feedback", view: null, heading: "Help & support", checked: [] },
  { url: "/marketplace", path: "/settings", view: null, heading: "Settings", checked: [["Settings sections","General"]] },
  { url: "/anomalies", path: "/health", view: "spikes", heading: "Unusual spikes", checked: [["Mushi Mushi health view","Unusual spikes"],["Anomalies sections","Summary"]] },
  { url: "/anomalies?tab=anomalies", path: "/health", view: "spikes", heading: "Unusual spikes", checked: [["Mushi Mushi health view","Unusual spikes"],["Anomalies sections","Spikes"]] },
  { url: "/anomalies?tab=detect", path: "/health", view: "spikes", heading: "Unusual spikes", checked: [["Mushi Mushi health view","Unusual spikes"],["Anomalies sections","Spikes"]] },
  { url: "/audit", path: "/team", view: "audit", heading: "Activity log", checked: [["Team view","Activity log"],["Audit sections","Overview"]] },
  { url: "/audit?tab=breakdown", path: "/team", view: "audit", heading: "Activity log", checked: [["Team view","Activity log"],["Audit sections","Breakdown"]] },
  { url: "/audit?tab=log", path: "/team", view: "audit", heading: "Activity log", checked: [["Team view","Activity log"],["Audit sections","Log"]], shows: [{ combobox: 'Action', value: '' }] },
  { url: "/audit?tab=log&action=fix.failed&since=24h", path: "/team", view: "audit", heading: "Activity log", checked: [["Team view","Activity log"],["Audit sections","Log"]], shows: [{ combobox: 'Action', value: 'fix.failed' }] },
  { url: "/billing", path: "/team", view: "billing", heading: "Your plan & usage", checked: [["Team view","Billing"],["Billing sections","Summary"]] },
  { url: "/compliance", path: "/team", view: "compliance", heading: null, checked: [["Team view","Compliance"]] },
  { url: "/compliance?status=open", path: "/team", view: "compliance", heading: null, checked: [["Team view","Compliance"]] },
  { url: "/compliance?tab=dsars", path: "/team", view: "compliance", heading: null, checked: [["Team view","Compliance"]] },
  { url: "/compliance?tab=evidence", path: "/team", view: "compliance", heading: null, checked: [["Team view","Compliance"]] },
  { url: "/compliance?tab=residency", path: "/team", view: "compliance", heading: null, checked: [["Team view","Compliance"]] },
  { url: "/compliance?tab=retention", path: "/team", view: "compliance", heading: null, checked: [["Team view","Compliance"]] },
  { url: "/cost", path: "/team", view: "spend", heading: "What AI calls cost", checked: [["Team view","AI spend"],["LLM cost sections","Summary"]] },
  { url: "/drift", path: "/health", view: "schema", heading: "Schema changes", checked: [["Mushi Mushi health view","Schema changes"]] },
  { url: "/drift?tab=findings", path: "/health", view: "schema", heading: "Schema changes", checked: [["Mushi Mushi health view","Schema changes"],["Drift sections","Changes"]] },
  { url: "/drift?tab=scanner", path: "/health", view: "schema", heading: "Schema changes", checked: [["Mushi Mushi health view","Schema changes"],["Drift sections","Run a scan"]] },
  { url: "/inbox", path: "/fixes", view: null, heading: "Fixes", checked: [["Fixes view","Queue"]] },
  { url: "/inbox?tab=actions", path: "/fixes", view: null, heading: "Fixes", checked: [["Fixes view","Queue"]] },
  { url: "/inbox?tab=activity", path: "/fixes", view: null, heading: "Fixes", checked: [["Fixes view","Queue"]] },
  { url: "/inbox?tab=stages", path: "/fixes", view: null, heading: "Fixes", checked: [["Fixes view","Queue"]] },
  { url: "/integrations", path: "/integrations/config", view: null, heading: "Integrations", checked: [] },
  { url: "/intelligence", path: "/portfolio", view: "insights", heading: "Weekly insights", checked: [["Apps view","Weekly insights"],["Intelligence sections","Summary"]] },
  { url: "/intelligence?tab=pipeline", path: "/portfolio", view: "insights", heading: "Weekly insights", checked: [["Apps view","Weekly insights"],["Intelligence sections","Jobs"]] },
  { url: "/intelligence?tab=reports", path: "/portfolio", view: "insights", heading: "Weekly insights", checked: [["Apps view","Weekly insights"],["Intelligence sections","Digests"]] },
  { url: "/repo", path: "/fixes", view: "prs", heading: "Pull requests", checked: [["Fixes view","Pull requests"],["Repo sections","Pull requests"]] },
  { url: "/repo?tab=activity", path: "/fixes", view: "prs", heading: "Pull requests", checked: [["Fixes view","Pull requests"],["Repo sections","Activity"]] },
  { url: "/repo?tab=branches", path: "/fixes", view: "prs", heading: "Pull requests", checked: [["Fixes view","Pull requests"],["Repo sections","Pull requests"]] },
  { url: "/repo?tab=overview", path: "/fixes", view: "prs", heading: "Pull requests", checked: [["Fixes view","Pull requests"],["Repo sections","Pull requests"]] },
  { url: "/storage", path: "/team", view: "storage", heading: "Storage", checked: [["Team view","Storage"],["Storage sections","Overview"]] },
  { url: "/storage?tab=configure", path: "/team", view: "storage", heading: "Storage", checked: [["Team view","Storage"],["Storage sections","Configure"]], shows: [{ label: 'Storage per app' }] },
  { url: "/storage?tab=usage", path: "/team", view: "storage", heading: "Storage", checked: [["Team view","Storage"],["Storage sections","Overview"]] },
]

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** True when the URL picks a view or section itself; otherwise the default may depend on the project's data. */
function asksForView(url: string): boolean {
  const q = new URL(url, 'https://x').searchParams
  return q.has('tab') || q.has('view')
}

async function openAndCheck(page: Page, c: PageCase) {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  const sep = c.url.includes('?') ? '&' : '?'
  await page.goto(`${ADMIN_URL}${c.url}${sep}project=${E2E_PROJECT_ID}`, { waitUntil: 'domcontentloaded' })

  const main = page.locator('main').first()
  if (c.heading) {
    await expect(main.getByRole('heading', { level: 2, name: c.heading, exact: true }).first()).toBeVisible({ timeout: 20_000 })
  } else {
    await expect(main.getByRole('heading').first()).toBeVisible({ timeout: 20_000 })
  }

  const final = new URL(page.url())
  expect(final.pathname, `${c.url} should settle on ${c.path}`).toBe(c.path)
  expect(final.searchParams.get('view'), `${c.url} should open view ${c.view ?? '(default)'}`).toBe(c.view)
  // The query survives the redirect.
  for (const [k, v] of new URL(c.url, 'https://x').searchParams) {
    if (k === 'view') continue
    if (c.drops?.includes(k)) expect(final.searchParams.has(k), `${c.url} drops ?${k}`).toBe(false)
    else expect(final.searchParams.get(k), `${c.url} keeps ?${k}`).toBe(v)
  }

  const explicit = asksForView(c.url)
  for (const [group, option] of c.checked) {
    // Underlined tabs are a tab list; the small switchers inside a page are radio buttons.
    const tabs = main.getByRole('tablist', { name: group, exact: true })
    const radios = main.getByRole('radiogroup', { name: group, exact: true })
    await expect(tabs.or(radios), `${c.url}: switcher "${group}"`).toBeVisible()
    const selected = tabs.getByRole('tab', { selected: true }).or(radios.getByRole('radio', { checked: true }))
    await expect(selected, `${c.url}: one option selected in "${group}"`).toHaveCount(1)
    // A default the URL did not ask for can follow the project's data (History vs Search), so only
    // a view the URL asked for, or a hub's own switcher, is pinned.
    if (explicit || / view$/.test(group)) {
      await expect(selected, `${c.url}: "${group}" should select ${option}`).toHaveAccessibleName(
        new RegExp(`^${escapeRegExp(option)}`),
      )
    }
  }
  if (c.status) await expect(main.getByRole('region', { name: c.status, exact: true })).toBeVisible()
  for (const want of c.shows ?? []) {
    if (want.heading) await expect(main.getByRole('heading', { name: want.heading, exact: true }).first()).toBeVisible()
    if (want.label) await expect(main.getByLabel(want.label, { exact: true }).first()).toBeVisible()
    if (want.text) await expect(main.getByText(want.text, { exact: true }).first()).toBeVisible()
    if (want.testId) await expect(page.getByTestId(want.testId)).toBeVisible()
    if (want.combobox) await expect(main.getByRole('combobox', { name: want.combobox, exact: true })).toHaveValue(want.value ?? '')
  }

  await expect(main.getByRole('heading', { name: /page not found/i })).toHaveCount(0)
  expect(await page.locator('[data-page-posture]').count(), `${c.url}: one PagePosture at most`).toBeLessThanOrEqual(1)
  expect(errors, `${c.url}: uncaught page errors`).toEqual([])
}

test.describe('Console pages', () => {
  test.beforeEach(async ({ page }, testInfo) => {
    const reason = shouldSkipAdminUi()
    if (reason) testInfo.skip(true, reason)
    await seedConsoleSession(page)
  })

  for (const c of PAGES) {
    test(`page ${c.url}`, async ({ page }) => {
      await openAndCheck(page, c)
    })
  }

  for (const c of REDIRECTS) {
    test(`retired route ${c.url} opens ${c.path}${c.view ? `?view=${c.view}` : ''}`, async ({ page }) => {
      await openAndCheck(page, c)
    })
  }
})
