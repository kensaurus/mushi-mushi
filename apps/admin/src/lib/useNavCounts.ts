/**
 * FILE: apps/admin/src/lib/useNavCounts.ts
 * PURPOSE: Lightweight cross-page counters that power the coloured dots on
 *          sidebar nav items (Reports / Fixes / Repo / Inventory / Inbox /
 *          Notifications / Queue / Health).
 *          ONE request per context: GET /v1/admin/workspace/nav-meta with
 *          include=counts returns every slice and per-item counter. The
 *          snapshot is shared by every caller, and Layout's `live` instance
 *          subscribes to realtime so the dots follow server truth shortly
 *          after something changes — no page reload needed.
 */

import { useEffect, useSyncExternalStore } from 'react'
import { apiFetch } from './supabase'
import { useRealtimeReload } from './realtime'
import { getIdleState, onIdleResume } from './userIdle'
import { getActiveProjectIdSnapshot, useActiveProjectSignal } from './activeProject'
import { getActiveOrgIdSnapshot, useActiveOrgSignal } from './activeOrg'
import type { ProjectsStats } from '../components/projects/types'
import type { MembersStats } from '../components/members/types'
import { projectsNeedingAttentionCount } from './workspaceNavMeta'
import { EMPTY_NAV_STAT_SLICES, type NavStatSlices } from './extendedNavMeta'
import { fetchNavSlicesFallback } from './fetchNavSlicesFallback'
import {
  normalizeNavSlices,
  type WorkspaceNavMetaResponse,
} from './workspaceNavMetaResponse'
import { useEntitlements } from './useEntitlements'

export type HealthTone = 'idle' | 'ok' | 'warn' | 'danger'

export interface NavCounts {
  /** Reports with status='new' (no age filter) from people and production; Mushi's checks are untriagedAutomated. */
  untriagedBacklog: number
  /** Untriaged reports Mushi's own checks filed (ADR 0063); optional so older fixtures stay valid. */
  untriagedAutomated?: number
  /** Unfixed reports with a fix queued or running (counted per report). */
  fixesInFlight: number
  /** Unfixed reports whose latest attempt failed, was skipped, or whose PR closed / went red. */
  fixesFailed: number
  /** Subset of `fixesFailed` a retry can clear right now. */
  fixesRetryable: number
  /** Unfixed reports with a fix PR awaiting review or merge. */
  prsOpen: number
  /** Critical or high reports still waiting on a decision (any age). */
  urgentOpenReports: number
  /** Action nodes in inventory with status regressed (v2). */
  regressedActions: number
  /**
   * Bugs whose status is Needs you, Ready to review or Fix failed (GET
   * /v1/admin/fixes/queue): the one "needs you" number, also on Home.
   */
  fixesNeedsYou: number
  /** Unread reporter_notifications across owned projects. */
  notificationsUnread: number
  /** processing_queue rows in dead_letter or failed status. */
  queueFailed: number
  /** Integrations whose last status is not `ok` (red + amber). */
  healthIssues: number
  /** reporter_devices flagged as suspicious — drives the /anti-gaming
   *  sidebar dot. Sourced via the cheap `count_only=1` mode of
   *  /v1/admin/anti-gaming/devices?flagged=true. */
  flaggedDevices: number
  /** Active My feedback tickets with a team reply (sidebar nudge). */
  feedbackWithReply: number
  /** Classifier vs judge disagreements (14d window) for Check-stage badges. */
  judgeDisagreements: number
  /** Accessible projects in workspace — inventory sidebar count. */
  projectCount: number
  /** Derived setup issues (never ingested + stale keys signal). */
  projectsNeedingAttention: number
  neverIngestedCount: number
  staleKeyCount: number
  /** Team roster size; null when org context or members stats unavailable. */
  memberCount: number | null
  pendingInvites: number
  /** Members inactive >30d or never seen — from org members stats. */
  membersInactiveCount: number
  membersAtSeatCap: boolean
  membersExpiringInvites: number
  /** Super-admin platform metrics; null when caller is not an operator. */
  superAdminSignups7d: number | null
  superAdminChurn30d: number | null
  /** Page-level stat slices for extended sidebar badges. */
  slices: NavStatSlices
  /** Whether the hook has loaded once; consumers can skip rendering
   *  dots in the undefined state. */
  ready: boolean
}

