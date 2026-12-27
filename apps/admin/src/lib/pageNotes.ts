/**
 * FILE: apps/admin/src/lib/pageNotes.ts
 * PURPOSE: Which pages' notes from Kenji this person has put away (components/guide/PageNote). Kept in
 *          this browser, per page: putting one away says nothing about a page you have not seen yet.
 */

import { useCallback, useSyncExternalStore } from 'react'
import { pageEntryFor, type NavRegistryEntry } from './navRegistry'

const KEY = 'mushi:page-notes-hidden'
const EVENT = 'mushi:page-notes-change'
const NONE: readonly string[] = Object.freeze([])

let cached: readonly string[] | null = null

function read(): readonly string[] {
  if (cached) return cached
  try {
    const saved: unknown = JSON.parse(window.localStorage.getItem(KEY) ?? '[]')
    cached = Array.isArray(saved) ? saved.filter((id): id is string => typeof id === 'string') : NONE
  } catch {
    cached = NONE
  }
  return cached
}

function subscribe(listener: () => void): () => void {
  const onStorage = (e: StorageEvent) => {
    if (e.key !== KEY) return
    cached = null
    listener()
  }
  window.addEventListener(EVENT, listener)
  window.addEventListener('storage', onStorage)
  return () => {
    window.removeEventListener(EVENT, listener)
    window.removeEventListener('storage', onStorage)
  }
}

/** Whether the note of this page is put away, and the switch for it. */
export function usePageNoteHidden(id: string | null): [boolean, (hidden: boolean) => void] {
  const hidden = useSyncExternalStore(subscribe, read, () => NONE)
  const set = useCallback(
    (next: boolean) => {
      if (!id) return
      const rest = read().filter((x) => x !== id)
      cached = next ? [...rest, id] : rest
      try {
        window.localStorage.setItem(KEY, JSON.stringify(cached))
      } catch {
        /* private mode: this tab keeps the choice */
      }
      window.dispatchEvent(new CustomEvent(EVENT))
    },
    [id],
  )
  return [id != null && hidden.includes(id), set]
}

/** @internal For tests: forget what was read. */
export function resetPageNotes(): void {
  cached = null
}

/** The page this address opens, when it has a note: a page of the menu, itself and not one thing in it. */
export function notedPage(pathname: string, search: string): NavRegistryEntry | null {
  const entry = pageEntryFor(pathname, search)
  // A super-admin page answers everyone else with a look-alike 404, so no note names it.
  if (!entry?.when || entry.superAdmin) return null
  return entry.path.split('?')[0] === pathname ? entry : null
}
