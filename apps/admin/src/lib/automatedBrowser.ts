/**
 * FILE: apps/admin/src/lib/automatedBrowser.ts
 * PURPOSE: Whether this console runs under browser automation (Playwright,
 *          Selenium, any WebDriver client sets navigator.webdriver). Mushi
 *          records who decided each fix PR (ADR 0124); a decision made by an
 *          automated console is an agent's, never counted as a person's.
 *          Sent only in the body of the requests that record a decision or a
 *          review view, never as a header (a header the API does not allow
 *          fails every request's preflight).
 *
 *          Since release 9 every such request also carries the raw signals
 *          (`automationSignals`), so the server can tell an agent's browser
 *          that hides navigator.webdriver (a headless user agent) from a
 *          person's, and record the conflict as unverified.
 */

function isAutomatedBrowser(): boolean {
  try {
    return typeof navigator !== 'undefined' && navigator.webdriver === true
  } catch {
    return false
  }
}

/** A user agent only automation sends (headless Chrome, a driver that names itself). */
function hasHeadlessUserAgent(): boolean {
  try {
    return typeof navigator !== 'undefined' && /HeadlessChrome|PhantomJS|Puppeteer|Playwright|Selenium|WebDriver/i.test(navigator.userAgent ?? '')
  } catch {
    return false
  }
}

/**
 * Spread into a request body: nothing from a plain browser (bodies stay as
 * they were); `automated: true` under navigator.webdriver; and the raw
 * signals whenever there is one to report, so the server decides (release 9).
 */
export function automationField(): { automated?: true; automationSignals?: { webdriver: boolean; headless: boolean } } {
  const webdriver = isAutomatedBrowser()
  const headless = hasHeadlessUserAgent()
  if (!webdriver && !headless) return {}
  return { ...(webdriver ? { automated: true as const } : {}), automationSignals: { webdriver, headless } }
}
