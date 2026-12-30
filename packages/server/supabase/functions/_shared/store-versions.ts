/**
 * FILE: packages/server/supabase/functions/_shared/store-versions.ts
 * PURPOSE: Which version of an app each store has, and the state of a newer one, from the stored
 *          App Store Connect and Google Play snapshots. One line per store, for All apps >
 *          Releases (recipe-changes.ts) and one app's App stores tab (store-ops.ts).
 *
 * Nothing is guessed: a failed or missing read is `not_checked`, a state this file does not know
 * is `unknown`, and neither ever reads as released.
 *
 * Apple: AppVersionState (developer.apple.com, read 2026-12-30). Older released versions keep
 * READY_FOR_DISTRIBUTION, so the one on sale is the highest, not the first.
 * Google: a track release reads `completed` while it is still in review, so "released" needs the
 * review state (applications.tracks.releases.list, ReleaseSummary.releaseLifecycleState, API
 * revision 20261216). Without it the line says the release is for everyone, review not known.
 */

import type { getServiceClient } from './db.ts'
import type { PlayReview, PlayTrack } from './connectors/play-console.ts'

type Db = ReturnType<typeof getServiceClient>

export const STORE_KINDS = ['app_store_connect', 'play_console'] as const
type StoreKind = (typeof STORE_KINDS)[number]

const APPLE = {
  READY_FOR_DISTRIBUTION: 'released',
  READY_FOR_SALE: 'released',
  PREPARE_FOR_SUBMISSION: 'preparing',
  READY_FOR_REVIEW: 'not_sent',
  WAITING_FOR_REVIEW: 'waiting_for_review',
  WAITING_FOR_EXPORT_COMPLIANCE: 'export_check',
  IN_REVIEW: 'in_review',
  ACCEPTED: 'part_accepted',
  REJECTED: 'rejected',
  METADATA_REJECTED: 'text_rejected',
  INVALID_BINARY: 'build_refused',
  DEVELOPER_REJECTED: 'withdrawn',
  PENDING_DEVELOPER_RELEASE: 'approved',
  PENDING_APPLE_RELEASE: 'approved_held',
  PROCESSING_FOR_DISTRIBUTION: 'going_live',
} as const

const GOOGLE = {
  DRAFT: 'draft',
  NOT_SENT_FOR_REVIEW: 'not_sent',
  QUEUED: 'queued',
  IN_REVIEW: 'in_review',
  APPROVED_NOT_PUBLISHED: 'approved',
  NOT_APPROVED: 'rejected',
} as const

type StoreVersionState = (typeof APPLE)[keyof typeof APPLE] | (typeof GOOGLE)[keyof typeof GOOGLE] | 'for_everyone' | 'rolling_out' | 'halted' | 'unknown'

interface StoreVersion {
  /** null: Google has no name for the release yet. */
  version: string | null
  state: StoreVersionState
  rolloutPct: number | null
}

export interface StoreLine {
  store: 'app_store' | 'google_play'
  status: 'read' | 'not_checked' | 'not_connected'
  /** When the store was last asked; also set when that read failed. */
  readAt: string | null
  /** Why it was not checked. */
  reason: string | null
  /** False: Google did not say whether its review is finished. */
  reviewKnown: boolean
  /** The version people get. */
  live: StoreVersion | null
  /** A newer version that not everyone gets yet. */
  next: StoreVersion | null
}

/** 1.10.0 is newer than 1.9.0. */
function compareVersions(a: string, b: string): number {
  const [x, y] = [a, b].map((s) => s.split(/[^0-9]+/).filter(Boolean).map(Number))
  for (let i = 0; i < Math.max(x!.length, y!.length); i++) {
    const d = (x![i] ?? 0) - (y![i] ?? 0)
    if (d) return d
  }
  return 0
}

/** @internal Exported for tests. */
export function appStoreVersions(all: ReadonlyArray<{ version: string; state: string; platform?: string | null }>): Pick<StoreLine, 'live' | 'next'> {
  const phone = all.filter((v) => v.platform === 'IOS')
  const rows = (phone.length ? phone : all)
    .filter((v) => v.state !== 'REPLACED_WITH_NEW_VERSION')
    .map((v): StoreVersion & { version: string } => ({ version: v.version, state: (APPLE as Record<string, StoreVersionState>)[v.state] ?? 'unknown', rolloutPct: null }))
    .sort((a, b) => compareVersions(b.version, a.version))
  const live = rows.find((r) => r.state === 'released') ?? null
  return { live, next: rows.find((r) => r.state !== 'released' && (!live || compareVersions(r.version, live.version) > 0)) ?? null }
}

