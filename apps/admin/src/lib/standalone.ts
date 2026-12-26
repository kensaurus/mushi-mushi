/**
 * FILE: apps/admin/src/lib/standalone.ts
 * PURPOSE: Whether the console runs as an app from the home screen. On its own, so lib/supabase.ts can
 *          ask without importing lib/pwa.ts, which imports it back.
 */

/** The slice of `window` that standalone detection needs — injectable for tests. */
export interface StandaloneEnv {
  matchMedia: (query: string) => { matches: boolean }
  navigator?: { standalone?: boolean }
}

export function isStandalone(win: StandaloneEnv = window as unknown as StandaloneEnv): boolean {
  try {
    if (win.matchMedia('(display-mode: standalone)').matches) return true
    if (win.matchMedia('(display-mode: fullscreen)').matches) return true
  } catch {
    // matchMedia can throw in odd embedders
  }
  return win.navigator?.standalone === true
}
