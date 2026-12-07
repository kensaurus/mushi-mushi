/**
 * Admin console dogfoods @mushi-mushi/web via mushi-self.ts.
 * The bug launcher sits on the page you are on. Help & support stays a second
 * way in (the sidebar Beta chip). A modal hides the launcher until it closes.
 * The lime BetaBanner strip this spec used to look for was removed on 2026-10-20.
 */
import { test, expect } from './fixtures'
import { ADMIN_URL, seedConsoleSession, shouldSkipAdminUi } from './admin-polish.helpers'

async function adminHasMushiWidget(page: import('@playwright/test').Page): Promise<boolean> {
  return page.evaluate(() => !!document.querySelector('#mushi-mushi-widget'))
}

async function shadowHasTrigger(page: import('@playwright/test').Page): Promise<boolean> {
  return page.evaluate(() => {
    const host = document.querySelector('#mushi-mushi-widget') as HTMLElement & {
      shadowRoot?: ShadowRoot
    }
    return !!host?.shadowRoot?.querySelector('.mushi-trigger')
  })
}

async function shadowHasBanner(page: import('@playwright/test').Page): Promise<boolean> {
  return page.evaluate(() => {
    const host = document.querySelector('#mushi-mushi-widget') as HTMLElement & {
      shadowRoot?: ShadowRoot
    }
    return !!host?.shadowRoot?.querySelector('.mushi-banner')
  })
}

test.describe('Admin self-dogfood SDK', () => {
  test('the bug launcher is on the page and hides while a dialog is open @mushi-guard', async ({ page }, testInfo) => {
    const reason = shouldSkipAdminUi()
    if (reason) testInfo.skip(true, reason)
    await seedConsoleSession(page)
    await page.goto(`${ADMIN_URL}/projects?tab=list`, { waitUntil: 'domcontentloaded' })

    const beta = page.getByRole('link', { name: 'Beta: send feedback' })
    await expect(beta).toBeVisible({ timeout: 20_000 })
    await expect(beta).toHaveAttribute('href', '/feedback')

    // Wait for either widget mount or settle without SDK (env vars absent in CI).
    await page.waitForTimeout(3000)

    const mounted = await adminHasMushiWidget(page)
    test.skip(!mounted, 'VITE_MUSHI_SELF_* not configured — SDK not mounted')

    expect(await shadowHasTrigger(page)).toBe(true)
    expect(await shadowHasBanner(page)).toBe(false)

    await page.evaluate(() => {
      const dialog = document.createElement('div')
      dialog.setAttribute('role', 'dialog')
      dialog.setAttribute('aria-modal', 'true')
      dialog.id = 'mushi-guard-dialog'
      document.body.appendChild(dialog)
    })
    await expect.poll(() => shadowHasTrigger(page)).toBe(false)

    await page.evaluate(() => document.getElementById('mushi-guard-dialog')?.remove())
    await expect.poll(() => shadowHasTrigger(page)).toBe(true)
  })
})
