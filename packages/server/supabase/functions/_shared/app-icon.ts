/**
 * FILE: app-icon.ts
 * PURPOSE: Each app's own icon for the console (Portfolio cards, project
 *          switcher). Owner, 2026-10-14: "show the apps' own icons", not
 *          letter monograms.
 *
 * Order: the App Store icon (iTunes lookup `artworkUrl512`), then the Google
 * Play listing image; the console falls back to the site favicon and then to
 * initials. Store ids come from the current App Store Connect / Play Console
 * connector snapshots (`facts.apps[].appleId` / `.package`), so an app needs no
 * extra setup. The result is stored on `projects` (icon_url, icon_source,
 * icon_checked_at) and refreshed after ICON_REFRESH_MS, so page loads never
 * wait on a store: at most one iTunes and one Play lookup per app per day,
 * set off by a page view. The Apps page Refresh button asks for a forced
 * refresh, which re-checks any icon older than ICON_FORCE_MIN_MS (owner,
 * 2026-11-17: lets-talk shipped a new App Store icon and the console kept
 * the old one for a week).
 *
 * The same lookups read each store's title into `projects.store_names`
 * (owner, 2026-12-06, ADR 0126). A project with `name_follows_store` on is
 * renamed to the short form of a title that changed; the first title seen
 * is only recorded. Off by default: Mushi never renames an app on its own.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { log as rootLog } from './logger.ts'
import { errorForLog } from './log-error.ts'
import { parseItunesLookup, parsePlayListing, type ProbeFetcher } from './radar/public-probes.ts'
import { STORE_NAME_ACTOR, updateProjectNaming } from './project-naming.ts'
import { followedStoreName, mergeStoreNames, readStoreNames, type StoreNames } from './store-name.ts'

const log = rootLog.child('app-icon')

export const ICON_REFRESH_MS = 86_400_000
/** A forced refresh skips icons checked this recently, so repeated clicks cost no store calls. */
export const ICON_FORCE_MIN_MS = 10 * 60_000

export type AppIconSource = 'app_store' | 'google_play'

export interface StoreIds {
  appleIds: string[]
  packages: string[]
}

export interface ResolvedIcon {
  url: string
  source: AppIconSource
}

/** Hosts the stores serve icons from; anything else is not trusted as an icon. */
const ICON_HOST_RE = /(^|\.)mzstatic\.com$|(^|\.)googleusercontent\.com$|(^|\.)ggpht\.com$/i

export function isStoreIconUrl(url: string | null | undefined): url is string {
  if (!url) return false
  try {
    const u = new URL(url)
    return u.protocol === 'https:' && ICON_HOST_RE.test(u.hostname)
  } catch {
    return false
  }
}

/** Store ids from one project's current connector snapshots. */
export function storeIdsFromSnapshots(rows: ReadonlyArray<{ kind: string; snapshot: unknown }>): StoreIds {
  const appleIds = new Set<string>()
  const packages = new Set<string>()
  for (const row of rows) {
    const apps = (row.snapshot as { facts?: { apps?: unknown } } | null)?.facts?.apps
    if (!Array.isArray(apps)) continue
    for (const app of apps) {
      const a = app as { appleId?: unknown; package?: unknown }
      if (row.kind === 'app_store_connect' && typeof a.appleId === 'string' && /^\d{5,12}$/.test(a.appleId)) appleIds.add(a.appleId)
      if (row.kind === 'play_console' && typeof a.package === 'string' && /^[A-Za-z][\w.]{2,150}$/.test(a.package)) packages.add(a.package)
    }
  }
  return { appleIds: [...appleIds], packages: [...packages] }
}

/** Storefronts asked in order; '' is the bare lookup (Apple's stale default), kept last. */
export const APP_STORE_STOREFRONTS = ['us', 'jp', ''] as const

/**
 * The first store icon found (App Store ids first, then Play packages), and
 * each store's title as read in the same lookups (_shared/store-name.ts).
 * Play is read even when the App Store gave the icon: its title is the
 * canonical name, so an app with both stores costs one Play read a day.
 * `complete` is about the icon only: false when no icon was found and a
 * store could not be read (network error or a 5xx/429), so "no icon" is
 * not yet an answer. A store missing from `names` was not read; its last
 * title stays as it was.
 */
export async function resolveStoreListings(ids: StoreIds, fetcher: ProbeFetcher): Promise<{ icon: ResolvedIcon | null; complete: boolean; names: StoreNames }> {
  let complete = true
  let appStoreIcon: ResolvedIcon | null = null
  let playIcon: ResolvedIcon | null = null
  const names: StoreNames = {}
  const transient = (status: number) => status === 429 || status >= 500
  appStore: for (const id of ids.appleIds) {
    // A lookup without `country` answers from a stale cache: on 2026-11-18 it still gave
    // lets-talk 1.3.2 and its old icon while the us and jp storefronts gave 1.4.0. Ask a
    // storefront first; the bare lookup is the last try for an app sold elsewhere.
    for (const storefront of APP_STORE_STOREFRONTS) {
      try {
        const res = await fetcher(`https://itunes.apple.com/lookup?id=${encodeURIComponent(id)}${storefront ? `&country=${storefront}` : ''}`)
        if (transient(res.status)) complete = false
        const listing = res.status === 200 ? parseItunesLookup(res.text) : null
        // The storefront is kept with the title: a jp answer on a day us was down is another listing, not a rename.
        if (listing && !names.app_store) names.app_store = { id, storefront, title: listing.name }
        const iconUrl = listing?.iconUrl
        if (isStoreIconUrl(iconUrl)) {
          appStoreIcon = { url: iconUrl, source: 'app_store' }
          break appStore
        }
      } catch (err) {
        complete = false
        log.warn('App Store lookup failed', { appleId: id, storefront, err: errorForLog(err) })
      }
    }
  }
  for (const pkg of ids.packages) {
    try {
      const res = await fetcher(`https://play.google.com/store/apps/details?id=${encodeURIComponent(pkg)}&hl=en`)
      if (transient(res.status)) complete = false
      const listing = res.status === 200 ? parsePlayListing(res.text) : null
      if (listing && !names.google_play) names.google_play = { id: pkg, title: listing.name }
      const iconUrl = listing?.iconUrl
      if (isStoreIconUrl(iconUrl)) {
        playIcon = { url: iconUrl, source: 'google_play' }
        break
      }
    } catch (err) {
      complete = false
      log.warn('Google Play listing read failed', { package: pkg, err: errorForLog(err) })
    }
  }
  const icon = appStoreIcon ?? playIcon
  return { icon, complete: icon ? true : complete, names }
}

