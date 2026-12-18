/**
 * FILE: apps/admin/src/lib/sidebarPages.ts
 * PURPOSE: "Choose sidebar pages" (ADR 0148; it was Labs, lib/labs.ts). Some pages outside the core
 *          bug → diagnosis → fix loop can be hidden from the sidebar. A switch decides only whether
 *          the page is listed under its parent (Bugs › Reporters › Tester rewards, …): the page
 *          never moves to another group, and it always opens by URL, from ⌘K and from in-page links.
 *
 *          Where a page sits, its name and its description are the registry's (navRegistry.ts
 *          `navGroup`), so this list and the sidebar cannot disagree. Every optional page is shown
 *          by default except the two with no use (housekeeping 2026-12-06): Voice reports and
 *          Improvement runs.
 *
 *          The choice follows the signed-in account (user metadata `mushi_sidebar_pages`), cached
 *          in this browser. Only choices that differ from a page's default are kept, so a page made
 *          optional later gets its default.
 *
 * MIGRATION: the old Labs list (`mushi:labs` here, `mushi_labs` on the account) was the pages "kept
 *          in the sidebar". All of them are shown by default now, so an old pin only matters for a
 *          page hidden by default: it becomes "shown". Nothing is hidden by the migration. Once the
 *          new key exists the old one is never read again, so a stale tab that still writes
 *          `mushi_labs` cannot undo a choice.
 */

import { useCallback, useSyncExternalStore } from 'react'

export interface OptionalPage {
  /** Stable id; the old Labs ids, so saved choices carry over. */
  id: string
  path: string
  /** Hidden until the person shows it (no use in 60+ days, housekeeping 2026-12-06). */
  defaultHidden?: boolean
}

/** Optional pages, by id. Each path must be a sidebar page under a parent (sidebarTree.test.ts). */
export const OPTIONAL_PAGES: readonly OptionalPage[] = [
  { id: 'ops', path: '/ops' },
  { id: 'bug-clusters', path: '/graph' },
  { id: 'voice-reports', path: '/voice', defaultHidden: true },
  { id: 'reporter-updates', path: '/notifications' },
  { id: 'tester-rewards', path: '/rewards' },
  { id: 'spam-abuse', path: '/anti-gaming' },
  { id: 'code-map', path: '/explore' },
  { id: 'releases', path: '/releases' },
  { id: 'research', path: '/research' },
  { id: 'ux-runs', path: '/ux-runs' },
  { id: 'improvement-runs', path: '/iterate', defaultHidden: true },
  { id: 'journey-optimizer', path: '/journeys' },
]

const BY_ID: ReadonlyMap<string, OptionalPage> = new Map(OPTIONAL_PAGES.map((p) => [p.id, p] as const))

/** A page's own choice: true = shown, false = hidden. Only choices that differ from the default. */
export type SidebarChoices = Readonly<Record<string, boolean>>

const STORAGE_KEY = 'mushi:sidebar-pages'
const LEGACY_STORAGE_KEY = 'mushi:labs'
const EVENT = 'mushi:sidebar-pages-change'
const ACCOUNT_KEY = 'mushi_sidebar_pages'
const LEGACY_ACCOUNT_KEY = 'mushi_labs'

const EMPTY: SidebarChoices = Object.freeze({})

function defaultShown(id: string): boolean {
  return !BY_ID.get(id)?.defaultHidden
}

/** Keep known ids whose choice differs from the default. */
function normalize(value: unknown): SidebarChoices {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return EMPTY
  const out: Record<string, boolean> = {}
  for (const [id, shown] of Object.entries(value as Record<string, unknown>)) {
    if (typeof shown !== 'boolean' || !BY_ID.has(id)) continue
    if (shown !== defaultShown(id)) out[id] = shown
  }
  return Object.keys(out).length === 0 ? EMPTY : out
}

/** The old Labs list → choices: a pin shows a page hidden by default; nothing else changes. */
function fromLegacyPins(value: unknown): SidebarChoices {
  if (!Array.isArray(value)) return EMPTY
  const out: Record<string, boolean> = {}
  for (const id of value) if (typeof id === 'string' && BY_ID.has(id) && !defaultShown(id)) out[id] = true
  return Object.keys(out).length === 0 ? EMPTY : out
}

let cached: SidebarChoices | null = null