/** Play Console names a release "412 (2.0.0)" by default: the version is the part in brackets. */
function playName(name: string | null, codes: readonly string[]): string | null {
  return name?.trim().replace(/^\d+ \((.+)\)$/, '$1') || (codes.length ? `build ${codes.at(-1)}` : null)
}

/** @internal Exported for tests. */
export function playVersions(tracks: readonly PlayTrack[], review: PlayReview | undefined): Pick<StoreLine, 'live' | 'next' | 'reviewKnown'> {
  const releases = tracks.find((t) => t.track === 'production')?.releases ?? []
  const reviewed = review?.state === 'read' ? review.releases : []
  const newest = (codes: readonly string[]) => (codes.length ? Math.max(...codes.map(Number)) : null)
  const seen = new Set<unknown>()
  const rows = releases.map((r) => {
    const said = reviewed.find((x) => x.versionCodes.some((c) => r.versionCodes.includes(c)))
    if (said) seen.add(said)
    const served: StoreVersionState = r.status === 'draft' ? 'draft' : r.status === 'inProgress' ? 'rolling_out' : r.status === 'halted' ? 'halted' : r.status !== 'completed' ? 'unknown' : said ? 'released' : 'for_everyone'
    const state = said && said.state !== 'PUBLISHED' ? (GOOGLE as Record<string, StoreVersionState>)[said.state] ?? 'unknown' : served
    const pct = (state === 'rolling_out' || state === 'halted') && r.userFraction != null ? Math.round(r.userFraction * 1000) / 10 : null
    return { code: newest(r.versionCodes), told: Boolean(said) || state === 'draft', value: { version: playName(r.name, r.versionCodes), state, rolloutPct: pct } as StoreVersion }
  })
  // The version people still have while a newer one is in review: only the review list names it.
  for (const x of reviewed) {
    if (seen.has(x)) continue
    rows.push({ code: newest(x.versionCodes), told: true, value: { version: playName(x.name, x.versionCodes), state: x.state === 'PUBLISHED' ? 'released' : (GOOGLE as Record<string, StoreVersionState>)[x.state] ?? 'unknown', rolloutPct: null } })
  }
  // A release without a build yet is the newest one.
  rows.sort((a, b) => (b.code ?? Infinity) - (a.code ?? Infinity) || 0)
  const isLive = (r: (typeof rows)[number]) => r.value.state === 'released' || r.value.state === 'for_everyone'
  const live = rows.find(isLive)
  const next = rows.find((r) => !isLive(r) && (!live || r.code === null || r.code > (live.code ?? 0)))
  return { live: live?.value ?? null, next: next?.value ?? null, reviewKnown: review?.state === 'read' && [live, next].every((r) => !r || r.told) }
}

const IN_REVIEW: readonly StoreVersionState[] = ['waiting_for_review', 'export_check', 'in_review', 'queued']

/** What the release stage takes from the stores, with the age of the reading it comes from. */
export function storeStage(lines: readonly StoreLine[]): { inReview: boolean | null; rolloutPct: number | null; readAt: string | null } {
  const read = lines.filter((l) => l.status === 'read')
  const waiting = read.find((l) => l.next && IN_REVIEW.includes(l.next.state))
  const play = read.find((l) => l.store === 'google_play')
  const rolling = play?.next?.state === 'rolling_out'
  return {
    inReview: waiting ? true : read.some((l) => l.reviewKnown) ? false : null,
    rolloutPct: rolling ? play!.next!.rolloutPct : play?.live ? 100 : null,
    readAt: (waiting ?? (rolling ? play : undefined))?.readAt ?? null,
  }
}

interface SnapshotRow { project_id: string; kind: StoreKind; ok: boolean; error: string | null; observed_at: string; snapshot: { facts?: { apps?: Array<Record<string, unknown>> } } | null }