/**
 * Projects whose icon has never been looked up, or not within ICON_REFRESH_MS
 * (ICON_FORCE_MIN_MS when `force`, the Refresh button).
 */
export function iconsDue(
  rows: ReadonlyArray<{ id: string; icon_checked_at: string | null }>,
  now: Date,
  opts: { force?: boolean } = {},
): string[] {
  const maxAge = opts.force ? ICON_FORCE_MIN_MS : ICON_REFRESH_MS
  return rows
    .filter((r) => !r.icon_checked_at || now.getTime() - Date.parse(r.icon_checked_at) > maxAge)
    .map((r) => r.id)
}

/**
 * Look up and store the icon and store titles of each project in
 * `projectIds`, and rename a project that follows its store when a title
 * changed. Never throws: an icon is cosmetic, so a failure is logged and the
 * project keeps its old value. icon_checked_at is stamped only when every
 * store read for it finished, so one outage does not hide an icon for a day.
 * Returns the icon now stored for each project it saved (null: no icon), so
 * a forced refresh can show it in the same response.
 */
export async function refreshAppIcons(db: SupabaseClient, projectIds: readonly string[], fetcher: ProbeFetcher, now: Date): Promise<Map<string, string | null>> {
  const saved = new Map<string, string | null>()
  if (projectIds.length === 0) return saved
  const [snapshots, projects] = await Promise.all([
    db
      .from('connector_snapshots')
      .select('project_id, kind, snapshot')
      .in('project_id', projectIds as string[])
      .eq('is_current', true)
      .in('kind', ['app_store_connect', 'play_console']),
    db.from('projects').select('id, name, store_names, name_follows_store').in('id', projectIds as string[]),
  ])
  if (snapshots.error) {
    log.warn('connector snapshots unreadable; icons not refreshed', { err: errorForLog(snapshots.error) })
    return saved
  }
  // Without the stored titles a change cannot be told from a first sighting: icons only.
  if (projects.error) log.warn('project names unreadable; store names not refreshed', { err: errorForLog(projects.error) })
  const byProject = new Map<string, Array<{ kind: string; snapshot: unknown }>>()
  for (const row of (snapshots.data ?? []) as Array<{ project_id: string; kind: string; snapshot: unknown }>) {
    const list = byProject.get(row.project_id) ?? []
    list.push(row)
    byProject.set(row.project_id, list)
  }
  const projectById = new Map<string, { name: string | null; store_names: unknown; name_follows_store: boolean | null }>()
  for (const p of (projects.error ? [] : projects.data ?? []) as Array<{ id: string; name: string | null; store_names: unknown; name_follows_store: boolean | null }>) {
    projectById.set(p.id, p)
  }
  for (const projectId of projectIds) {
    const ids = storeIdsFromSnapshots(byProject.get(projectId) ?? [])
    const { icon, complete, names } = await resolveStoreListings(ids, fetcher)
    const patch: Record<string, unknown> = {}
    // A store was unreachable and no icon was found: ask again next time.
    // Otherwise record the check; no store ids, or no icon in any listing, keeps no URL.
    if (icon || complete) {
      Object.assign(patch, icon
        ? { icon_url: icon.url, icon_source: icon.source, icon_checked_at: now.toISOString() }
        : { icon_url: null, icon_source: null, icon_checked_at: now.toISOString() })
    }
    const project = projectById.get(projectId)
    if (project) {
      const update = mergeStoreNames(readStoreNames(project.store_names), names)
      const follow = followedStoreName(project.name, project.name_follows_store === true, update)
      let renamed = true
      if (follow) {
        const { error } = await updateProjectNaming(db, {
          projectId,
          previous: { name: project.name, nameFollowsStore: true },
          change: { name: follow.name },
          actorId: STORE_NAME_ACTOR.id,
          actorContext: STORE_NAME_ACTOR.context,
          store: { source: follow.source, title: follow.title },
        })
        if (error) {
          renamed = false
          log.warn('store name not followed', { projectId, err: errorForLog(error) })
        } else {
          log.info('project renamed to follow its store', { projectId, store: follow.source })
        }
      }
      // A failed rename keeps the old titles, so the change is seen again next time.
      if (update.dirty && renamed) patch.store_names = update.names
    }
    if (Object.keys(patch).length === 0) continue
    const { error: upErr } = await db.from('projects').update(patch).eq('id', projectId)
    if (upErr) log.warn('icon not saved', { projectId, err: errorForLog(upErr) })
    else if ('icon_url' in patch) saved.set(projectId, patch.icon_url as string | null)
  }
  return saved
}
