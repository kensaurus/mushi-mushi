/**
 * FILE: apps/admin/src/lib/automatedBrowser.ts
 * PURPOSE: Whether this console runs under browser automation (Playwright,
 *          Selenium, any WebDriver client sets navigator.webdriver). Mushi
 *          records who decided each fix PR (ADR 0124); a decision made by an
 *          automated console is an agent's, never counted as a person's.
 *          Sent only in the body of the requests that record a decision or a
 *          review view, never as a header (a header the API does not allow
 *          fails every request's preflight).
 */

export function isAutomatedBrowser(): boolean {
  try {
    return typeof navigator !== 'undefined' && navigator.webdriver === true
  } catch {
    return false
  }
}

/** `{ automated: true }` under automation, nothing otherwise: spread into a request body. */
export function automationField(): { automated?: true } {
  return isAutomatedBrowser() ? { automated: true } : {}
}
