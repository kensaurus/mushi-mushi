/**
 * Theme switch: the account menu's Theme control (DisplayPreferences) flips
 * the console between light and dark and remembers the choice.
 *
 * The theme moved from a sidebar toggle into the account menu, and is applied
 * as `data-theme` on <html> (lib/useTheme.ts), not a `dark` class. Light is
 * the default (owner, 2026-11-17).
 */
import { type Page } from '@playwright/test'
import { test, expect } from './fixtures'
import { ADMIN_URL, seedConsoleSession, shouldSkipAdminUi } from './admin-polish.helpers'

const THEME_KEY = 'mushi:theme:v1'

async function openThemeControl(page: Page) {
  await page.getByRole('button', { name: /account, display and sign out/i }).click()
  const menu = page.getByRole('menu', { name: 'Account and display' })
  await expect(menu).toBeVisible()
  return menu.getByRole('radiogroup', { name: 'Theme' })
}

const htmlTheme = (page: Page) => page.evaluate(() => document.documentElement.getAttribute('data-theme'))

test.describe('Theme switch', () => {
  test.beforeEach(async ({ page }, testInfo) => {
    const reason = shouldSkipAdminUi()
    if (reason) testInfo.skip(true, reason)
    await seedConsoleSession(page, { extra: { [THEME_KEY]: 'light' } })
    await page.goto(`${ADMIN_URL}/dashboard`, { waitUntil: 'domcontentloaded' })
    await expect(page.getByRole('navigation', { name: 'Main navigation' })).toBeVisible({ timeout: 20_000 })
  })

  test('Dark and Light in the account menu flip data-theme and persist', async ({ page }) => {
    expect(await htmlTheme(page)).toBe('light')

    let theme = await openThemeControl(page)
    await theme.getByRole('radio', { name: 'Dark' }).click()
    await expect.poll(() => htmlTheme(page)).toBe('dark')
    await expect(theme.getByRole('radio', { name: 'Dark' })).toBeChecked()
    expect(await page.evaluate((k) => localStorage.getItem(k), THEME_KEY)).toBe('dark')

    await page.keyboard.press('Escape')
    theme = await openThemeControl(page)
    await theme.getByRole('radio', { name: 'Light' }).click()
    await expect.poll(() => htmlTheme(page)).toBe('light')
    expect(await page.evaluate((k) => localStorage.getItem(k), THEME_KEY)).toBe('light')
  })
})