const INITIAL: NavCounts = {
  untriagedBacklog: 0,
  untriagedAutomated: 0,
  fixesInFlight: 0,
  fixesFailed: 0,
  fixesRetryable: 0,
  prsOpen: 0,
  urgentOpenReports: 0,
  regressedActions: 0,
  fixesNeedsYou: 0,
  notificationsUnread: 0,
  queueFailed: 0,
  healthIssues: 0,
  flaggedDevices: 0,
  feedbackWithReply: 0,
  judgeDisagreements: 0,
  projectCount: 0,
  projectsNeedingAttention: 0,
  neverIngestedCount: 0,
  staleKeyCount: 0,
  memberCount: null,
  pendingInvites: 0,
  membersInactiveCount: 0,
  membersAtSeatCap: false,
  membersExpiringInvites: 0,
  superAdminSignups7d: null,
  superAdminChurn30d: null,
  slices: EMPTY_NAV_STAT_SLICES,
  ready: false,
}

/** Tables whose writes can move a sidebar badge. */
const NAV_COUNT_TABLES = [
  'reports',
  'fix_attempts',
  'fix_events',
  'graph_nodes',
  'status_history',
  'inventories',
  'reporter_notifications',
  'processing_queue',
  'reporter_devices',
  'support_tickets',
  'classification_evaluations',
  'projects',
  'project_api_keys',
  'organization_members',
  'invitations',
  'qa_stories',
  'qa_story_runs',
  'pdca_runs',
  'gate_findings',
  'gate_runs',
  'content_quality_issues',
  'experiments',
  'intelligence_reports',
  'intelligence_generation_jobs',
  'releases',
  'project_codebase_files',
  'end_user_activity',
  'audit_logs',
  'usage_events',
  'billing_subscriptions',
  'skill_pipeline_runs',
  'skill_pipeline_step_runs',
  'feature_request_votes',
  'project_plugins',
  'enterprise_sso_configs',
  'project_storage_settings',
  'nl_query_history',
]

/**
 * Builds the single sidebar request. `include=counts` asks nav-meta for the
 * per-item counters it used to take ten separate requests to read, and
 * `sidebar` for the cheap reading of them (MB-089; an older API ignores it);
 * `fresh=1` skips the server's short per-user cache (sent after a realtime
 * change, when the cached copy is known to be stale).
 */
function navMetaPath(opts: {
  inventoryEnabled: boolean
  isSuperAdmin: boolean
  fresh: boolean
  /** Slice keys to compute; null = all (Advanced shows every badge). */
  slices: readonly string[] | null
}): string {
  const include = ['counts', 'sidebar']
  if (opts.inventoryEnabled) include.push('inventory')
  if (opts.isSuperAdmin) include.push('superadmin')
  const params = new URLSearchParams({ include: include.join(',') })
  if (opts.slices) params.set('slices', [...opts.slices].sort().join(','))
  if (opts.fresh) params.set('fresh', '1')
  return `/v1/admin/workspace/nav-meta?${params.toString()}`
}

/** A 404 means this API build predates nav-meta; anything else is an outage. */
function isRouteMissing(error: { code: string; message: string } | undefined): boolean {
  if (!error) return false
  return error.code === 'NOT_FOUND' || /^404\b/.test(error.message)
}

