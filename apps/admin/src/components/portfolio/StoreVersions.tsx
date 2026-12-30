/**
 * FILE: apps/admin/src/components/portfolio/StoreVersions.tsx
 * PURPOSE: Which version of an app each store has, and what state a newer one is in (the owner,
 *          2026-12-30: "how do i check the versions of all apps on appstore and google play - are
 *          they updated or released or reviewed"). One row per phone app on All apps > Releases,
 *          and the same lines on one app's App stores tab.
 *
 * Each line says how old its reading is. A store that was not read says "Not checked" and why;
 * an app with no phone app is not listed. The states come from _shared/store-versions.ts.
 */

import { Link } from 'react-router-dom'
import { BrandIcon } from '../ui/BrandIcon'
import { RelativeTime } from '../ui'
import { ProjectFavicon } from '../ProjectFavicon'
import { StatusPill, type RunStatus } from '../signal/StatusMark'
import type { IconFor } from './AppIconChips'

interface StoreVersion {
  version: string | null
  state: string
  rolloutPct: number | null
}

export interface StoreLine {
  store: 'app_store' | 'google_play'
  status: 'read' | 'not_checked' | 'not_connected'
  readAt: string | null
  reason: string | null
  reviewKnown: boolean
  live: StoreVersion | null
  next: StoreVersion | null
}

interface StoreApp {
  projectId: string
  name: string
  stores?: StoreLine[]
}

/** rank: 0 something is wrong, 1 your step is next, 2 the store is working on it, 3 nothing to do. */
const STATE: Record<string, { label: string; status: RunStatus; rank: number }> = {
  released: { label: 'Released', status: 'passed', rank: 3 },
  for_everyone: { label: 'Full release, review not checked', status: 'idle', rank: 3 },
  rolling_out: { label: 'Rolling out', status: 'running', rank: 2 },
  halted: { label: 'Halted at', status: 'paused', rank: 0 },
  waiting_for_review: { label: 'Waiting for review', status: 'waiting', rank: 2 },
  export_check: { label: 'Waiting for the export check', status: 'waiting', rank: 2 },
  queued: { label: 'Queued for review', status: 'waiting', rank: 2 },
  in_review: { label: 'In review', status: 'running', rank: 2 },
  rejected: { label: 'Rejected', status: 'failed', rank: 0 },
  text_rejected: { label: 'Store text rejected', status: 'failed', rank: 0 },
  build_refused: { label: 'Build refused', status: 'failed', rank: 0 },
  withdrawn: { label: 'Taken back from review', status: 'paused', rank: 1 },
  part_accepted: { label: 'Accepted, another item was not', status: 'slow', rank: 1 },
  approved: { label: 'Approved, not released', status: 'waiting', rank: 1 },
  approved_held: { label: 'Approved, Apple holds it', status: 'waiting', rank: 2 },
  going_live: { label: 'Approved, going live', status: 'running', rank: 2 },
  preparing: { label: 'Preparing', status: 'idle', rank: 2 },
  not_sent: { label: 'Not sent for review yet', status: 'waiting', rank: 1 },
  draft: { label: 'Draft', status: 'idle', rank: 2 },
}
const UNKNOWN = { label: 'State not known', status: 'idle' as RunStatus, rank: 2 }

const STORE = {
  app_store: { name: 'App Store', brand: 'appstoreconnect' },
  google_play: { name: 'Google Play', brand: 'googleplay' },
}
const CONNECT_PATH = '/portfolio?tab=spend#portfolio-connectors'
/** Stores are read once a day: after two days a read was missed. */
const OLD_MS = 48 * 3600_000

/** @internal Exported for StoreVersions.test.tsx: what needs you first, then by name. */
export function sortStoreApps<T extends StoreApp>(apps: readonly T[]): T[] {
  const rank = (a: T) => Math.min(3, ...(a.stores ?? []).map((l) => (l.next ? (STATE[l.next.state] ?? UNKNOWN).rank : 3)))
  return [...apps].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name))
}

