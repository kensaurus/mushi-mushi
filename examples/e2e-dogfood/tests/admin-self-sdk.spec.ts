/**
 * FILE: examples/e2e-dogfood/tests/admin-self-sdk.spec.ts
 * PURPOSE: Verify the live admin console's page-level self-reporting widget.
 *
 * OVERVIEW:
 * - Checks the Help and support link independently of SDK configuration.
 * - Requires the bug launcher to be visible and interactable on Projects.
 * - Verifies mounted modal transitions hide and restore the launcher.
 * - Confirms report context contains the Projects URL and visual marker.
 *
 * DEPENDENCIES:
 * - Playwright drives the configured admin console in Chromium.
 * - Admin helpers seed a signed-in console session.
 * - The console's `mushi-self.ts` integration mounts the web SDK widget.
 *
 * USAGE:
 * - Runs in the e2e-dogfood Playwright suite against `MUSHI_ADMIN_URL`.
 * - The launcher test skips when the console under test has no self-reporting config. The hosted
 *   console always has it; another build says so with the same VITE_MUSHI_SELF_* names. When it is
 *   configured, a widget that does not mount fails the test.
 *
 * TECHNICAL DETAILS:
 * - Playwright locators pierce the widget's open shadow root.
 * - A unique magenta page marker is detected in the captured image pixels.
 * - Report ingest is intercepted after capture to avoid writing test data.
 *
 * NOTES:
 * - Launcher clicks are actionability-checked and never forced.
 * - The Help link remains covered when self-reporting is not configured.
 */
import type { Page } from '@playwright/test'
import { test, expect } from './fixtures'
import { ADMIN_URL, seedConsoleSession, shouldSkipAdminUi } from './admin-polish.helpers'

const PAGE_PATH = '/projects?tab=list'
const CAPTURE_MARKER_ID = 'projects-capture-marker'
const SELF_REPORTING =
  new URL(ADMIN_URL).hostname === 'mushi.kensaur.us' ||
  Boolean(process.env.VITE_MUSHI_SELF_PROJECT_ID && process.env.VITE_MUSHI_SELF_API_KEY)

function widgetPart(page: Page, selector: string) {
  return page.locator('#mushi-mushi-widget').locator(selector)
}

async function screenshotContainsMarker(page: Page, dataUrl: string): Promise<boolean> {
  return page.evaluate(
    async ({ imageUrl }) => {
      const image = new Image()
      image.src = imageUrl
      await image.decode()
      const canvas = document.createElement('canvas')
      canvas.width = image.naturalWidth
      canvas.height = image.naturalHeight
      const context = canvas.getContext('2d')
      if (!context) return false
      context.drawImage(image, 0, 0)
      const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data
      let markerPixels = 0
      for (let index = 0; index < pixels.length; index += 4) {
        if (pixels[index] > 240 && pixels[index + 1] < 20 && pixels[index + 2] > 240) {
          markerPixels += 1
          if (markerPixels >= 100) return true
        }
      }
      return false
    },
    { imageUrl: dataUrl },
  )
}

