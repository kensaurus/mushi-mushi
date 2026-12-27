/**
 * FILE: apps/admin/src/lib/pageNotes.ts
 * PURPOSE: Which pages' notes from Kenji this person has put away (components/guide/PageNote). Kept in
 *          this browser, per page: putting one away says nothing about a page you have not seen yet.
 */

import { useCallback, useSyncExternalStore } from 'react'
import { useLocation } from 'react-router-dom'
import { NAV_REGISTRY, pageEntryFor, pathQueryMatches, type NavRegistryEntry } from './navRegistry'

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
  // A tab of a page (Timeline under Fixes, Storage under Team) has its own sentence. Without it every tab of All
  // apps said "All your apps side by side", also on the two that are about one app (walk of 2026-12-27).
  const tab = NAV_REGISTRY.find((e) => e.when && e.path.includes('?') && e.path.split('?')[0] === pathname && pathQueryMatches(e.path, search))
  const entry = tab ?? pageEntryFor(pathname, search)
  // A super-admin page answers everyone else with a look-alike 404, so no note names it.
  if (!entry?.when || entry.superAdmin) return null
  return entry.path.split('?')[0] === pathname ? entry : null
}

/** The registry's own sentence for this page: what it is for. */
export function usePagePurpose(): string | null {
  const { pathname, search } = useLocation()
  return notedPage(pathname, search)?.paletteDescription ?? null
}

/**
 * The pages that open with the drawn ground (ADR 0168; components/ground): their first view only. The picture says
 * what to do now, so no note stands over it. A page not named here keeps its note, however it is opened.
 */
const ON_GROUND: Readonly<Record<string, readonly string[]>> = {
  '/dashboard': ['view'],
  '/fixes': ['view'],
  '/portfolio': ['view', 'tab'],
}
const FIRST_VIEW: ReadonlySet<string> = new Set(['queue', 'all', 'apps'])

export function hasGround(pathname: string, search: string): boolean {
  const params = ON_GROUND[pathname]
  if (!params) return false
  const asked = new URLSearchParams(search)
  return params.every((p) => {
    const v = asked.get(p)
    // `/portfolio?view=apps` is Overview, `?tab=apps` is the first tab.
    return !v || (FIRST_VIEW.has(v) && !(p === 'view' && v === 'apps'))
  })
}
