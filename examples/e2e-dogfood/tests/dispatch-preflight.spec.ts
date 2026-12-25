/**
 * dispatch-preflight.spec.ts
 *
 * The four dispatch prerequisites (GitHub, codebase index, AI key, Autofix) in the "Start a fix"
 * popover that the open bug's "Fix it" opens on Bugs:
 *
 *   1. Every failing check is listed with its label and a "Fix this →" link.
 *   2. The queue button is disabled ("Resolve prerequisites first") until all pass.
 *   3. With all passing it reads "Queue fix worker →" and is enabled.
 *   4. A prerequisite fixed elsewhere shows after the window regains focus (the hook's
 *      focus refresh), without a reload.
 *
 * The Reports list and the preflight endpoint are stubbed, so the result does not depend on the
 * QA project's data. The spec never confirms: nothing is queued.
 */

import { type Page } from '@playwright/test'
import { test, expect } from './fixtures'
import {
  ADMIN_URL,
  CORS_HEADERS,
  E2E_PROJECT_ID,
  handlePreflight,
  seedConsoleSession,
  shouldSkipAdminUi,
} from './admin-polish.helpers'

// ── Fixtures ─────────────────────────────────────────────────────────────────

const FAKE_REPORT_ID  = '11111111-2222-3333-4444-555555555555'

// Wire shape matches the canonical server response in
// `packages/server/supabase/functions/api/routes/billing-projects-queue-graph.ts`
// (`{ key, ready, label, hint, fixHref }`) — same shape that
// `useDispatchPreflight.ts` reads and `preflight-contract.test.ts` pins.
// The earlier `{ id, label, passed }` shape was admin-doc shorthand that
// never matched the actual API — using the real shape lets these stubs
// drive the same render path users hit in production.
type PreflightPayload = {
  ok: boolean
  data: {
    ready: boolean
    repoUrl: string | null
    checks: Array<{
      key: 'github' | 'codebase' | 'anthropic' | 'autofix'
      ready: boolean
      label: string
      hint: string
      fixHref: string
    }>
  }
}

/** Preflight response with all 4 checks FAILING. */
const PREFLIGHT_ALL_FAILING: PreflightPayload = {
  ok: true,
  data: {
    ready: false,
    repoUrl: null,
    checks: [
      { key: 'github',    ready: false, label: 'GitHub repo connected',            hint: 'Paste your GitHub repo URL in Integrations.', fixHref: '/integrations' },
      { key: 'codebase',  ready: false, label: 'Codebase indexed for RAG',         hint: 'Enable codebase indexing.',                    fixHref: '/integrations' },
      { key: 'anthropic', ready: false, label: 'Anthropic key configured',         hint: 'Add an Anthropic key in Settings → AI keys.',  fixHref: '/settings?tab=byok' },
      { key: 'autofix',   ready: false, label: 'Autofix enabled for this project', hint: 'Flip the Autofix switch on the GitHub card.',  fixHref: '/integrations' },
    ],
  },
}

/** Preflight with only autofix failing (other 3 pass). */
const PREFLIGHT_AUTOFIX_ONLY_FAILING: PreflightPayload = {
  ok: true,
  data: {
    ready: false,
    repoUrl: 'https://github.com/kensaurus/solo-boss-cloud',
    checks: [
      { key: 'github',    ready: true,  label: 'GitHub repo connected',            hint: 'Repo: https://github.com/kensaurus/solo-boss-cloud', fixHref: '/integrations' },
      { key: 'codebase',  ready: true,  label: 'Codebase indexed for RAG',         hint: '250 files in pgvector',                              fixHref: '/integrations' },
      { key: 'anthropic', ready: true,  label: 'Anthropic key configured',         hint: 'BYOK key present in Vault',                          fixHref: '/settings?tab=byok' },
      { key: 'autofix',   ready: false, label: 'Autofix enabled for this project', hint: 'Flip the Autofix switch on the GitHub card.',        fixHref: '/integrations' },
    ],
  },
}

/** Preflight fully PASSING. */
const PREFLIGHT_ALL_PASSING: PreflightPayload = {
  ok: true,
  data: {
    ready: true,
    repoUrl: 'https://github.com/kensaurus/solo-boss-cloud',
    checks: [
      { key: 'github',    ready: true, label: 'GitHub repo connected',            hint: 'Repo: https://github.com/kensaurus/solo-boss-cloud', fixHref: '/integrations' },
      { key: 'codebase',  ready: true, label: 'Codebase indexed for RAG',         hint: '250 files in pgvector',                              fixHref: '/integrations' },
      { key: 'anthropic', ready: true, label: 'Anthropic key configured',         hint: 'BYOK key present in Vault',                          fixHref: '/settings?tab=byok' },
      { key: 'autofix',   ready: true, label: 'Autofix enabled for this project', hint: 'Dispatch will queue a fix worker.',                  fixHref: '/integrations' },
    ],
  },
}

