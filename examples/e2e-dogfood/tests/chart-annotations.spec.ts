/**
 * chart-annotations.spec.ts
 *
 * Wave T.5.8b regression test for the `<ChartAnnotations>` overlay. It sits
 * on the Judge page's weekly score trend (/judge?tab=trend); the dashboard
 * chart it also used to annotate is gone (94c0ed36d). We stub
 * `/v1/admin/judge-scores` in the server's own shape (`week_start`,
 * routes/judge.ts) and `/v1/admin/chart-events` with a known event set, and
 * assert:
 *   - the overlay renders a dot per event within the window, including the
 *     events of the week that is still running (the newest week_start is a
 *     Monday before NOW, as live; on 2026-12-05 every event fell after it and
 *     nothing drew)
 *   - the page asked for deploys and key changes, bounded by the chart's
 *     window (from/to)
 */

import { test, expect } from './fixtures'
import {
  ADMIN_URL,
  CORS_HEADERS,
  handlePreflight,
  loginToAdmin,
  shouldSkipAdminUi,
  waitForNoSkeleton,
} from './admin-polish.helpers'

const NOW = new Date('2026-04-23T12:00:00Z').getTime()

function iso(offsetDays: number): string {
  return new Date(NOW - offsetDays * 86_400_000).toISOString()
}

test.describe('ChartAnnotations overlay', () => {
  test.beforeEach(({}, testInfo) => {
    const reason = shouldSkipAdminUi()
    if (reason) testInfo.skip(true, reason)
  })

  test('renders dots and respects kinds filter', async ({ page }) => {
    const requests: string[] = []
    await page.route(/\/v1\/admin\/chart-events(\?.*)?$/, async (route) => {
      if (await handlePreflight(route)) return
      requests.push(route.request().url())
      await route.fulfill({
        status: 200,
        headers: { ...CORS_HEADERS, 'content-type': 'application/json' },
        body: JSON.stringify({
          ok: true,
          data: {
            events: [
              { occurred_at: iso(1), kind: 'deploy', label: 'Deploy · abc1234', href: 'https://example.com/pr/1', project_id: null },
              { occurred_at: iso(2), kind: 'cron', label: 'Cron · judge-batch · error', href: null, project_id: null },
              { occurred_at: iso(5), kind: 'byok', label: 'BYOK · anthropic · rotated', href: null, project_id: null },
            ],
          },
        }),
      })
    })

    // Twelve weeks of grades, newest first, as GET /v1/admin/judge-scores returns them: each
    // week_start is a Monday, the newest 3 days before NOW (a Thursday), so iso(1) and iso(2)
    // land inside the running week.
    await page.route(/\/v1\/admin\/judge-scores(\?.*)?$/, async (route) => {
      if (await handlePreflight(route)) return
      await route.fulfill({
        status: 200,
        headers: { ...CORS_HEADERS, 'content-type': 'application/json' },
        body: JSON.stringify({
          ok: true,
          data: {
            weeks: Array.from({ length: 12 }, (_, i) => ({
              week_start: iso(3 + i * 7).slice(0, 10),
              avg_score: 0.6 + (i % 4) * 0.05,
              avg_accuracy: 0.7,
              avg_severity: 0.6,
              avg_component: 0.6,
              avg_repro: 0.5,
              eval_count: 10 + i,
            })),
          },
        }),
      })
    })

    await loginToAdmin(page)
    await page.goto(`${ADMIN_URL}/judge?tab=trend`)
    await waitForNoSkeleton(page)

    // Overlay renders — at least one testid group lands on the page.
    const overlay = page.getByTestId('chart-annotations').first()
    await expect(overlay).toBeVisible({ timeout: 5_000 })

    // At least the three stubbed dots exist across overlays.
    const dots = page.locator('[data-testid="chart-annotations"] [data-kind]')
    expect(await dots.count()).toBeGreaterThanOrEqual(3)

    // Request spy: deploys and key changes, inside the chart's window.
    const asked = requests.map((u) => new URL(u).searchParams)
    expect(
      asked.some((q) => q.get('kinds') === 'deploy,byok' && q.get('from') !== null && q.get('to') !== null),
    ).toBe(true)
  })
})
