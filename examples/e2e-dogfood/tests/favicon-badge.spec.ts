/**
 * favicon-badge.spec.ts
 *
 * Phase 2d — the favicon grows a notification pip when the current
 * `pageContext` reports `criticalCount > 0`. The pip is paper cream
 * (`--color-viz-lang-javascript`) on a sumi ring, drawn at the top-right of
 * the 32 px icon (lib/favicon.ts). It was red until the favicon became the
 * vermillion Field Kenji disc (9c0c7012c, #1101): red on red vanished.
 * We verify by:
 *
 *   1. Loading the admin UI (any route) and checking the default
 *      favicon href is the plain SVG.
 *   2. Stubbing `/v1/admin/reports` so the ReportsPage renders at
 *      least one `severity: 'critical'` row — the ReportsPage
 *      publisher forwards that count to `criticalCount`.
 *   3. Navigating to `/reports` and asserting the favicon href
 *      switches to a base64 PNG data URL whose pip centre is the
 *      pip token colour, and that pixel differs from the plain icon.
 */

import { test, expect } from './fixtures'
import {
  ADMIN_URL,
  CORS_HEADERS,
  handlePreflight,
  loginToAdmin,
  shouldSkipAdminUi,
} from './admin-polish.helpers'

test.describe('Favicon criticality badge', () => {
  test.beforeEach(({}, testInfo) => {
    const reason = shouldSkipAdminUi()
    if (reason) testInfo.skip(true, reason)
  })

  test('favicon gains a badge pip when criticalCount > 0', async ({ page }) => {
    // Stub the reports list so we control the critical count
    // independently of whatever state the dev DB happens to be in.
    await page.route(/\/v1\/admin\/reports(\?.*)?$/, async (route) => {
      if (await handlePreflight(route)) return
      if (route.request().method() !== 'GET') return route.continue()
      await route.fulfill({
        status: 200,
        headers: { ...CORS_HEADERS, 'content-type': 'application/json' },
        // `apiFetch` expects the `{ ok, data }` envelope — without it
        // `usePageData` treats the payload as a failed response.
        body: JSON.stringify({
          ok: true,
          data: {
            reports: [
              {
                id: 'rep-critical-001',
                project_id: 'e2e',
                description: 'E2E critical report for favicon badge test',
                severity: 'critical',
                status: 'new',
                category: 'bug',
                component: null,
                reporter_token_hash: 'e2e',
                created_at: new Date().toISOString(),
                classified_at: new Date().toISOString(),
              },
            ],
            total: 1,
            page: 0,
            pageSize: 50,
          },
        }),
      })
    })

    await loginToAdmin(page)

    // First, go somewhere neutral so we can verify the default favicon.
    await page.goto(`${ADMIN_URL}/health`)
    await page.waitForLoadState('domcontentloaded')
    const defaultHref = await page.evaluate(
      () => (document.querySelector('link[rel~="icon"]') as HTMLLinkElement | null)?.href ?? '',
    )
    // index.html cache-busts it (`/favicon.svg?v=…`).
    expect(defaultHref, 'default favicon is the SVG').toMatch(/\/favicon\.svg(\?[^/]*)?$/)

    await page.goto(`${ADMIN_URL}/reports`)
    // Wait for the badge hook to raster + swap the href to a PNG data URL.
    await page.waitForFunction(
      () => {
        const link = document.querySelector('link[rel~="icon"]') as HTMLLinkElement | null
        return !!link && /^data:image\/png;base64,/.test(link.href)
      },
      undefined,
      { timeout: 10_000 },
    )

    // Decode the PNG and read the pip's centre (lib/favicon.ts: 32 px canvas,
    // radius 6, centre at x = 32 - 6 - 1, y = 6 + 1), then compare it with the
    // token colour and with the same pixel of the plain icon.
    const pip = await page.evaluate(async () => {
      const load = async (src: string) => {
        const img = new Image()
        img.src = src
        await new Promise<void>((res, rej) => {
          img.onload = () => res()
          img.onerror = () => rej(new Error(`failed to decode ${src.slice(0, 40)}`))
        })
        return img
      }
      const pixel = (img: HTMLImageElement, x: number, y: number) => {
        const canvas = document.createElement('canvas')
        canvas.width = 32
        canvas.height = 32
        const ctx = canvas.getContext('2d')!
        ctx.drawImage(img, 0, 0, 32, 32)
        return Array.from(ctx.getImageData(x, y, 1, 1).data)
      }
      const link = document.querySelector('link[rel~="icon"]') as HTMLLinkElement
      const badged = pixel(await load(link.href), 25, 7)
      const plain = pixel(await load('/favicon.svg'), 25, 7)
      const token = getComputedStyle(document.documentElement).getPropertyValue('--color-viz-lang-javascript').trim()
      const probe = document.createElement('canvas').getContext('2d')!
      probe.fillStyle = token
      probe.fillRect(0, 0, 1, 1)
      const expected = Array.from(probe.getImageData(0, 0, 1, 1).data)
      return { badged, plain, expected, token }
    })
    expect(pip.token, '--color-viz-lang-javascript is defined').not.toBe('')
    const near = (a: number[], b: number[], tol: number) => a.slice(0, 3).every((v, i) => Math.abs(v - b[i]) <= tol)
    expect(near(pip.badged, pip.expected, 24), `pip centre ${pip.badged} is the pip colour ${pip.expected}`).toBe(true)
    expect(near(pip.badged, pip.plain, 24), 'the pip changes the icon at its centre').toBe(false)
  })
})
