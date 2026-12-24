/**
 * FILE: examples/e2e-dogfood/tests/connect-sdk-preview.spec.ts
 *
 * Connect › 1. Report button › "Customize the report button" must render the
 * SdkInstallCard live preview without an error boundary (a stale
 * @mushi-mushi/web prebundle import once broke it), and the mock trigger must
 * open the preview panel.
 *
 * Connect is three steps since ADR 0069 (2026-11-25); the widget preview and
 * its settings sit folded inside step 1 ("closed on setup").
 */

import { type Page } from '@playwright/test'
import { test, expect } from './fixtures'
import { ADMIN_URL, E2E_PROJECT_ID, seedConsoleSession, shouldSkipAdminUi } from './admin-polish.helpers'

async function openPreview(page: Page) {
  await page.goto(`${ADMIN_URL}/connect?project=${E2E_PROJECT_ID}#connect-sdk`, {
    waitUntil: 'domcontentloaded',
    timeout: 45_000,
  })
  const steps = page.getByTestId('connect-steps')
  await expect(steps).toBeVisible({ timeout: 20_000 })
  const step = steps.getByRole('button', { name: /^1\. Report button/ })
  if ((await step.getAttribute('aria-expanded')) !== 'true') await step.click()
  const customize = page.getByTestId('sdk-customize-toggle')
  await expect(customize).toBeVisible({ timeout: 15_000 })
  if ((await customize.getAttribute('aria-expanded')) !== 'true') await customize.click()
}

test.describe('Connect — SdkInstallCard live preview', () => {
  test.beforeEach(async ({ page }, testInfo) => {
    const reason = shouldSkipAdminUi()
    if (reason) testInfo.skip(true, reason)
    await seedConsoleSession(page)
  })

  test('renders widget preview without ErrorBoundary', async ({ page }) => {
    await openPreview(page)
    await expect(page.getByText('Something broke on this page.')).toHaveCount(0)
    await expect(page.getByLabel('Live preview of the issue-report widget in your app')).toBeVisible()
  })

  test('mock trigger toggles hub panel in preview', async ({ page }) => {
    await openPreview(page)
    const trigger = page.getByRole('button', {
      name: 'Mock bug-capture trigger button — click to preview panel',
    })
    await expect(trigger).toBeVisible({ timeout: 20_000 })
    await trigger.click()
    await expect(page.getByTestId('preview-panel')).toBeVisible()
    await expect(page.getByTestId('preview-send')).toBeVisible()
  })
})