function lineOf(store: StoreLine['store'], connected: boolean, snap: SnapshotRow | undefined): StoreLine {
  const none = { store, readAt: snap?.observed_at ?? null, reason: null, reviewKnown: true, live: null, next: null }
  if (!snap) return connected ? { ...none, status: 'not_checked', reason: 'Connected. The first reading comes with the next daily read.' } : { ...none, status: 'not_connected' }
  if (!snap.ok) return { ...none, status: 'not_checked', reason: snap.error ?? 'The last read failed.' }
  const app = snap.snapshot?.facts?.apps?.[0]
  if (!app) return { ...none, status: 'not_checked', reason: 'Connected, but no store app is chosen for this app yet.' }
  const versions = store === 'app_store'
    ? appStoreVersions((app.versions ?? []) as Parameters<typeof appStoreVersions>[0])
    : playVersions((app.tracks ?? []) as PlayTrack[], app.review as PlayReview | undefined)
  return { ...none, status: 'read', ...versions }
}

/** The projects that have a store connection, by store. */
export async function storeConnections(db: Db, projectIds?: readonly string[]): Promise<{ connected: Array<{ projectId: string; kind: StoreKind }>; error: { message: string } | null }> {
  const bindings = db.from('connector_bindings').select('project_id, connector_instances(kind)')
  const owned = db.from('connector_instances').select('project_id, kind').in('kind', [...STORE_KINDS])
  const [b, o] = await Promise.all([
    projectIds ? bindings.in('project_id', [...projectIds]) : bindings.limit(1000),
    projectIds ? owned.in('project_id', [...projectIds]) : owned.not('project_id', 'is', null).limit(1000),
  ])
  const rows = [
    ...((b.data ?? []) as unknown as Array<{ project_id: string; connector_instances: { kind: string } | null }>).map((x) => ({ projectId: x.project_id, kind: x.connector_instances?.kind })),
    ...((o.data ?? []) as Array<{ project_id: string; kind: string }>).map((x) => ({ projectId: x.project_id, kind: x.kind })),
  ]
  return { connected: rows.filter((x): x is { projectId: string; kind: StoreKind } => (STORE_KINDS as readonly unknown[]).includes(x.kind)), error: b.error ?? o.error }
}

/**
 * The store lines of each project. A project with no sign of a phone app (no store connection, no
 * app id in its recipe, no store title found) gets none.
 */
export async function loadStoreLines(db: Db, projectIds: readonly string[]): Promise<{ lines: Map<string, StoreLine[]>; error: { message: string } | null }> {
  const ids = [...projectIds]
  const [snaps, links, recipes, projects] = await Promise.all([
    // Failed reads too: a refused key must read "not checked", never "not connected".
    db.from('connector_snapshots').select('project_id, kind, ok, error, snapshot, observed_at').in('project_id', ids).in('kind', [...STORE_KINDS]).eq('is_current', true).order('observed_at', { ascending: false }),
    storeConnections(db, ids),
    db.from('app_recipe_snapshots').select('project_id, manifest').in('project_id', ids).eq('is_current', true),
    db.from('projects').select('id, store_names').in('id', ids),
  ])
  const rows = (snaps.data ?? []) as unknown as SnapshotRow[]
  const lines = new Map(ids.map((id): [string, StoreLine[]] => {
    const manifest = (recipes.data as Array<{ project_id: string; manifest: { app?: { ids?: Record<string, unknown> } } | null }> | null)?.find((r) => r.project_id === id)?.manifest
    const names = (projects.data as Array<{ id: string; store_names: Record<string, unknown> | null }> | null)?.find((p) => p.id === id)?.store_names
    const one = (store: StoreLine['store'], kind: StoreKind, appId: string): StoreLine[] => {
      const snap = rows.find((s) => s.project_id === id && s.kind === kind)
      const connected = links.connected.some((c) => c.projectId === id && c.kind === kind)
      return connected || snap || manifest?.app?.ids?.[appId] || names?.[store] ? [lineOf(store, connected, snap)] : []
    }
    return [id, [...one('app_store', 'app_store_connect', 'bundleId'), ...one('google_play', 'play_console', 'androidPackage')]]
  }))
  return { lines, error: snaps.error ?? links.error ?? recipes.error ?? projects.error }
}
