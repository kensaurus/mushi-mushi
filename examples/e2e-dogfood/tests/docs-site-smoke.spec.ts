/**
 * FILE: examples/e2e-dogfood/tests/docs-site-smoke.spec.ts
 * PURPOSE: Smoke-test public docs surfaces after UX unification work.
 */

import { test, expect } from './fixtures'

const DOCS_URL = (process.env.MUSHI_DOCS_URL ?? 'http://127.0.0.1:3001').replace(/\/$/, '')

const ROUTES = [
  { path: '/', heading: /why it broke/i },
  // Renamed "Connect your AI code editor" (apps/docs/app/connect/page.tsx).
  { path: '/connect', heading: /Connect your AI (code editor|client)/i },
  { path: '/quickstart', heading: /Quickstart/i },
  { path: '/quickstart/incident-loop', heading: /incident loop/i },
  { path: '/migrations', heading: /Migration/i },
  { path: '/sdks/skills', heading: /Agent skills/i },
] as const

for (const { path, heading } of ROUTES) {
  test(`docs ${path} renders without error boundary`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 })
    await page.goto(`${DOCS_URL}${path}`, { waitUntil: 'domcontentloaded', timeout: 45_000 })
    await expect(page.getByText('Application error')).toHaveCount(0)
    await expect(page.getByRole('heading', { name: heading }).first()).toBeVisible({ timeout: 20_000 })
  })
}

test.describe('docs responsive smoke', () => {
  for (const width of [390, 1024] as const) {
    test(`home readable at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 844 })
      await page.goto(`${DOCS_URL}/`, { waitUntil: 'domcontentloaded', timeout: 45_000 })
      // The one-job landing (#841, 235a9725f) replaced the "Where to start" grid with the
      // hero's fact list (CinematicEditorialHero.tsx, aria-label "What it takes").
      await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible()
      await expect(page.getByRole('list', { name: 'What it takes' })).toBeVisible()
      // Nothing wider than the viewport (the readable-at-width check).
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
      expect(overflow, 'horizontal overflow (px)').toBeLessThanOrEqual(1)
    })
  }
})
