/**
 * FILE: apps/admin/src/components/ActivityDrawer.tsx
 * PURPOSE: Live-updating activity drawer (fix_events realtime): one row per fix, named by its
 *          report, with its state as a dot and a word; counts on one line; text tabs; search;
 *          unread badge via localStorage. History opens per fix (owner 2026-12-06).
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { apiFetch } from '../lib/supabase'
import { useRealtimeReload } from '../lib/realtime'
import { useActiveProjectId } from './ProjectSwitcher'
import { Drawer } from './Drawer'
import { RelativeTime, Loading } from './ui'
import { debugLog, debugWarn } from '../lib/debug'
import { fixDeepLinkPath } from '../lib/fixDeepLink'
import { consoleDate } from '../lib/format'

type EventKind =
  | 'dispatched'
  | 'branch'
  | 'commit'
  | 'pr_opened'
  | 'ci_resolved'
  | 'completed'
  | 'failed'
  | 'started'
  | 'ci_started'
  | 'pr_state_changed'
  | 'reviewed'
  | 'followup'

interface ActivityEvent {
  at: string
  kind: EventKind
  fix_attempt_id: string
  report_id: string
  /** The report's title (server, 2026-12-06); null from an older server or an untitled report. */
  report_title?: string | null
  branch: string | null
  pr_url: string | null
  pr_number: number | null
  label: string
  detail?: string | null
  status?: 'ok' | 'fail' | 'pending'
}

/** What each event says in a fix's history. */
const KIND_CAPTION: Record<EventKind, string> = {
  dispatched: 'Fix started',
  started: 'Started',
  branch: 'Branch',
  commit: 'Commit',
  pr_opened: 'PR opened',
  ci_started: 'CI started',
  ci_resolved: 'CI resolved',
  pr_state_changed: 'PR state',
  reviewed: 'AI review',
  followup: 'Review changes',
  completed: 'Completed',
  failed: 'Failed',
}

const LAST_SEEN_KEY = 'mushi:activity:last-seen:v1'

function readLastSeen(): number {
  if (typeof window === 'undefined') return 0
  try {
    const raw = window.localStorage.getItem(LAST_SEEN_KEY)
    return raw ? Number(raw) || 0 : 0
  } catch {
    // Safari private mode / locked-down storage: treat as "nothing seen yet"
    // so the unread badge stays benign rather than crashing the sidebar.
    return 0
  }
}

function writeLastSeen(ts: number) {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(LAST_SEEN_KEY, String(ts))
  } catch {
    // localStorage write can fail in private mode — badge just won't
    // persist across reloads, which is a soft degradation users won't
    // notice in normal flow.
  }
}

interface Props {
  open: boolean
  onClose: () => void
  /** Called whenever unread count changes so the top-bar trigger can
   *  light up its badge. Omit if the parent doesn't need to know. */
  onUnreadChange?: (unread: number) => void
}

type ActivityFilter = 'all' | 'active' | 'failed' | 'pr'

const FILTERS: { id: ActivityFilter; label: string; hint: string }[] = [
  { id: 'all',    label: 'All',    hint: 'Every fix in the feed' },
  { id: 'active', label: 'Active', hint: 'Fixes still running, in review or in CI' },
  { id: 'failed', label: 'Failed', hint: 'Fixes that failed or whose checks failed' },
  { id: 'pr',     label: 'PRs',    hint: 'Fixes with a pull request' },
]

// ─── Time bucketing ───────────────────────────────────────────────────────
//
// Same scheme Inbox + Reports use: anchor on "now" and walk back. The
// boundaries are stamped once per render so a long-open drawer doesn't
// silently re-shuffle events into the wrong bucket as the wall clock
// crosses midnight (we *want* them to re-bucket, but only when the
// realtime reload triggers a render — not mid-scroll).

type Bucket = 'now' | 'today' | 'yesterday' | 'week' | 'earlier'

const BUCKET_LABEL: Record<Bucket, string> = {
  now:       'Right now',
  today:     'Today',
  yesterday: 'Yesterday',
  week:      'Earlier this week',
  earlier:   'Earlier',
}

