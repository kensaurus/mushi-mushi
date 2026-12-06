/**
 * The console tells the server what it knows about its browser (release 9):
 * nothing from a plain browser, so request bodies stay as they were; the
 * declared flag under navigator.webdriver; and the raw signals whenever there
 * is one, including a headless user agent with navigator.webdriver hidden.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { automationField } from './automatedBrowser'

const original = { webdriver: Object.getOwnPropertyDescriptor(Navigator.prototype, 'webdriver'), ua: navigator.userAgent }
function browser(webdriver: boolean, userAgent: string) {
  Object.defineProperty(navigator, 'webdriver', { get: () => webdriver, configurable: true })
  Object.defineProperty(navigator, 'userAgent', { get: () => userAgent, configurable: true })
}
afterEach(() => {
  delete (navigator as unknown as Record<string, unknown>).webdriver
  delete (navigator as unknown as Record<string, unknown>).userAgent
  if (original.webdriver) Object.defineProperty(Navigator.prototype, 'webdriver', original.webdriver)
})

const CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36'
const HEADLESS = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/141.0.0.0 Safari/537.36'

describe('automationField', () => {
  it('a plain browser adds nothing to the body', () => {
    browser(false, CHROME)
    expect(automationField()).toEqual({})
  })

  it('navigator.webdriver declares automation and reports the signals', () => {
    browser(true, CHROME)
    expect(automationField()).toEqual({ automated: true, automationSignals: { webdriver: true, headless: false } })
  })

  it('a headless user agent with navigator.webdriver hidden still reports itself (the 2026-12-06 case)', () => {
    browser(false, HEADLESS)
    expect(automationField()).toEqual({ automationSignals: { webdriver: false, headless: true } })
  })
})
