/**
 * FILE: apps/admin/src/lib/testerPickedApp.ts
 * PURPOSE: Keep the app a new tester picked ("Join to test") while they read
 *          the guide before joining: `/tester/learn?next=/tester/apps/<slug>`.
 */

const APP_PATH = /^\/tester\/apps\/[^/?#\\]+\/?$/

/** The guide's address, with the app at `pathname` when there is one. */
export function guidePathFrom(pathname: string): string {
  return APP_PATH.test(pathname) ? `/tester/learn?next=${encodeURIComponent(pathname)}` : '/tester/learn'
}

/** The picked app's address from the guide's query. Any other address is ignored. */
export function pickedAppPath(search: string): string | null {
  const next = new URLSearchParams(search).get('next')
  return next && APP_PATH.test(next) ? next : null
}