function bucketFor(at: string, now: Date): Bucket {
  const ts = new Date(at).getTime()
  const diffMs = now.getTime() - ts
  if (diffMs < 5 * 60_000) return 'now' // within last 5 minutes
  const evDate = new Date(ts)
  const isSameDay =
    evDate.getFullYear() === now.getFullYear() &&
    evDate.getMonth() === now.getMonth() &&
    evDate.getDate() === now.getDate()
  if (isSameDay) return 'today'
  // Yesterday: anywhere within the previous local day window.
  const yesterday = new Date(now)
  yesterday.setDate(yesterday.getDate() - 1)
  const isYesterday =
    evDate.getFullYear() === yesterday.getFullYear() &&
    evDate.getMonth() === yesterday.getMonth() &&
    evDate.getDate() === yesterday.getDate()
  if (isYesterday) return 'yesterday'
  if (diffMs < 7 * 24 * 60 * 60 * 1000) return 'week'
  return 'earlier'
}

/** How long a closed drawer waits before reading the feed for its badge. */
const CLOSED_FEED_DELAY_MS = 6_000
/** Closed drawer: realtime reloads of the feed, at most one per this window. */
const CLOSED_FEED_RELOAD_MS = 60_000

export function ActivityDrawer({ open, onClose, onUnreadChange }: Props) {
  const activeProjectId = useActiveProjectId()
  const [events, setEvents] = useState<ActivityEvent[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  // Heartbeat: timestamp of the last successful sync (initial fetch OR
  // realtime-triggered reload). Used so an empty feed visibly says
  // "● Connected · synced 4s ago" instead of just "Quiet on the
  // pipeline" — operators were reading the empty state as "broken".
  const [lastSyncAt, setLastSyncAt] = useState<string | null>(null)
  const [filter, setFilter] = useState<ActivityFilter>('all')
  const [search, setSearch] = useState('')
  const [expandedKey, setExpandedKey] = useState<string | null>(null)
  const lastSeenRef = useRef<number>(readLastSeen())
  // Latest-wins guard for in-flight activity fetches. If the user switches
  // projects (or realtime fires a reload) while a previous response is still
  // resolving, we drop the stale result rather than flashing the wrong feed.
  const activeProjectIdRef = useRef(activeProjectId)
  activeProjectIdRef.current = activeProjectId

  const load = useCallback(async () => {
    if (!activeProjectId) {
      setEvents([])
      setLoading(false)
      return
    }
    setError(null)
    // Snapshot the project id at request-start; a slower response for a
    // previously active project must not overwrite state after the user
    // (or realtime reload) has switched projects.
    const requestedProjectId = activeProjectId
    debugLog('activity', 'Fetching live activity feed', {
      endpoint: `/v1/admin/repo/activity`,
      projectId: activeProjectId,
    })
    const res = await apiFetch<{ events: ActivityEvent[] }>(
      `/v1/admin/repo/activity?project_id=${encodeURIComponent(activeProjectId)}&limit=50`,
    )
    if (requestedProjectId !== activeProjectIdRef.current) return
    if (res.ok && res.data) {
      debugLog('activity', `Feed loaded — ${res.data.events.length} events`, {
        projectId: activeProjectId,
        eventCount: res.data.events.length,
      })
      setEvents(res.data.events)
      // Stamp heartbeat on every successful response (including empty
      // feeds) so the connection indicator stays trustworthy whether or
      // not anything new actually streamed in.
      setLastSyncAt(new Date().toISOString())
    } else {
      debugWarn('activity', 'Feed fetch failed', { error: res.error?.message })
      setError(res.error?.message ?? 'Failed to load activity')
    }
    setLoading(false)
  }, [activeProjectId])

  // Closed, the feed only feeds the trigger's unread badge, so it waits until
  // the page's own reads are done instead of joining the cold-start burst
  // (each API call boots its own isolate; ten at once slow every one).
  // Opening the drawer loads at once.
  const openRef = useRef(open)
  openRef.current = open
  const loadedForRef = useRef<string | null>(null)
  useEffect(() => {
    loadedForRef.current = null
    setLoading(true)
    if (openRef.current) {
      loadedForRef.current = activeProjectId
      void load()
      return
    }
    const timer = setTimeout(() => {
      // Opening the drawer meanwhile already loaded this project's feed.
      if (loadedForRef.current === activeProjectId) return
      loadedForRef.current = activeProjectId
      void load()
    }, CLOSED_FEED_DELAY_MS)
    return () => clearTimeout(timer)
  }, [load, activeProjectId])
  useEffect(() => {
    if (open && loadedForRef.current !== activeProjectId) {
      loadedForRef.current = activeProjectId
      void load()
    }
  }, [open, load, activeProjectId])

  // Realtime: fix_events is the canonical stream; fix_attempts covers
  // legacy fixes that pre-date the events table. Either change triggers
  // a full reload rather than diff-merging — the response is small
  // (≤50 rows) and the API server-side-derives events for legacy rows.
  // Closed, the feed only feeds the unread badge: at most one reload a
  // minute. Every fix_events write reloaded it within 400 ms, open or not;
  // with agents running that was /repo/activity about 7 times a minute per
  // open console (715 calls in 100 minutes, 2026-10-31). Open stays live.
  // Only this app's rows (P1.10, 2026-12-06): every console listened to every project's fix rows.
  useRealtimeReload(
    ['fix_events', 'fix_attempts'],
    load,
    open
      ? { debounceMs: 400, projectId: activeProjectId, enabled: Boolean(activeProjectId) }
      : { debounceMs: CLOSED_FEED_RELOAD_MS, maxWaitMs: CLOSED_FEED_RELOAD_MS, projectId: activeProjectId, enabled: Boolean(activeProjectId) },
  )

  // Notify the trigger + mark everything seen when the drawer opens.
  //
  // Unread is computed inline (not via useMemo) because it depends on both
  // `events` AND `lastSeenRef.current`. A memo keyed on `events` alone would
  // hold the pre-open count after the drawer opens (which bumps the ref) and
  // then closes without new events — the badge would flash back to the old
  // value even though the user just saw everything.
  useEffect(() => {
    if (open) {
      onUnreadChange?.(0)
      if (events[0]) {
        const newest = new Date(events[0].at).getTime()
        if (newest > lastSeenRef.current) {
          lastSeenRef.current = newest
          writeLastSeen(newest)
        }
      }
      return
    }
    const unread = events.reduce(
      (count, e) => (new Date(e.at).getTime() > lastSeenRef.current ? count + 1 : count),
      0,
    )
    onUnreadChange?.(unread)
  }, [open, events, onUnreadChange])

  // ─── Derived view state ────────────────────────────────────────────────
  // One row per fix (owner 2026-12-06): the server returns events newest-first, so the first
  // event seen for a fix is its latest state and the rest are its history. Counts are one
  // inline line: active fixes, failed fixes, PRs opened today.
  const groups = useMemo(() => groupByFix(events), [events])
  const counts = useMemo(() => {
    const dayStart = new Date()
    dayStart.setHours(0, 0, 0, 0)
    let active = 0
    let failed = 0
    let prsToday = 0
    for (const g of groups) {
      const state = fixState(g.latest)
      if (state.word === 'Failed' || state.word === 'Checks failed') failed++
      else if (state.word !== 'Done') active++
      if (g.events.some((e) => e.kind === 'pr_opened' && new Date(e.at).getTime() >= dayStart.getTime())) prsToday++
    }
    return { active, failed, prsToday }
  }, [groups])

  // Filter + search over whole fixes. Search reads the report title, PR number and event labels.
  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    return groups.filter((g) => {
      const state = fixState(g.latest)
      if (filter === 'active' && (state.word === 'Done' || state.word === 'Failed' || state.word === 'Checks failed')) return false
      if (filter === 'failed' && state.word !== 'Failed' && state.word !== 'Checks failed') return false
      if (filter === 'pr' && !g.latest.pr_url) return false
      if (q) {
        const haystack = [fixTitle(g.latest), g.latest.pr_number ? `#${g.latest.pr_number}` : '', ...g.events.map((e) => e.label)]
          .join(' ')
          .toLowerCase()
        if (!haystack.includes(q)) return false
      }
      return true
    })
  }, [groups, filter, search])

  // Plain time headings ("Today", "Yesterday") over the fixes, by their latest event.
  const buckets = useMemo(() => {
    const now = new Date()
    const map = new Map<Bucket, FixGroup[]>()
    for (const g of filtered) {
      const b = bucketFor(g.latest.at, now)
      const list = map.get(b)
      if (list) list.push(g)
      else map.set(b, [g])
    }
    const order: Bucket[] = ['now', 'today', 'yesterday', 'week', 'earlier']
    return order.flatMap((b) => {
      const list = map.get(b)
      return list && list.length > 0 ? [{ bucket: b, groups: list }] : []
    })
  }, [filtered])

  return (
    <Drawer
      open={open}
      onClose={onClose}
      width="md"
      ariaLabel="Live activity"
      title="Live activity"
      headerAction={
        <button
          type="button"
          onClick={() => void load()}
          disabled={loading}
          className="tap text-xs font-medium text-fg-secondary hover:text-fg motion-safe:transition-opacity disabled:opacity-50 focus-visible:outline-none focus-visible:underline"
          title="Reload activity feed"
        >
          Reload
        </button>
      }
    >
      <div className="min-w-0 space-y-3 px-4 py-3" data-testid="activity-body">
        {!loading && !error && (
          <p className="flex flex-wrap items-center gap-x-1.5 text-xs text-fg-secondary tabular-nums" data-testid="activity-counts">
            <span className="inline-flex items-center gap-1" title={lastSyncAt ? `Synced ${consoleDate(lastSyncAt, { time: true })}` : undefined}>
              <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-ok" />
              Live
            </span>
            {events.length > 0 && (
              <span>
                · {counts.active} active · {counts.failed} failed · {counts.prsToday} {counts.prsToday === 1 ? 'PR' : 'PRs'} today
              </span>
            )}
          </p>
        )}

        {!loading && !error && events.length > 0 && (
          <div className="space-y-2">
            <div role="tablist" aria-label="Filter activity" className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
              {FILTERS.map((f) => {
                const active = filter === f.id
                return (
                  <button
                    key={f.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setFilter(f.id)}
                    title={f.hint}
                    className={`border-b-2 pb-0.5 max-sm:min-h-10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/50 ${
                      active ? 'border-brand font-medium text-fg' : 'border-transparent text-fg-muted hover:text-fg'
                    }`}
                  >
                    {f.label}
                  </button>
                )
              })}
            </div>
            <label className="block">
              <span className="sr-only">Search activity</span>
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Find a fix or PR"
                className="w-full max-sm:min-h-10 rounded-sm border border-edge-subtle bg-surface-raised px-2 py-1.5 text-sm text-fg placeholder:text-fg-faint focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-brand/40"
              />
            </label>
          </div>
        )}

        {loading && <Loading text="Loading activity…" />}
        {!loading && error && <p role="alert" className="text-xs text-danger">{error}</p>}
        {!loading && !error && events.length === 0 && (
          <p className="text-xs text-fg-muted">
            No recent activity. A fix, a PR or a CI result shows up here the moment it happens.
          </p>
        )}
        {!loading && !error && events.length > 0 && filtered.length === 0 && (
          <p className="text-xs text-fg-muted">
            No fix matches.{' '}
            <button
              type="button"
              onClick={() => {
                setFilter('all')
                setSearch('')
              }}
              className="font-medium text-fg-secondary underline underline-offset-2 hover:text-fg"
            >
              Show all
            </button>
          </p>
        )}

        {!loading && !error && buckets.map((b) => (
          <section key={b.bucket} aria-labelledby={`activity-bucket-${b.bucket}`}>
            <h3 id={`activity-bucket-${b.bucket}`} className="mb-1 text-xs font-semibold text-fg-secondary">
              {BUCKET_LABEL[b.bucket]}
            </h3>
            <ul className="divide-y divide-edge-subtle/60">
              {b.groups.map((g) => (
                <FixRow
                  key={g.fixId}
                  group={g}
                  isNew={new Date(g.latest.at).getTime() > lastSeenRef.current}
                  expanded={expandedKey === g.fixId}
                  onToggle={() => setExpandedKey((cur) => (cur === g.fixId ? null : g.fixId))}
                />
              ))}
            </ul>
          </section>
        ))}
      </div>
    </Drawer>
  )
}

