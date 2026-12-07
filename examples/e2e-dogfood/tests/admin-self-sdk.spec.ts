/**
 * Admin console dogfoods @mushi-mushi/web via mushi-self.ts.
 * The bug launcher sits on the page you are on. Opening it records that
 * page's full URL and a screenshot of it. A modal hides the launcher until
 * the dialog is actually closed, even if the node stays mounted.
 */
import type { Page } from '@playwright/test'
import { test, expect } from './fixtures'
import { ADMIN_URL, mushiSelfConfigured, seedConsoleSession, shouldSkipAdminUi } from './admin-polish.helpers'

const PAGE_PATH = '/projects?tab=list'

function widgetHost(page: Page) {
  return page.evaluate(() => {
    const host = document.querySelector('#mushi-mushi-widget') as HTMLElement & { shadowRoot?: ShadowRoot }
    return !!host
  })
}

async function shadowHas(page: Page, selector: string): Promise<boolean> {
  return page.evaluate((sel) => {
    const host = document.querySelector('#mushi-mushi-widget') as HTMLElement & { shadowRoot?: ShadowRoot }
    return !!host?.shadowRoot?.querySelector(sel)
  }, selector)
}

async function shadowClick(page: Page, selector: string): Promise<void> {
  await page.evaluate((sel) => {
    const host = document.querySelector('#mushi-mushi-widget') as HTMLElement & { shadowRoot?: ShadowRoot }
    const el = host?.shadowRoot?.querySelector(sel) as HTMLElement | null
    el?.click()
  }, selector)
}

test.describe('Admin self-dogfood SDK', () => {
  test('the bug launcher is on the page, hides for an open dialog, and the report keeps that page @mushi-guard', async ({ page }, testInfo) => {
    const reason = shouldSkipAdminUi()
    if (reason) testInfo.skip(true, reason)
    if (!mushiSelfConfigured()) {
      testInfo.skip(true, 'VITE_MUSHI_SELF_PROJECT_ID and VITE_MUSHI_SELF_API_KEY are not set')
    }

    await seedConsoleSession(page)
    await page.goto(`${ADMIN_URL}${PAGE_PATH}`, { waitUntil: 'domcontentloaded' })

    const beta = page.getByRole('link', { name: 'Beta: send feedback' })
    await expect(beta).toBeVisible({ timeout: 20_000 })
    await expect(beta).toHaveAttribute('href', '/feedback')

    await expect.poll(() => widgetHost(page), { timeout: 20_000 }).toBe(true)
    await expect.poll(() => shadowHas(page, '.mushi-trigger')).toBe(true)
    expect(await shadowHas(page, '.mushi-banner')).toBe(false)

    await page.evaluate(() => {
      const dialog = document.createElement('div')
      dialog.setAttribute('role', 'dialog')
      dialog.setAttribute('aria-modal', 'true')
      dialog.id = 'mushi-guard-dialog'
      dialog.textContent = 'Open dialog'
      document.body.appendChild(dialog)
    })
    await expect.poll(() => shadowHas(page, '.mushi-trigger')).toBe(false)

    // Closed without unmounting, and aria-modal stays. The button comes back.
    await page.evaluate(() => {
      const dialog = document.getElementById('mushi-guard-dialog')
      if (dialog) dialog.hidden = true
    })
    await expect.poll(() => shadowHas(page, '.mushi-trigger')).toBe(true)
    await page.evaluate(() => document.getElementById('mushi-guard-dialog')?.remove())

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
        body: JSON.stringify({ ok: true, data: { reportId: '00000000-0000-4000-8000-0000000000aa' } }),
      })
    })

    await shadowClick(page, '.mushi-trigger')
    await expect.poll(() => shadowHas(page, '.mushi-panel.open')).toBe(true)
    await page.evaluate((text) => {
      const host = document.querySelector('#mushi-mushi-widget') as HTMLElement & { shadowRoot?: ShadowRoot }
      const field = host.shadowRoot?.querySelector('[data-role="description"]') as HTMLTextAreaElement | null
      if (!field) return
      field.value = text
      field.dispatchEvent(new Event('input', { bubbles: true }))
    }, 'The projects list is showing the wrong page.')
    await shadowClick(page, '[data-action="submit"]')
    await expect.poll(() => shadowHas(page, '[data-role="screenshot-review"]')).toBe(true)
    await shadowClick(page, '[data-action="submit"]')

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
    expect(page.url()).toBe(pageUrl)
  })
})
