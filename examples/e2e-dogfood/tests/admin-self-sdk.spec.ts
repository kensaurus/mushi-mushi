/**
 * Admin console dogfoods @mushi-mushi/web via mushi-self.ts.
 * The visible entry point is the sidebar "Beta" chip, which opens Help & support
 * ("Report a bug"); the SDK launcher stays hidden (no FAB, no second banner).
 * The lime BetaBanner strip this spec used to look for was removed on 2026-10-20
 * (6f772b5ea, console audit; lib/mushi-self.ts "Launcher policy").
 */
import { test, expect } from '@playwright/test'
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
  test('Beta chip leads to Help & support and the SDK renders no FAB or duplicate banner', async ({ page }, testInfo) => {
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

    expect(await shadowHasTrigger(page)).toBe(false)
    expect(await shadowHasBanner(page)).toBe(false)
  })
})
