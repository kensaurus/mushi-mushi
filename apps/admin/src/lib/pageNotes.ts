/**
 * FILE: apps/admin/src/lib/pageNotes.ts
 * PURPOSE: Which pages' notes from Kenji this person has put away (components/guide/PageNote). Kept in
 *          this browser, per page: putting one away says nothing about a page you have not seen yet.
 */

import { createContext, useCallback, useContext, useSyncExternalStore } from 'react'
import { useLocation } from 'react-router-dom'
import { pageEntryFor, type NavRegistryEntry } from './navRegistry'
import { usePhone } from './phone'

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

/** True inside Layout, which draws the note over the page. A page on its own (a test, an embed) has none. */
export const PageNoteFrame = createContext(false)

/**
 * The pages where Kenji says what to do now, in large words (ADR 0167): their first view only. A page not named
 * here keeps the small note, however it is opened.
 */
const SPEAKS_FIRST: Readonly<Record<string, readonly string[]>> = {
  '/dashboard': ['view'],
  '/fixes': ['view'],
  '/portfolio': ['view', 'tab'],
}
const FIRST_VIEW: ReadonlySet<string> = new Set(['queue', 'all', 'apps'])

export function speaksFirst(pathname: string, search: string): boolean {
  const params = SPEAKS_FIRST[pathname]
  if (!params) return false
  const asked = new URLSearchParams(search)
  return params.every((p) => {
    const v = asked.get(p)
    // `/portfolio?view=apps` is Overview, `?tab=apps` is the first tab.
    return !v || (FIRST_VIEW.has(v) && !(p === 'view' && v === 'apps'))
  })
}

/**
 * Whether Kenji's large note stands over this page now. Only then may a page hand him its first task: put away, or
 * on a phone, the note is not there and the page says it itself.
 */
export function useKenjiSpeaks(): boolean {
  const framed = useContext(PageNoteFrame)
  const { pathname, search } = useLocation()
  const [hidden] = usePageNoteHidden(notedPage(pathname, search)?.id ?? null)
  const phone = usePhone()
  return framed && !hidden && !phone && speaksFirst(pathname, search)
}