// ─── One row per fix ──────────────────────────────────────────────────────

interface FixGroup {
  fixId: string
  /** The newest event: the fix's state now. */
  latest: ActivityEvent
  /** Every event of the fix, newest first. */
  events: ActivityEvent[]
}

function groupByFix(events: ActivityEvent[]): FixGroup[] {
  const byFix = new Map<string, FixGroup>()
  for (const e of events) {
    const g = byFix.get(e.fix_attempt_id)
    if (g) g.events.push(e)
    else byFix.set(e.fix_attempt_id, { fixId: e.fix_attempt_id, latest: e, events: [e] })
  }
  return [...byFix.values()]
}

/** A fix's name: its report's title, never its branch (bugfix/MUSHI-<uuid> reads as noise). */
function fixTitle(e: ActivityEvent): string {
  return e.report_title?.trim() || 'Untitled report'
}

/** The fix's state now, as a dot and a word. */
function fixState(e: ActivityEvent): { word: string; dot: string } {
  if (e.kind === 'failed') return { word: 'Failed', dot: 'bg-danger' }
  if (e.kind === 'completed') return { word: 'Done', dot: 'bg-ok' }
  if (e.kind === 'ci_resolved') return e.status === 'fail' ? { word: 'Checks failed', dot: 'bg-danger' } : { word: 'Checks passed', dot: 'bg-ok' }
  if (e.kind === 'ci_started') return { word: 'Checks running', dot: 'bg-warn' }
  if (e.kind === 'pr_opened' || e.kind === 'pr_state_changed' || e.kind === 'reviewed' || e.kind === 'followup') return { word: 'PR open', dot: 'bg-info' }
  return { word: 'Running', dot: 'bg-info' }
}