/** One fixable row: `classified` with the server's `bug_state.fix_offered` (types.ts › rowOffersFix). */
function fakeReportsList() {
  return {
    ok: true,
    data: {
      reports: [
        {
          id: FAKE_REPORT_ID,
          project_id: E2E_PROJECT_ID,
          title: 'e2e stub: null pointer in checkout flow',
          summary: 'e2e stub: null pointer in checkout flow',
          description: 'e2e stub: null pointer in checkout flow',
          status: 'classified',
          severity: 'medium',
          category: 'bug',
          confidence: 0.9,
          created_at: new Date().toISOString(),
          bug_state: { state: 'diagnosed', label: 'Diagnosed', line: 'Ready for a fix.', action: { kind: 'fix', label: 'Copy the fix prompt' }, fix_offered: true },
        },
      ],
      total: 1,
    },
  }
}

// ── Helpers ───────────────────────────────────────────────────────────────────

/** Stub the preflight endpoint (any project) with whatever `current()` returns at call time. */
async function stubPreflight(page: Page, current: () => PreflightPayload) {
  await page.route(/\/v1\/admin\/projects\/[^/]+\/preflight(\?.*)?$/, async (route) => {
    if (await handlePreflight(route)) return
    await route.fulfill({
      status: 200,
      headers: { ...CORS_HEADERS, 'content-type': 'application/json' },
      body: JSON.stringify(current()),
    })
  })
}

/** Stub the Reports list (GET only) with the one fixable row. */
async function stubReports(page: Page) {
  await page.route(/\/v1\/admin\/reports(\?.*)?$/, async (route) => {
    if (await handlePreflight(route)) return
    if (route.request().method() !== 'GET') return route.fallback()
    await route.fulfill({
      status: 200,
      headers: { ...CORS_HEADERS, 'content-type': 'application/json' },
      body: JSON.stringify(fakeReportsList()),
    })
  })
}

/** The one main button of the bug that stands open beside the list. */
const fixIt = (page: Page) => page.getByTestId('bug-side-panel').getByRole('button', { name: 'Fix it', exact: true })

/** Open Bugs: the first bug stands open beside the list. Then its "Fix it" popover. Nothing is confirmed. */
async function openStartAFix(page: Page) {
  await page.goto(`${ADMIN_URL}/reports`, { waitUntil: 'domcontentloaded' })
  await expect(page.getByTestId('bug-side-panel')).toContainText('e2e stub: null pointer', { timeout: 20_000 })
  await fixIt(page).click()
  const popover = page.getByRole('dialog', { name: 'Start a fix' })
  await expect(popover).toBeVisible()
  await expect(popover.getByText(/Checking prerequisites/)).toHaveCount(0, { timeout: 10_000 })
  return popover
}

// ── Tests ─────────────────────────────────────────────────────────────────────

// The checks sit in the open bug's "Fix it" popover on Bugs (DispatchFixPreflight.tsx, ADR 0069:
// the report page shows Dispatch only once GitHub is connected).
test.describe('Dispatch preflight — Start a fix popover on Bugs', () => {
  test.beforeEach(async ({ page }, testInfo) => {
    const reason = shouldSkipAdminUi()
    if (reason) testInfo.skip(true, reason)
    await seedConsoleSession(page)
    await stubReports(page)
  })

  test('lists every failing prerequisite with its fix link', async ({ page }) => {
    await stubPreflight(page, () => PREFLIGHT_ALL_FAILING)
    const popover = await openStartAFix(page)
    await expect(popover.getByText(/4 prerequisites missing/)).toBeVisible()
    for (const check of PREFLIGHT_ALL_FAILING.data.checks) {
      await expect(popover.getByText(check.label, { exact: true })).toBeVisible()
    }
    await expect(popover.getByRole('link', { name: 'Fix this →' })).toHaveCount(4)
  })

  test('the queue button is disabled while prerequisites are missing', async ({ page }) => {
    await stubPreflight(page, () => PREFLIGHT_ALL_FAILING)
    const popover = await openStartAFix(page)
    await expect(popover.getByRole('button', { name: 'Resolve prerequisites first' })).toBeDisabled()
  })

  test('the queue button is enabled when every check passes', async ({ page }) => {
    await stubPreflight(page, () => PREFLIGHT_ALL_PASSING)
    const popover = await openStartAFix(page)
    await expect(popover.getByText('All 4 prerequisites met')).toBeVisible()
    await expect(popover.getByRole('button', { name: 'Queue fix worker →' })).toBeEnabled()
  })

  test('a fixed prerequisite shows after the window regains focus', async ({ page }) => {
    // useDispatchPreflight refetches on window focus ("fixed it in another tab").
    let payload: PreflightPayload = PREFLIGHT_AUTOFIX_ONLY_FAILING
    await stubPreflight(page, () => payload)

    let popover = await openStartAFix(page)
    await expect(popover.getByText('Autofix enabled for this project', { exact: true })).toBeVisible()
    await expect(popover.getByRole('button', { name: 'Resolve prerequisites first' })).toBeDisabled()
    await page.keyboard.press('Escape')
    await expect(popover).toBeHidden()

    payload = PREFLIGHT_ALL_PASSING
    const refetched = page.waitForResponse(/\/preflight(\?.*)?$/)
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await refetched

    await fixIt(page).click()
    popover = page.getByRole('dialog', { name: 'Start a fix' })
    await expect(popover.getByText('All 4 prerequisites met')).toBeVisible()
    await expect(popover.getByRole('button', { name: 'Queue fix worker →' })).toBeEnabled()
  })
})
