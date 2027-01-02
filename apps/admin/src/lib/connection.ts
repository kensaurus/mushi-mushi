/**
 * FILE: apps/admin/src/lib/connection.ts
 * PURPOSE: What the open page shows from the phone because the server could not be reached, and who
 *          wants to read again once it can. usePageData enters each such read; OfflineBanner says it in
 *          one line with the age, and asks again.
 */
import { useSyncExternalStore } from 'react'

/** The browser says there is no network. `true` is no promise: a server can be out of reach with one. */
export function noNetwork(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false
}

/** What a read says without a network. Panels put it in their own sentence, so no full stop. */
export const NO_CONNECTION = 'No connection'

/** What any change says without a network. A decision never waits on the phone. */
export const NOT_SENT_PARTS = { title: `${NO_CONNECTION}.`, hint: 'This is not sent later by itself: try again when you are back online.' } as const
export const NOT_SENT = `${NOT_SENT_PARTS.title} ${NOT_SENT_PARTS.hint}`

/** What a change says when there is a network but the server gave no answer. */
export const NO_ANSWER = 'Could not reach Mushi Mushi. Check your connection and retry.'

/** Why a file did not get there, for uploads that go straight to the storage and not through apiFetch. */
export function uploadStopped(): string {
  return noNetwork() ? NOT_SENT : 'The upload stopped before it finished. Try again.'
}

const kept = new Map<string, number>()
const again = new Set<() => void>()
const listeners = new Set<() => void>()
let oldest: number | null = null

function changed(): void {
  const next = kept.size > 0 ? Math.min(...kept.values()) : null
  if (next === oldest) return
  oldest = next
  for (const listener of listeners) listener()
}

/** A read on the open page shows what was kept at `at`; null when it is current again or gone. */
export function showsKept(id: string, at: number | null): void {
  if (at === null) kept.delete(id)
  else kept.set(id, at)
  changed()
}

/** When the oldest thing on the open page was read, or null when nothing on it is from the phone. */
export function useKeptAt(): number | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => oldest,
    () => null,
  )
}

/** Runs when it is worth asking the server again. */
export function onAskAgain(ask: () => void): () => void {
  again.add(ask)
  return () => {
    again.delete(ask)
  }
}

export function askAgain(): void {
  for (const ask of [...again]) ask()
}

if (typeof window !== 'undefined') window.addEventListener('online', askAgain)