test.describe('Admin self-dogfood SDK', () => {
  test('the Help and support link opens the feedback page', async ({ page }, testInfo) => {
    const reason = shouldSkipAdminUi()
    if (reason) testInfo.skip(true, reason)

    await seedConsoleSession(page)
    await page.goto(`${ADMIN_URL}${PAGE_PATH}`, { waitUntil: 'domcontentloaded' })

    const beta = page.getByRole('link', { name: 'Beta: send feedback' })
    await expect(beta).toBeVisible({ timeout: 20_000 })
    await expect(beta).toHaveAttribute('href', '/feedback')
  })

  test('the bug launcher is on the page, hides for an open dialog, and the report keeps that page @mushi-guard', async ({
    page,
  }, testInfo) => {
    const reason = shouldSkipAdminUi()
    if (reason) testInfo.skip(true, reason)
    testInfo.skip(!SELF_REPORTING, 'VITE_MUSHI_SELF_* is not set for this console build')

    await seedConsoleSession(page)
    await page.goto(`${ADMIN_URL}${PAGE_PATH}`, { waitUntil: 'domcontentloaded' })

    const launcher = widgetPart(page, '.mushi-trigger')
    await expect(launcher).toBeVisible({ timeout: 20_000 })
    await expect(widgetPart(page, '.mushi-banner')).toHaveCount(0)

    await page.evaluate(() => {
      const style = document.createElement('style')
      style.id = 'mushi-guard-transition-style'
      style.textContent =
        '#mushi-guard-dialog { visibility: visible; transition: visibility 100ms linear; } ' +
        '#mushi-guard-dialog.closing { visibility: hidden; }'
      document.head.appendChild(style)
      const dialog = document.createElement('div')
      dialog.setAttribute('role', 'dialog')
      dialog.setAttribute('aria-modal', 'true')
      dialog.id = 'mushi-guard-dialog'
      dialog.textContent = 'Open dialog'
      document.body.appendChild(dialog)
    })
    await expect(launcher).toBeHidden()

    // The visibility transition finishes after the class mutation. The dialog
    // remains mounted with aria-modal set, and the launcher comes back.
    await page.evaluate(() => {
      const dialog = document.getElementById('mushi-guard-dialog')
      dialog?.classList.add('closing')
    })
    await expect(launcher).toBeVisible()
    await expect(page.locator('#mushi-guard-dialog')).toHaveCount(1)
    await page.evaluate((markerId) => {
      document.getElementById('mushi-guard-dialog')?.remove()
      document.getElementById('mushi-guard-transition-style')?.remove()
      const marker = document.createElement('div')
      marker.id = markerId
      marker.textContent = 'Projects capture marker'
      Object.assign(marker.style, {
        position: 'fixed',
        top: '80px',
        left: '24px',
        width: '48px',
        height: '48px',
        background: 'rgb(255, 0, 255)',
        color: 'rgb(255, 0, 255)',
        zIndex: '2147483000',
      })
      document.body.appendChild(marker)
    }, CAPTURE_MARKER_ID)
    await expect(page.locator(`#${CAPTURE_MARKER_ID}`)).toBeVisible()

    const pageUrl = page.url()
    expect(pageUrl).toContain(PAGE_PATH)
    expect(new URL(pageUrl).pathname).not.toBe('/feedback')

    const posted = page.waitForRequest(
      (req) => req.method() === 'POST' && req.url().includes('/v1/reports'),
      { timeout: 30_000 },
    )
    await page.route('**/v1/reports', async (route) => {
      if (route.request().method() !== 'POST') {
        await route.continue()
        return
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          data: { reportId: '00000000-0000-4000-8000-0000000000aa' },
        }),
      })
    })

    await launcher.click()
    await expect(widgetPart(page, '.mushi-panel.open')).toBeVisible()
    await widgetPart(page, '[data-role="description"]').fill(
      'The projects list is showing the wrong page.',
    )
    await widgetPart(page, '[data-action="submit"]').click()
    await expect(widgetPart(page, '[data-role="screenshot-review"]')).toBeVisible()
    await widgetPart(page, '[data-action="submit"]').click()

    const request = await posted
    const report = request.postDataJSON() as {
      environment?: { url?: string; route?: string }
      screenshotDataUrl?: string
    }
    expect(report.environment?.url).toBe(pageUrl)
    expect(report.environment?.url).toContain('tab=list')
    expect(report.environment?.route).toBe('/projects')
    expect(report.screenshotDataUrl).toMatch(/^data:image\//)
    expect((report.screenshotDataUrl ?? '').length).toBeGreaterThan(1000)
    expect(await screenshotContainsMarker(page, report.screenshotDataUrl ?? '')).toBe(true)
    expect(page.url()).toBe(pageUrl)
  })
})