function readStorage(key: string): unknown {
  try {
    const raw = typeof window === 'undefined' ? null : window.localStorage.getItem(key)
    return raw ? (JSON.parse(raw) as unknown) : null
  } catch {
    return null
  }
}

function read(): SidebarChoices {
  if (cached) return cached
  const stored = readStorage(STORAGE_KEY)
  if (stored != null) {
    cached = normalize(stored)
    return cached
  }
  // First read on this browser since ADR 0148: carry the old Labs pins over once.
  const legacy = readStorage(LEGACY_STORAGE_KEY)
  cached = fromLegacyPins(legacy)
  // Saved without an event: read() runs during render (useSyncExternalStore).
  if (legacy != null) write(cached, false)
  return cached
}

function write(next: SidebarChoices, notify = true): void {
  cached = next
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
      window.localStorage.removeItem(LEGACY_STORAGE_KEY)
      if (notify) window.dispatchEvent(new CustomEvent(EVENT))
    }
  } catch {
    /* private mode: memory only */
  }
}

function subscribe(listener: () => void): () => void {
  if (typeof window === 'undefined') return () => {}
  const onStorage = (e: StorageEvent) => {
    if (e.key === STORAGE_KEY) {
      cached = null
      listener()
    }
  }
  window.addEventListener(EVENT, listener)
  window.addEventListener('storage', onStorage)
  return () => {
    window.removeEventListener(EVENT, listener)
    window.removeEventListener('storage', onStorage)
  }
}

async function pushToAccount(choices: SidebarChoices): Promise<void> {
  try {
    const { supabase } = await import('./supabase')
    await supabase.auth.updateUser({ data: { [ACCOUNT_KEY]: choices } })
  } catch {
    /* offline or signed out: this browser keeps the choice */
  }
}

function sameChoices(a: SidebarChoices, b: SidebarChoices): boolean {
  const ka = Object.keys(a)
  return ka.length === Object.keys(b).length && ka.every((k) => a[k] === b[k])
}

/**
 * On sign-in, with the account's user metadata: the account's choices win. An account with only
 * the old Labs list migrates it and saves the new key once. An account with neither gets this
 * browser's choices, if it has any.
 */
export function syncSidebarPagesFromAccount(metadata: Record<string, unknown> | null | undefined): void {
  const saved = metadata?.[ACCOUNT_KEY]
  if (saved && typeof saved === 'object' && !Array.isArray(saved)) {
    const account = normalize(saved)
    if (!sameChoices(account, read())) write(account)
    return
  }
  const legacy = metadata?.[LEGACY_ACCOUNT_KEY]
  if (Array.isArray(legacy)) {
    const migrated = fromLegacyPins(legacy)
    write(migrated)
    void pushToAccount(migrated)
    return
  }
  const local = read()
  if (Object.keys(local).length > 0) void pushToAccount(local)
}

/** Whether an optional page is listed, given the choices. A page that is not optional always is. */
export function isOptionalPathShown(path: string, choices: SidebarChoices): boolean {
  const page = OPTIONAL_PAGES.find((p) => p.path === path)
  if (!page) return true
  return choices[page.id] ?? defaultShown(page.id)
}

/** The optional pages hidden from the sidebar under these choices. */
export function hiddenOptionalPaths(choices: SidebarChoices): ReadonlySet<string> {
  return new Set(OPTIONAL_PAGES.filter((p) => !isOptionalPathShown(p.path, choices)).map((p) => p.path))
}

function setShown(id: string, shown: boolean): void {
  if (!BY_ID.has(id)) return
  const next: Record<string, boolean> = { ...read() }
  if (shown === defaultShown(id)) delete next[id]
  else next[id] = shown
  const choices = Object.keys(next).length === 0 ? EMPTY : next
  write(choices)
  void pushToAccount(choices)
}

export function useSidebarPages(): {
  choices: SidebarChoices
  isShown: (id: string) => boolean
  setShown: (id: string, shown: boolean) => void
} {
  const choices = useSyncExternalStore(subscribe, read, read)
  const isShown = useCallback((id: string) => choices[id] ?? defaultShown(id), [choices])
  return { choices, isShown, setShown }
}

/** @internal For tests: forget the in-memory copy. */
export function resetSidebarPagesCache(): void {
  cached = null
}
