/**
 * FILE: apps/admin/src/lib/onDevice.ts
 * PURPOSE: What the installed app keeps on the phone for when there is no connection: the last lists
 *          and the bugs that were opened (keptReads.ts), and reports that wait to be sent
 *          (waitingReports.ts). Only the app from the home screen keeps anything; a browser tab may be
 *          on a computer that others use.
 *
 *          Signing out removes all of it, with a picture that was shared but not sent, and ends the notices
 *          to this device and clears the number on its icon. A write that was under way when that happened is taken back.
 */
import { setIconNumber } from './iconNumber'
import { SHARE_CACHE } from './sharedFile'
import { isStandalone } from './standalone'

export const KEPT_CACHE = 'mushi-kept'
export const WAITING_CACHE = 'mushi-waiting'

export function keepsOnDevice(): boolean {
  return typeof window !== 'undefined' && 'caches' in window && isStandalone()
}

/** How often each store was removed: a write that began before a removal is taken back. */
const removals = new Map<string, number>()
const listeners = new Set<() => void>()

/** Called after everything was removed. */
export function onWiped(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

async function remove(names: readonly string[]): Promise<void> {
  for (const name of names) removals.set(name, (removals.get(name) ?? 0) + 1)
  if (typeof window === 'undefined' || !('caches' in window)) return
  await Promise.all(names.map((name) => window.caches.delete(name).catch(() => false)))
}

const NOTICES_END_WITHIN_MS = 2_000

/**
 * A notice names a bug, so a signed-out device gets none. Ended in the browser itself, which works without the
 * server: the next notice comes back as undeliverable, and the server then removes the device.
 */
async function endNotices(): Promise<void> {
  setIconNumber(0)
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return
  const end = async () => {
    const registration = await navigator.serviceWorker.getRegistration()
    const subscription = await registration?.pushManager?.getSubscription()
    await subscription?.unsubscribe()
  }
  await Promise.race([end().catch(() => undefined), new Promise((resolve) => setTimeout(resolve, NOTICES_END_WITHIN_MS))])
}

/**
 * Signing out: nothing of this person stays on the phone. `keepShared` is for a start without a session:
 * a picture that was shared just now waits for the sign-in. The server's address (serverChoice.ts) stays: it says
 * nothing about a person, and the sign-in page needs it.
 */
export async function wipeDevice(opts: { keepShared?: boolean } = {}): Promise<void> {
  await Promise.all([remove(opts.keepShared ? [KEPT_CACHE, WAITING_CACHE] : [KEPT_CACHE, WAITING_CACHE, SHARE_CACHE]), endNotices()])
  for (const listener of listeners) listener()
}

/** Another person signed in, or access changed: what was read is not theirs. Their waiting reports stay. */
export async function dropKept(): Promise<void> {
  await remove([KEPT_CACHE])
}

/** Writes `response` under `key`, unless everything was removed meanwhile. */
export async function putOnDevice(name: string, key: string, response: Response): Promise<boolean> {
  const before = removals.get(name)
  const cache = await window.caches.open(name)
  if (removals.get(name) === before) await cache.put(key, response)
  if (removals.get(name) === before) return true
  await window.caches.delete(name)
  return false
}
