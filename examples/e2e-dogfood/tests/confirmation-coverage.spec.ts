/**
 * FILE: examples/e2e-dogfood/tests/confirmation-coverage.spec.ts
 * PURPOSE: Assert each destructive admin surface asks before it mutates.
 *
 * OVERVIEW:
 * Opens the page, requires the control, clicks it, asserts the confirm
 * dialog, then cancels. A missing control fails the test (BL-064). The spec
 * never confirms, and fixtures.ts aborts any write that slips through, so
 * nothing changes on the live console.
 *
 * Data: the QA account is read-only, so where the control only shows with
 * data the QA project may not have (your own comment, a retryable failed
 * fix, a connected tracker), that one GET is stubbed with page.route. The
 * control and its confirm are the live console's.
 *
 * DEPENDENCIES:
 * - @playwright/test
 * - Admin at MUSHI_ADMIN_URL (default http://localhost:6464)
 * - VITE_SUPABASE_URL, VITE_SUPABASE_ANON_KEY, TEST_USER_EMAIL, TEST_USER_PASSWORD
 * - The signed-in project has at least one report, a BYOK key and a QA story.
 *
 * USAGE:
 * pnpm --filter @mushi-mushi/e2e-dogfood exec playwright test confirmation-coverage
 */

import { type Locator, type Page, type Route } from '@playwright/test'
import { test, expect } from './fixtures'
import { ADMIN_URL, CORS_HEADERS, seedConsoleSession, shouldSkipAdminUi } from './admin-polish.helpers'

/** A skip here would pass the spec without checking the confirm gate. */
async function requireControl(locator: Locator, what: string): Promise<void> {
  await expect(locator, `${what} must be visible so the confirm gate is asserted`).toBeVisible({ timeout: 20_000 })
}

async function expectConfirmThenCancel(page: Page, name: RegExp): Promise<void> {
  // Match the dialog's accessible name (its title). A text filter also
  // matches an ancestor dialog, such as the QA story drawer.
  const modal = page.getByRole('dialog', { name })
  await expect(modal).toBeVisible()
  await modal.getByRole('button', { name: /cancel|keep/i }).click()
  await expect(modal).toBeHidden()
}

/** Fulfil a stubbed GET (and its preflight, echoing the requested headers). */
async function fulfilJson(route: Route, body: unknown): Promise<void> {
  const req = route.request()
  const headers = {
    ...CORS_HEADERS,
    'access-control-allow-headers': req.headers()['access-control-request-headers'] ?? CORS_HEADERS['access-control-allow-headers'],
  }
  if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers, body: '' })
  if (req.method() !== 'GET') return route.fallback()
  return route.fulfill({ status: 200, headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body) })
}

