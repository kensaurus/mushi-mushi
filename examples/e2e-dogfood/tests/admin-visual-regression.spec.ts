/**
 * FILE: examples/e2e-dogfood/tests/admin-visual-regression.spec.ts
 * PURPOSE: Light/dark visual regression snapshots for high-traffic admin routes
 *          after the UI/UX unification pass (HelpBanner, hero chrome, Connect layout).
 *
 * Opt-in (MUSHI_VISUAL_BASELINES=1). No baseline was ever committed, so every
 * run only wrote "actual" files and failed. Baselines cannot be taken from the
 * live console: the repo is public and the pages show real projects, and live
 * counts change daily. They need a seeded local stack; until then this spec
 * does not run in the nightly live-console job.
 */

import { test, expect } from './fixtures'
import { ADMIN_URL, seedConsoleSession, shouldSkipAdminUi } from './admin-polish.helpers'

const ROUTES = [
  // Start-here cluster (UI unification reference). /overview and /activity are Apps views now.
  '/portfolio',
  '/portfolio?view=users',
  '/dashboard',
  '/connect',
  '/feedback',
  '/feature-board',
  // High-traffic follow-ons
  '/reports',
  '/onboarding',
  '/explore',
  '/settings',
  '/health',
  '/qa-coverage',
  '/team?view=billing',
  '/fixes',
] as const

async function setTheme(page: import('@playwright/test').Page, theme: 'light' | 'dark') {
  await page.evaluate((t) => {
    document.documentElement.dataset.theme = t
    window.localStorage.setItem('mushi:theme:v1', t)
  }, theme)
}

test.describe('Admin visual regression — top routes', () => {
  test.beforeEach(async ({ page }, testInfo) => {
    if (!process.env.MUSHI_VISUAL_BASELINES) {
      testInfo.skip(true, 'Opt-in: set MUSHI_VISUAL_BASELINES=1 against a seeded stack (see the file header)')
    }
    const reason = shouldSkipAdminUi()
    if (reason) testInfo.skip(true, reason)
    await seedConsoleSession(page)
  })

  for (const route of ROUTES) {
    for (const theme of ['light', 'dark'] as const) {
      test(`${route} — ${theme}`, async ({ page }) => {
        await page.goto(`${ADMIN_URL}${route}`, { waitUntil: 'domcontentloaded' })
        await page.waitForTimeout(2500)
        await setTheme(page, theme)
        await page.waitForTimeout(500)
        await expect(page.locator('[data-portal="admin"], main, body')).toBeVisible()
        await expect(page).toHaveScreenshot(`${route.replace(/[/?=]/g, '-')}-${theme}.png`, {
          fullPage: false,
          maxDiffPixelRatio: 0.02,
        })
      })
    }
  }
})