function countOrZero(value: number | null | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

/** Pure mapping from one nav-meta answer to the sidebar's counters. */
function navCountsFromNavMeta(data: WorkspaceNavMetaResponse): NavCounts {
  const slices = normalizeNavSlices(data.slices)
  const counts = data.counts ?? null
  const neverIngestedCount = data.projects?.neverIngestedCount ?? 0
  const staleKeyCount = data.projects?.staleKeyCount ?? 0
  return {
    untriagedBacklog: countOrZero(counts?.untriagedBacklog),
    untriagedAutomated: countOrZero(counts?.untriagedAutomated),
    fixesInFlight: countOrZero(counts?.fixesInFlight),
    fixesFailed: countOrZero(counts?.fixesFailed),
    fixesRetryable: countOrZero(counts?.fixesRetryable),
    prsOpen: countOrZero(counts?.prsOpen),
    urgentOpenReports: countOrZero(counts?.urgentOpenReports),
    regressedActions: countOrZero(counts?.regressedActions),
    fixesNeedsYou: countOrZero(counts?.fixesNeedsYou),
    notificationsUnread: countOrZero(counts?.notificationsUnread),
    queueFailed: countOrZero(counts?.queueFailed),
    // Same definition the full /v1/admin/dashboard payload used here before:
    // integrations whose latest health check is not `ok`.
    healthIssues: countOrZero(slices.dashboard?.integrationIssues),
    flaggedDevices: countOrZero(counts?.flaggedDevices),
    feedbackWithReply: countOrZero(counts?.feedbackWithReply),
    judgeDisagreements: countOrZero(counts?.judgeDisagreements),
    projectCount: data.projects?.projectCount ?? 0,
    projectsNeedingAttention: projectsNeedingAttentionCount({ neverIngestedCount, staleKeyCount }),
    neverIngestedCount,
    staleKeyCount,
    memberCount: data.members?.memberCount ?? null,
    pendingInvites: data.members?.pendingInvites ?? 0,
    membersInactiveCount: data.members?.inactiveCount ?? 0,
    membersAtSeatCap: data.members?.atSeatCap ?? false,
    membersExpiringInvites: data.members?.expiringSoonInvites ?? 0,
    superAdminSignups7d: counts?.superAdminSignups7d ?? null,
    superAdminChurn30d: counts?.superAdminChurn30d ?? null,
    slices,
    ready: true,
  }
}

// ── Shared store ────────────────────────────────────────────────────────────
// Layout, the next-step line and page badges all read these counters. Every
// instance reads one module-level snapshot and loads are deduplicated by
// context key, so a second reader never starts a second request.

interface LoadContext {
  key: string
  inventoryEnabled: boolean
  isSuperAdmin: boolean
  slices: readonly string[] | null
}

let snapshot: NavCounts = INITIAL
const listeners = new Set<() => void>()
let loadedKey: string | null = null
let inflightKey: string | null = null
let loadSeq = 0
let rerun: { ctx: LoadContext; fresh: boolean } | null = null

function publish(next: NavCounts): void {
  snapshot = next
  for (const l of listeners) l()
}

/** The team and app a context key is for (`org|project|…`), without the slice list. */
function scopeOf(key: string | null): string | null {
  return key ? key.split('|').slice(0, 2).join('|') : null
}

/**
 * @internal Exported for unit tests only.
 * A load for the same team and app that comes back without a slice (one
 * server read failed or ran late) keeps that slice's last value. The Settings
 * badge "1 key failing" used to appear, vanish on the next load and come
 * back on the one after (owner's walkthrough, 2026-11-17). Another app or
 * team never inherits a slice.
 */
export function keepMissingSlices(prev: NavCounts, next: NavCounts, sameScope: boolean): NavCounts {
  if (!sameScope || !prev.ready) return next
  const merged: NavStatSlices = { ...next.slices }
  const keep = <K extends keyof NavStatSlices>(name: K) => {
    if (prev.slices[name] != null && merged[name] == null) merged[name] = prev.slices[name]
  }
  for (const name of Object.keys(prev.slices) as Array<keyof NavStatSlices>) keep(name)
  return { ...next, slices: merged }
}

let publishedKey: string | null = null

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

async function runLoad(ctx: LoadContext, fresh: boolean): Promise<void> {
  const seq = ++loadSeq
  inflightKey = ctx.key
  try {
    const res = await apiFetch<WorkspaceNavMetaResponse>(
      navMetaPath({
        inventoryEnabled: ctx.inventoryEnabled,
        isSuperAdmin: ctx.isSuperAdmin,
        slices: ctx.slices,
        fresh,
      }),
      fresh ? { cache: 'no-store' } : undefined,
    )
    if (seq !== loadSeq) return
    if (res.ok && res.data) {
      publish(keepMissingSlices(snapshot, navCountsFromNavMeta(res.data), scopeOf(publishedKey) === scopeOf(ctx.key)))
      publishedKey = ctx.key
    } else if (isRouteMissing(res.error)) {
      // Only an API build without nav-meta takes the per-slice fallback; on
      // a 5xx that fan-out would multiply the load on a struggling API.
      const projectId = getActiveProjectIdSnapshot()
      const orgId = getActiveOrgIdSnapshot()
      const [fallbackSlices, projectsStatsRes, membersStatsRes] = await Promise.all([
        fetchNavSlicesFallback(projectId),
        apiFetch<ProjectsStats>('/v1/admin/projects/stats'),
        orgId
          ? apiFetch<MembersStats>(`/v1/org/${orgId}/members/stats`)
          : Promise.resolve({ ok: false as const, data: undefined }),
      ])
      if (seq !== loadSeq) return
      const projectsStats = projectsStatsRes.ok ? projectsStatsRes.data : undefined
      const membersStats = membersStatsRes.ok ? membersStatsRes.data : undefined
      publish(
        navCountsFromNavMeta({
          generatedAt: new Date().toISOString(),
          slices: fallbackSlices,
          counts: null,
          projects: projectsStats
            ? {
                projectCount: projectsStats.projectCount ?? 0,
                neverIngestedCount: projectsStats.neverIngestedCount ?? 0,
                staleKeyCount: projectsStats.staleKeyCount ?? 0,
              }
            : null,
          members: membersStats
            ? {
                memberCount: membersStats.memberCount ?? null,
                pendingInvites: membersStats.pendingInvites ?? 0,
                inactiveCount: membersStats.inactiveCount ?? 0,
                atSeatCap: membersStats.atSeatCap ?? false,
                expiringSoonInvites: membersStats.expiringSoonInvites ?? 0,
              }
            : null,
        }),
      )
    } else if (!snapshot.ready) {
      // Outage before anything loaded: stay not-ready. Every consumer
      // (badges, section counts, page hero, pipeline ribbon) treats that as
      // "not checked" — publishing ready with the all-zero initial snapshot
      // would show "0 failed / all clear" as a fact.
      publish({ ...snapshot })
    }
    // Outage after a good load: keep the last real numbers on screen.
    loadedKey = ctx.key
  } finally {
    if (seq === loadSeq) inflightKey = null
    const queued = rerun
    if (queued && seq === loadSeq) {
      rerun = null
      void runLoad(queued.ctx, queued.fresh)
    }
  }
}

/**
 * Realtime-driven refreshes, at most one per REALTIME_MIN_INTERVAL_MS. Each
 * nav-meta read costs the server seconds, and with background workers
 * writing fix_events and reports every few seconds the sidebar re-read it
 * about every 8 s on a page nobody touched (seen 2026-10-23: 14 reads in 2
 * minutes). Changes inside the window share one trailing read. 45 s since
 * 2026-10-31: at 15 s, nav-meta was still 206 reads in 100 minutes at a 1.8 s
 * median, all competing with the reads of the page being opened; sidebar
 * badges do not need fresher than that, and a page's own data reloads itself.
 */
const REALTIME_MIN_INTERVAL_MS = 45_000
/**
 * The same throttle while the window does not have focus: a console left
 * open on a second screen, or a second tab, re-read nav-meta every 45-100 s
 * all night (2026-11-28: 207 reads in 6 h from one unattended browser, each
 * ~95 database calls, about a third of mushi's request logs). Focusing the
 * window catches up at once when a change is pending.
 */
const UNFOCUSED_MIN_INTERVAL_MS = 5 * 60_000
/**
 * A focused window nobody has used for this long counts as unattended and
 * gets the unfocused throttle too: a console window left in front (a second
 * screen, an automation browser) kept focus and re-read nav-meta once a
 * minute (2026-11-29 07:00 UTC: 58 reads an hour from one browser, ~30
 * database calls each, ~1,800 an hour). The next click, key or scroll catches
 * up at once.
 */
const ATTENDED_WINDOW_MS = 5 * 60_000
let lastInteractionAt = Date.now()
let lastRealtimeLoadAt = 0
let realtimeTimer: ReturnType<typeof setTimeout> | null = null
let pendingRealtimeCtx: LoadContext | null = null

function windowFocused(): boolean {
  return typeof document === 'undefined' || typeof document.hasFocus !== 'function' || document.hasFocus()
}

/** Focused and used in the last ATTENDED_WINDOW_MS. */
function windowAttended(): boolean {
  return windowFocused() && Date.now() - lastInteractionAt < ATTENDED_WINDOW_MS
}

function requestRealtimeLoad(ctx: LoadContext): void {
  if (realtimeTimer) return
  pendingRealtimeCtx = ctx
  // Nobody has used the console for 15 minutes (lib/userIdle.ts): keep the change and read it when
  // they are back, instead of one nav-meta read every 5 minutes all night.
  if (getIdleState() === 'paused') return
  const interval = windowAttended() ? REALTIME_MIN_INTERVAL_MS : UNFOCUSED_MIN_INTERVAL_MS
  const wait = lastRealtimeLoadAt + interval - Date.now()
  const go = () => {
    realtimeTimer = null
    pendingRealtimeCtx = null
    lastRealtimeLoadAt = Date.now()
    requestLoad(liveCtx ?? ctx, true)
  }
  if (wait <= 0) go()
  else realtimeTimer = setTimeout(go, wait)
}

/** On focus or use, re-plan a pending change on the attended interval. */
function onWindowFocus(): void {
  lastInteractionAt = Date.now()
  const ctx = pendingRealtimeCtx
  if (!realtimeTimer || !ctx) return
  clearTimeout(realtimeTimer)
  realtimeTimer = null
  requestRealtimeLoad(ctx)
}

/** A use of the window: only re-plans when it ends an unattended spell (cheap otherwise). */
function onInteraction(): void {
  const wasAttended = Date.now() - lastInteractionAt < ATTENDED_WINDOW_MS
  lastInteractionAt = Date.now()
  if (!wasAttended) onWindowFocus()
}

if (typeof window !== 'undefined') {
  // Back from a paused spell: a change kept while paused is read now.
  onIdleResume(() => {
    const ctx = pendingRealtimeCtx
    if (!ctx) return
    // A planned read waits on the unattended interval: re-plan it as attended (catch up now).
    if (realtimeTimer) return onWindowFocus()
    // A change kept while paused had no timer: read it now.
    lastInteractionAt = Date.now()
    requestRealtimeLoad(ctx)
  })
  window.addEventListener('focus', onWindowFocus)
  for (const type of ['pointerdown', 'keydown', 'wheel', 'touchstart'] as const) {
    window.addEventListener(type, onInteraction, { passive: true, capture: true })
  }
}

/** The context the `live` caller last asked for; `refreshNavCounts` reuses it. */
let liveCtx: LoadContext | null = null

/**
 * A context change (team or app) starts at most one nav-meta load per this interval; the newest
 * context still loads once it has passed. Another tab of the same browser that keeps switching
 * the shared team flips the context back and forth (A, B, A, …): each flip is a key that is
 * neither loaded nor in flight, so before this every flip started a full nav-meta fan-out
 * (2026-12-06, the same churn that drove the Security page's read storm).
 */
const CONTEXT_CHANGE_MIN_INTERVAL_MS = 1_000
let lastContextLoadAt = 0
let contextTimer: ReturnType<typeof setTimeout> | null = null

/** Load for `ctx` unless that exact context is already loaded or loading. */
function requestLoad(ctx: LoadContext, fresh: boolean): void {
  liveCtx = ctx
  if (!fresh && (loadedKey === ctx.key || inflightKey === ctx.key)) return
  if (fresh && inflightKey === ctx.key) {
    // A load for this context is running; refresh once it lands.
    rerun = { ctx, fresh: true }
    return
  }
  if (!fresh) {
    const wait = lastContextLoadAt + CONTEXT_CHANGE_MIN_INTERVAL_MS - Date.now()
    if (wait > 0) {
      // Too soon after the last context load: load the newest context once the interval passes.
      if (!contextTimer) {
        contextTimer = setTimeout(() => {
          contextTimer = null
          if (liveCtx) requestLoad(liveCtx, false)
        }, wait)
      }
      return
    }
    lastContextLoadAt = Date.now()
  }
  void runLoad(ctx, fresh)
}

/**
 * Re-read the sidebar counters now, bypassing the server's short cache.
 * Realtime moves most badges on its own, but some tables (lessons,
 * mistake_clusters, …) are not in the realtime publication, so a page that
 * changes them calls this after its own reload. No-op before Layout loaded.
 */
export function refreshNavCounts(): void {
  if (liveCtx) requestLoad(liveCtx, true)
}

/**
 * Sidebar counters, shared across every caller.
 *
 * The `live` caller (Layout, exactly one) owns loading: it says which slices
 * the visible sidebar and page need (`slices`, null = all) and subscribes to
 * realtime. Every other caller only reads the shared snapshot, so a second
 * reader never starts a second request set.
 */
/**
 * The shared counts as they stand, without loading or subscribing to realtime: for a surface
 * (the app switcher) that only reads what Layout's live instance already fetched.
 */
export function useNavCountsSnapshot(): NavCounts {
  return useSyncExternalStore(subscribe, () => snapshot, () => INITIAL)
}

export function useNavCounts(
  opts: { live?: boolean; slices?: readonly string[] | null } = {},
): NavCounts {
  const counts = useSyncExternalStore(subscribe, () => snapshot, () => INITIAL)
  const { isSuperAdmin, has: hasFeature, loading: entitlementsLoading } = useEntitlements()
  const inventoryEnabled = hasFeature('inventory_v2')
  const activeProjectSignal = useActiveProjectSignal()
  const activeOrgSignal = useActiveOrgSignal()
  const live = opts.live === true
  const slices = opts.slices ?? null
  const slicesKey = slices ? [...slices].sort().join(',') : '*'
  const key = `${activeOrgSignal}|${activeProjectSignal}|${inventoryEnabled ? 1 : 0}|${isSuperAdmin ? 1 : 0}|${slicesKey}`

  useEffect(() => {
    // Wait for entitlements: they decide the include list, and loading before
    // them sent a second full nav-meta request once they landed (measured on
    // prod 2026-10-16: nav-meta at 1.8 s and again at 6.8 s, ~5 s each).
    if (!live || entitlementsLoading) return
    requestLoad({ key, inventoryEnabled, isSuperAdmin, slices }, false)
    // `slices` is captured through `key` (slicesKey).
  }, [live, key, inventoryEnabled, isSuperAdmin, entitlementsLoading])

  useRealtimeReload(
    NAV_COUNT_TABLES,
    () => {
      requestRealtimeLoad({ key, inventoryEnabled, isSuperAdmin, slices })
    },
    { debounceMs: 1500, enabled: live },
  )

  return counts
}

export function toneForBacklog(n: number): HealthTone {
  if (n === 0) return 'ok'
  if (n <= 5) return 'warn'
  return 'danger'
}

export function toneForFailed(n: number): HealthTone {
  if (n === 0) return 'ok'
  if (n <= 2) return 'warn'
  return 'danger'
}
