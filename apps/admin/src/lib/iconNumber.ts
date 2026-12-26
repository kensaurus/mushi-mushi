/**
 * FILE: apps/admin/src/lib/iconNumber.ts
 * PURPOSE: The number on the installed app's icon (docs/execplans/console-on-the-phone.md, item 10).
 *          Shared by the page and the service worker, so it holds the two calls and no app code.
 *
 *          An iPhone shows it from iOS 16.4, once notices are allowed; Chrome and Edge on a computer show
 *          it too. Android has no such number: it shows its own dot while a notice waits.
 */

type Badged = { setAppBadge?: (n?: number) => Promise<void> }

export function showsIconNumber(): boolean {
  return typeof navigator !== 'undefined' && typeof (navigator as Badged).setAppBadge === 'function'
}

/** 0 takes it away. Without the permission, or outside an installed app, nothing happens. */
export function setIconNumber(n: number): void {
  if (!showsIconNumber()) return
  void (navigator as Badged).setAppBadge!(Math.max(0, Math.trunc(n))).catch(() => undefined)
}

const writes = new Set<() => void>()

/** Runs after each change that this app sent to the server. */
export function onWrote(listener: () => void): () => void {
  writes.add(listener)
  return () => {
    writes.delete(listener)
  }
}

export function wroteSomething(): void {
  for (const listener of writes) listener()
}
