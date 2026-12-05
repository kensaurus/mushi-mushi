/**
 * byok-no-flash.spec.ts
 *
 * Regression test for the "container refresh flash" that used to happen
 * after clicking Test connection in the BYOK panel. Phase 1 of the
 * UIUX polish migrated `usePageData` to stale-while-revalidate, which
 * means the panel should stay mounted across a `reload()` — including
 * the one fired right after a successful Test round-trip.
 *
 * The assertion is intentionally narrow: no element carrying the
 * `data-loading-skeleton` attribute may appear between the moment the
 * Test button is clicked and the moment the result chip renders. If the
 * SWR upgrade ever regresses, the panel will unmount and this test
 * catches it immediately.
 *
 * The panel lists the account's real keys (the key pool, GET
 * /v1/admin/byok/keys, read-only). The Test call is stubbed: a real test
 * reaches the provider, and a failed one takes the key out of rotation.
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

test.describe('BYOK no-flash revalidation', () => {
  test.beforeEach(({}, testInfo) => {
    const reason = shouldSkipAdminUi()
    if (reason) testInfo.skip(true, reason)
  })

  test('clicking Test on a key keeps the panel mounted', async ({ page }) => {
    // Stub both test routes (pool keys and legacy single keys) with a slow OK, so there is a
    // window in which a skeleton could appear if the panel regressed to a full reload.
    let testCalls = 0
    await page.route(/\/v1\/admin\/byok\/(keys\/[^/]+|[a-z_-]+)\/test$/, async (route) => {
      if (await handlePreflight(route)) return
      if (route.request().method() !== 'POST') return route.continue()
      testCalls += 1
      await new Promise((r) => setTimeout(r, 350))
      const legacy = !/\/keys\//.test(route.request().url())
      await route.fulfill({
        status: 200,
        headers: { ...CORS_HEADERS, 'content-type': 'application/json' },
        body: JSON.stringify({
          ok: true,
          data: legacy
            ? { status: 'ok', detail: 'ok', latencyMs: 412 }
            : { validation: { status: 'ok', detail: 'ok', latencyMs: 412 } },
        }),
      })
    })

    await loginToAdmin(page)
    await page.goto(`${ADMIN_URL}/settings?tab=byok`)
    await waitForNoSkeleton(page)

    // Count skeleton appearances from the click forward — we rely on
    // MutationObserver instead of polling so a brief mid-frame unmount
    // still gets counted.
    await page.evaluate(() => {
      ;(window as unknown as { __skelCount: number }).__skelCount = 0
      const mo = new MutationObserver((records) => {
        for (const r of records) {
          r.addedNodes.forEach((n) => {
            if (!(n instanceof Element)) return
            if (n.matches?.('[data-loading-skeleton], [data-skeleton]')) {
              ;(window as unknown as { __skelCount: number }).__skelCount++
            }
            if (n.querySelector?.('[data-loading-skeleton], [data-skeleton]')) {
              ;(window as unknown as { __skelCount: number }).__skelCount++
            }
          })
        }
      })
      mo.observe(document.body, { childList: true, subtree: true })
      ;(window as unknown as { __skelObserver: MutationObserver }).__skelObserver = mo
    })

    // Each key row has "Test" (aria-label "Test key <hint>"). The suite needs one saved key.
    const testButton = page.getByRole('button', { name: /^Test key /i }).first()
    await expect(testButton, 'a saved AI key must be listed so Test can be clicked').toBeVisible({ timeout: 10_000 })
    await testButton.click()

    // The result chip ("Anthropic (Claude) accepted the key (412 ms).") lands and stays.
    await expect(page.getByText(/accepted the key \(412 ms\)/i).first()).toBeVisible({ timeout: 5_000 })
    expect(testCalls, 'Test must go through the stubbed route').toBe(1)

    const skelCount = await page.evaluate(
      () => (window as unknown as { __skelCount: number }).__skelCount ?? 0,
    )
    expect(skelCount, 'no loading skeleton should appear after Test click').toBe(0)
  })

  // Focus retention: after the async Test completes, focus is back on the Test button for a
  // keyboard re-run. The button is disabled while it loads, so the browser drops focus to
  // <body>; ByokPanel.testKey puts it back (the restore was lost in the multi-key pool move,
  // 96dcef385, and restored with this spec).
  test('after Test, focus returns to the Test button', async ({ page }) => {
    await page.route(/\/v1\/admin\/byok\/(keys\/[^/]+|[a-z_-]+)\/test$/, async (route) => {
      if (await handlePreflight(route)) return
      if (route.request().method() !== 'POST') return route.continue()
      await new Promise((r) => setTimeout(r, 350))
      await route.fulfill({
        status: 200,
        headers: { ...CORS_HEADERS, 'content-type': 'application/json' },
        body: JSON.stringify({ ok: true, data: { validation: { status: 'ok', detail: 'ok', latencyMs: 412 } } }),
      })
    })
    await loginToAdmin(page)
    await page.goto(`${ADMIN_URL}/settings?tab=byok`)
    await waitForNoSkeleton(page)
    const testButton = page.getByRole('button', { name: /^Test key /i }).first()
    await expect(testButton).toBeVisible({ timeout: 10_000 })
    await testButton.click()
    await expect
      .poll(
        async () => page.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? ''),
        { timeout: 3_000, intervals: [50, 100, 200] },
      )
      .toMatch(/^Test key /)
  })
})
