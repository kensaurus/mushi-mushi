/**
 * FILE: store-name.ts
 * PURPOSE: An app's name as its store listings give it (owner, 2026-12-06:
 *          "shouldnt mushi console have the feature or option to update the
 *          name automaticaly?" after "help her take photo" became "Cheezu").
 *
 * The App Store and Google Play titles are read in the daily icon lookup
 * (_shared/app-icon.ts) and kept on `projects.store_names` as last seen.
 * From them the console suggests a short name, and a project that opted in
 * (`projects.name_follows_store`, off by default; ADR 0126) is renamed when a
 * store title changes. Mushi is multi-tenant: nothing renames a project
 * unless its owner turned that on.
 */

export type StoreSource = 'app_store' | 'google_play'

/** One store's title as last seen, with what identifies the listing it came from. */
export interface StoreTitle {
  /** The App Store id or the Play package the title was read from. */
  id: string
  title: string
  /** App Store only: the storefront that answered ('us', 'jp' or '' for the bare lookup). */
  storefront?: string
}

export type StoreNames = Partial<Record<StoreSource, StoreTitle>>

/** Play is the canonical name (owner rule, 2026-10-02, radar/public-probes.ts), so it is listed and followed first. */
export const STORE_ORDER: readonly StoreSource[] = ['google_play', 'app_store']

export const PROJECT_NAME_MAX = 120

/**
 * " – ", " — ", " - ", " | " and ": " end the name part of a store title:
 * "Cheezu – Disposable Camera" → "Cheezu", "yen-yen: Kakeibo Budget App" → "yen-yen".
 * A hyphen inside a word ("lets-talk") is not a separator.
 */
const SEPARATOR = /\s+[–—-]\s+|\s+\|\s+|:\s+/

/** The name part of a store title, at most PROJECT_NAME_MAX characters; the whole title when the cut leaves nothing. */
export function shortStoreName(title: string): string {
  const full = title.replace(/\s+/g, ' ').trim()
  const cut = full.split(SEPARATOR)[0]?.trim() ?? ''
  return (cut || full).slice(0, PROJECT_NAME_MAX).trim()
}

/** Read `projects.store_names` defensively: anything malformed is "not seen". */
export function readStoreNames(raw: unknown): StoreNames {
  const out: StoreNames = {}
  if (!raw || typeof raw !== 'object') return out
  for (const source of STORE_ORDER) {
    const v = (raw as Record<string, unknown>)[source] as Record<string, unknown> | undefined
    if (!v || typeof v.id !== 'string' || typeof v.title !== 'string' || !v.title.trim()) continue
    out[source] = { id: v.id, title: v.title, ...(typeof v.storefront === 'string' ? { storefront: v.storefront } : {}) }
  }
  return out
}

function sameListing(a: StoreTitle, b: StoreTitle): boolean {
  return a.id === b.id && (a.storefront ?? '') === (b.storefront ?? '')
}

export interface StoreNameUpdate {
  /** What to store: the stores read this time, and the last value of any store that did not answer. */
  names: StoreNames
  /** True when `names` differs from what was stored. */
  dirty: boolean
  /** Stores whose title changed on the same listing. A first sighting, or another app id or storefront, is not a change. */
  changed: StoreSource[]
}

export function mergeStoreNames(previous: StoreNames, seen: StoreNames): StoreNameUpdate {
  const names: StoreNames = { ...previous }
  const changed: StoreSource[] = []
  let dirty = false
  for (const source of STORE_ORDER) {
    const next = seen[source]
    if (!next) continue
    const prev = previous[source]
    if (!prev || !sameListing(prev, next) || prev.title !== next.title) dirty = true
    if (prev && sameListing(prev, next) && prev.title !== next.title) changed.push(source)
    names[source] = next
  }
  return { names, dirty, changed }
}

/**
 * The name a project that follows its store gets after `update`, or null
 * for no rename: following is off, no title changed, or the short name is
 * already the project's name. Play wins when both stores changed at once.
 */
export function followedStoreName(currentName: string | null, follows: boolean, update: StoreNameUpdate): { name: string; source: StoreSource; title: string } | null {
  if (!follows) return null
  const source = STORE_ORDER.find((s) => update.changed.includes(s))
  const title = source ? update.names[source]?.title : undefined
  if (!source || !title) return null
  const name = shortStoreName(title)
  if (!name || name === (currentName ?? '').trim()) return null
  return { name, source, title }
}

/** Short store names that differ from the project's name, Play first, without repeats. */
export function storeNameSuggestions(currentName: string | null, names: StoreNames): string[] {
  const current = (currentName ?? '').trim()
  const out: string[] = []
  for (const source of STORE_ORDER) {
    const title = names[source]?.title
    if (!title) continue
    const short = shortStoreName(title)
    if (short && short !== current && !out.includes(short)) out.push(short)
  }
  return out
}

/** Full titles by store, for the console's tooltip. */
export function storeTitles(names: StoreNames): Partial<Record<StoreSource, string>> {
  const out: Partial<Record<StoreSource, string>> = {}
  for (const source of STORE_ORDER) {
    const title = names[source]?.title
    if (title) out[source] = title
  }
  return out
}