function FixRow({
  group,
  isNew,
  expanded,
  onToggle,
}: {
  group: FixGroup
  isNew: boolean
  expanded: boolean
  onToggle: () => void
}) {
  const { latest, events } = group
  const state = fixState(latest)
  return (
    <li className="group relative min-w-0 py-2 text-sm" data-testid="activity-fix-row">
      <div className="flex min-w-0 items-baseline gap-2">
        {/* New since you last looked: the title is bold, not a second dot beside the state's (shots 2026-12-06). */}
        <Link
          to={fixDeepLinkPath(group.fixId)}
          className={`min-w-0 flex-1 truncate text-fg hover:underline max-sm:inline-flex max-sm:min-h-10 max-sm:items-center ${isNew ? 'font-semibold' : 'font-medium'}`}
          title={fixTitle(latest)}
          data-new={isNew || undefined}
        >
          {fixTitle(latest)}
          {isNew && <span className="sr-only"> (new)</span>}
        </Link>
        <span className="inline-flex shrink-0 items-center gap-1 text-xs text-fg-secondary" data-testid="activity-fix-state">
          <span aria-hidden className={`h-1.5 w-1.5 rounded-full ${state.dot}`} />
          {state.word}
        </span>
      </div>
      <div className="mt-0.5 flex min-w-0 items-center gap-2 text-xs text-fg-muted">
        <RelativeTime value={latest.at} />
        <span aria-hidden>·</span>
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={expanded}
          className="hover:text-fg focus-visible:outline-none focus-visible:underline max-sm:inline-flex max-sm:min-h-10 max-sm:items-center"
        >
          {events.length} {events.length === 1 ? 'event' : 'events'} {expanded ? '▴' : '▾'}
        </button>
        {/* Actions show on hover or focus, so a row stays one name and one state. */}
        <span className="ml-auto flex shrink-0 gap-3 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 max-sm:opacity-100" data-testid="activity-fix-actions">
          <Link to={fixDeepLinkPath(group.fixId)} className="hover:text-fg hover:underline max-sm:inline-flex max-sm:min-h-10 max-sm:items-center">Open fix</Link>
          {latest.pr_url && (
            <a href={latest.pr_url} target="_blank" rel="noreferrer noopener" className="hover:text-fg hover:underline max-sm:inline-flex max-sm:min-h-10 max-sm:items-center">
              Open PR #{latest.pr_number ?? ''}
            </a>
          )}
        </span>
      </div>
      {expanded && (
        <ol className="mt-1.5 space-y-0.5 text-2xs text-fg-muted" aria-label="History">
          {events.map((e, i) => (
            <li key={`${e.at}-${e.kind}-${i}`} className="flex min-w-0 gap-2">
              <RelativeTime value={e.at} className="w-16 shrink-0" />
              <span className="min-w-0 truncate" title={e.detail && e.detail !== e.label ? e.detail : undefined}>
                {KIND_CAPTION[e.kind] ?? e.label}
                {e.kind === 'ci_resolved' && e.status === 'fail' ? ': failed' : ''}
              </span>
            </li>
          ))}
        </ol>
      )}
    </li>
  )
}