function Version({ value }: { value: StoreVersion }) {
  const state = STATE[value.state] ?? UNKNOWN
  return (
    <span className="flex flex-wrap items-center gap-x-2">
      {value.version && <span className="font-semibold tabular-nums text-fg">{value.version}</span>}
      <StatusPill status={state.status} label={value.rolloutPct === null ? state.label.replace(/ at$/, '') : `${state.label} ${value.rolloutPct}%`} />
    </span>
  )
}

function ReadAge({ at, failed }: { at: string; failed: boolean }) {
  const old = Date.now() - Date.parse(at) > OLD_MS
  return (
    <span className={`text-xs ${old ? 'font-semibold text-st-waiting-ink' : 'text-fg-muted'}`}>
      {failed ? 'tried' : old ? 'Old reading:' : 'read'} <RelativeTime value={at} />
    </span>
  )
}

function StoreCell({ line }: { line: StoreLine }) {
  const store = STORE[line.store]
  return (
    <div className="flex min-w-0 items-start gap-2 text-xs" data-testid={`store-line-${line.store}`} data-status={line.status}>
      <span className="inline-flex w-28 shrink-0 items-center gap-1.5 whitespace-nowrap text-fg-secondary">
        <BrandIcon brand={store.brand} size={14} decorative />
        {store.name}
      </span>
      <span className="flex min-w-0 flex-col gap-0.5">
        {line.status === 'read' && (
          <>
            {line.live && <Version value={line.live} />}
            {line.next && <Version value={line.next} />}
            {!line.live && !line.next && <span className="text-fg-muted">No version yet</span>}
          </>
        )}
        {line.status === 'not_checked' && (
          <>
            <StatusPill status="idle" label="Not checked" />
            {line.reason && <span className="wrap-break-word text-fg-muted">{line.reason}</span>}
          </>
        )}
        {line.status === 'not_connected' && (
          <span className="flex flex-wrap items-center gap-x-2">
            <StatusPill status="idle" label="Not connected" />
            <Link to={CONNECT_PATH} className="text-link hover:underline">Connect {store.name}</Link>
          </span>
        )}
        {line.readAt && <ReadAge at={line.readAt} failed={line.status === 'not_checked'} />}
      </span>
    </div>
  )
}

export function StoreVersions({ apps, iconFor }: { apps: readonly StoreApp[]; /** Leave out for a single app: its row then has no name. */ iconFor?: IconFor }) {
  const shown = sortStoreApps(apps.filter((a) => a.stores?.length))
  if (shown.length === 0) {
    return (
      <p className="text-xs text-fg-muted" data-testid="store-versions-none">
        See the version and review state of a phone app here. <Link to={CONNECT_PATH} className="text-link hover:underline">Connect a store</Link>
      </p>
    )
  }
  const reviewUnknown = shown.some((a) => a.stores!.some((l) => l.status === 'read' && !l.reviewKnown))
  return (
    <div className="flex flex-col gap-1.5" data-testid="store-versions">
      <ul className="flex flex-col divide-y divide-edge-subtle">
        {shown.map((a) => (
          <li key={a.projectId} className={`grid grid-cols-1 gap-x-4 gap-y-1.5 py-2 ${iconFor ? 'md:grid-cols-[12rem_1fr_1fr]' : 'md:grid-cols-2'}`}>
            {iconFor && (
              <span className="flex min-w-0 items-center gap-2 self-start text-xs font-semibold text-fg">
                <ProjectFavicon {...iconFor(a.projectId)} size={16} />
                <span className="min-w-0 truncate" title={a.name}>{a.name}</span>
              </span>
            )}
            {a.stores!.map((l) => <StoreCell key={l.store} line={l} />)}
          </li>
        ))}
      </ul>
      {reviewUnknown && (
        <p className="text-xs text-fg-secondary" data-testid="store-review-unknown">
          Google did not say if its review is finished. A full release can still wait for it.
        </p>
      )}
      <p className="text-xs text-fg-muted">Both stores are read once a day.</p>
    </div>
  )
}