test.describe('Confirmation coverage — destructive surfaces ask first', () => {
  let userId = ''

  test.beforeEach(async ({ page }, testInfo) => {
    const reason = shouldSkipAdminUi()
    if (reason) testInfo.skip(true, reason)
    userId = (await seedConsoleSession(page)).user.id
  })

  test('#1 ReportsPage row Dismiss asks before closing the report', async ({ page }) => {
    await page.goto(`${ADMIN_URL}/reports`, { waitUntil: 'domcontentloaded' })
    const row = page.locator('tbody tr').first()
    await requireControl(row, 'A report row')
    // Dismiss sits in the row's More menu (ReportRowMoreMenu, console polish 2026-11-22),
    // which takes pointer events once the row is hovered (ReportRowView).
    await row.hover()
    const more = row.getByRole('button', { name: /^More actions/ })
    await requireControl(more, 'Reports row More actions')
    await more.click()
    const dismiss = page.getByRole('menu', { name: 'More actions for this report' }).getByRole('menuitem', { name: 'Dismiss' })
    await requireControl(dismiss, 'Reports row Dismiss')
    await dismiss.click()
    await expectConfirmThenCancel(page, /dismiss this report/i)
  })

  test('#3 ReportDetail comment delete asks first', async ({ page }) => {
    await page.goto(`${ADMIN_URL}/reports`, { waitUntil: 'domcontentloaded' })
    const opener = page.locator('a[href*="/reports/"]').first()
    await requireControl(opener, 'A report to open')
    const href = (await opener.getAttribute('href')) ?? ''
    const reportId = href.match(/\/reports\/([0-9a-f-]{36})/)?.[1]
    expect(reportId, 'report link carries a report id').toBeTruthy()
    // One note by the signed-in user: only your own notes get a delete control.
    await page.route(/\/rest\/v1\/report_comments\?/, (route) =>
      fulfilJson(route, [
        {
          id: 990001,
          report_id: reportId,
          project_id: null,
          author_user_id: userId,
          author_kind: 'admin',
          author_name: 'QA',
          body: 'e2e: a triage note to delete',
          visible_to_reporter: false,
          parent_id: null,
          created_at: new Date().toISOString(),
        },
      ]),
    )
    // Opening a report writes a "who is viewing" heartbeat (lib/reportPresence.ts); keep it
    // off the live table.
    await page.route(/\/rest\/v1\/report_presence/, (route) => {
      const req = route.request()
      if (req.method() === 'GET') return route.fallback()
      const headers = {
        ...CORS_HEADERS,
        'access-control-allow-headers': req.headers()['access-control-request-headers'] ?? CORS_HEADERS['access-control-allow-headers'],
      }
      return route.fulfill({ status: req.method() === 'OPTIONS' ? 204 : 201, headers, body: '' })
    })
    await page.goto(new URL(href, ADMIN_URL).toString(), { waitUntil: 'domcontentloaded' })
    const deleteBtn = page.getByRole('button', { name: 'Delete comment' }).first()
    await requireControl(deleteBtn, 'Comment delete')
    await deleteBtn.click()
    await expectConfirmThenCancel(page, /delete this comment/i)
  })

  test('#6 FixesPage retry of unfixed reports asks first', async ({ page }) => {
    // One retryable failed attempt (the latest on its report), so "Stopped" offers Retry.
    const now = new Date().toISOString()
    await page.route(/\/v1\/admin\/fixes(\?.*)?$/, (route) =>
      fulfilJson(route, {
        ok: true,
        data: {
          fixes: [
            {
              id: '00000000-0000-4000-8000-00000000f001',
              report_id: '00000000-0000-4000-8000-00000000a001',
              agent: 'claude_code',
              status: 'failed',
              error: 'e2e: the agent stopped',
              failure_category: 'unknown',
              started_at: now,
              completed_at: now,
              report_title: 'e2e: a report whose fix stopped',
              report_status: 'classified',
              report_fix_state: 'failed',
              is_latest_attempt: true,
              retryable: true,
            },
          ],
          total: 1,
        },
      }),
    )
    // The attempts list (and its Stopped reasons) is the "All attempts" view; /fixes opens the
    // Queue (ADR 0075 batch 2, lib/fixDeepLink.ts).
    await page.goto(`${ADMIN_URL}/fixes?view=attempts`, { waitUntil: 'domcontentloaded' })
    const automation = page.getByTestId('fixes-automation')
    await requireControl(automation, 'Fixes Automation section')
    const retry = automation.getByRole('button', { name: /^retry \d+$/i }).first()
    if (!(await retry.isVisible())) {
      // "Stopped" lives in the Automation disclosure (FixesPage), closed by default.
      await automation.locator('[aria-expanded="false"]').first().click()
    }
    await requireControl(retry, 'Retry stopped reports')
    await retry.click()
    await expectConfirmThenCancel(page, /^retry \d+ reports? stopped by/i)
  })

  test('#7 PromptLabPage switching the version in use asks first', async ({ page }) => {
    await page.goto(`${ADMIN_URL}/prompt-lab`, { waitUntil: 'domcontentloaded' })
    // "Activate" became "Switch to this" (fa7191972, #1173).
    const activate = page.getByRole('button', { name: 'Switch to this' }).first()
    await requireControl(activate, 'Switch prompt version')
    await activate.click()
    await expectConfirmThenCancel(page, /^switch .+ to .+\?$/i)
  })

  test('#8 Integrations tracker disconnect asks first', async ({ page }) => {
    // A connected Jira tracker, so its card offers Disconnect.
    await page.route(/\/v1\/admin\/integrations(\?.*)?$/, (route) =>
      fulfilJson(route, {
        ok: true,
        data: {
          integrations: [
            {
              id: '00000000-0000-4000-8000-0000000001a0',
              integration_type: 'jira',
              config: { baseUrl: 'https://example.atlassian.net', projectKey: 'E2E' },
              is_active: true,
              last_synced_at: null,
            },
          ],
        },
      }),
    )
    await page.goto(`${ADMIN_URL}/integrations/config`, { waitUntil: 'domcontentloaded' })
    // Integrations is a tile list; a tile opens that integration's settings (ConnectionGrid).
    const tile = page.getByRole('button', { name: /^Jira: .*Open its settings\.$/ })
    await requireControl(tile, 'Jira tile')
    await tile.click()
    const disconnect = page.getByRole('button', { name: 'Disconnect integration' }).first()
    await requireControl(disconnect, 'Tracker disconnect')
    await disconnect.click()
    await expectConfirmThenCancel(page, /^disconnect jira\?$/i)
  })

  test('#10 SettingsPage BYOK remove asks first', async ({ page }) => {
    await page.goto(`${ADMIN_URL}/settings?tab=byok`, { waitUntil: 'domcontentloaded' })
    const remove = page.getByRole('button', { name: /remove( old)? key|^remove /i }).first()
    await requireControl(remove, 'BYOK remove')
    await remove.click()
    await expectConfirmThenCancel(page, /^remove this /i)
  })

  test('#11 QaCoveragePage story delete asks first', async ({ page }) => {
    await page.goto(`${ADMIN_URL}/qa-coverage`, { waitUntil: 'domcontentloaded' })
    const card = page.locator('[id^="qa-story-"]').first()
    await requireControl(card, 'QA story card')
    // "Open <story>" is the card's full-size button under its content (QaCoveragePage); a
    // click on the middle lands on the content. Use it from the keyboard.
    const open = card.getByRole('button', { name: /^Open / }).first()
    await expect(open, 'QA story Open must exist so the confirm gate is asserted').toHaveCount(1)
    await open.focus()
    await page.keyboard.press('Enter')
    const deleteBtn = page.getByRole('button', { name: 'Delete story' })
    await requireControl(deleteBtn, 'Delete story')
    await deleteBtn.click()
    await expectConfirmThenCancel(page, /^delete /i)
  })
})
