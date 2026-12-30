/**
 * FILE: apps/admin/src/components/anti-gaming/EventLog.tsx
 * PURPOSE: Every flag and unflag, newest first: when, what, why, and which reporter and address. Identical
 *          events of one day are one line that opens to each time it happened.
 */

import { useMemo, useState, type ReactNode } from 'react'
import { consoleDate } from '../../lib/format'
import { flagReason, flagReasonLine } from '../../lib/flagReason'
import { shortReporterKey } from '../../lib/reporterKey'
import { ConfigHelp } from '../ConfigHelp'
import { IconChevronDown } from '../icons'
import { StatusGlyph, type SignalTone } from '../signal/StatusGlyph'
import { TableSkeleton } from '../skeletons/TableSkeleton'
import { Btn, FilterSelect, RelativeTime } from '../ui'

export interface AntiGamingEvent {
  id: string
  project_id: string
  reporter_token_hash: string
  device_fingerprint: string | null
  ip_address: string | null
  event_type: 'multi_account' | 'velocity_anomaly' | 'manual_flag' | 'unflag'
  reason: string | null
  created_at: string
}

const EVENT_TONE: Record<AntiGamingEvent['event_type'], SignalTone> = {
  multi_account: 'warn',
  velocity_anomaly: 'danger',
  manual_flag: 'danger',
  unflag: 'ok',
}

/** Sentence case, as status words read on every other page (fresh-user audit 2026-11-15). */
const EVENT_LABEL: Record<AntiGamingEvent['event_type'], string> = {
  multi_account: 'Multi-account',
  velocity_anomaly: 'Too many reports',
  manual_flag: 'Flagged by hand',
  unflag: 'Unflagged',
}

function eventLabel(type: string): string {
  return (EVENT_LABEL as Record<string, string | undefined>)[type] ?? type.replace(/_/g, ' ')
}

const EVENT_TYPES = Object.keys(EVENT_LABEL)
const PREVIEW_ROWS = 10

interface EventGroup {
  key: string
  event_type: AntiGamingEvent['event_type']
  reason: string | null
  tokens: string[]
  ip_address: string | null
  first_at: string
  last_at: string
  events: AntiGamingEvent[]
}

/** One line per type, reason, address and day; or one line per event. */
export function groupEvents(events: readonly AntiGamingEvent[], identical = true): EventGroup[] {
  const map = new Map<string, EventGroup>()
  for (const e of events) {
    const key = identical ? `${e.event_type}|${e.reason ?? ''}|${e.ip_address ?? ''}|${e.created_at.slice(0, 10)}` : e.id
    const g = map.get(key)
    if (g) {
      g.events.push(e)
      if (!g.tokens.includes(e.reporter_token_hash)) g.tokens.push(e.reporter_token_hash)
      if (e.created_at < g.first_at) g.first_at = e.created_at
      if (e.created_at > g.last_at) g.last_at = e.created_at
    } else {
      map.set(key, {
        key,
        event_type: e.event_type,
        reason: e.reason,
        tokens: [e.reporter_token_hash],
        ip_address: e.ip_address,
        first_at: e.created_at,
        last_at: e.created_at,
        events: [e],
      })
    }
  }
  return [...map.values()].sort((a, b) => (a.last_at < b.last_at ? 1 : -1))
}

function EventLine({ group: g, open, onToggle }: { group: EventGroup; open: boolean; onToggle: () => void }) {
  const many = g.events.length > 1
  // The label says the kind already; a flag set by hand gives the reason in full.
  const why = g.event_type === 'velocity_anomaly' || g.event_type === 'multi_account' ? flagReason(g.reason)?.alone : flagReasonLine(g.reason)
  const line: ReactNode = (
    <>
      <span className="flex min-w-0 flex-wrap items-center gap-x-2 text-sm">
        <span className="inline-flex shrink-0 items-center gap-1.5 font-semibold text-fg">
          <StatusGlyph tone={EVENT_TONE[g.event_type] ?? 'off'} /> {eventLabel(g.event_type)}
        </span>
        <span className="min-w-0 text-fg-secondary wrap-break-word">{why ?? 'No reason given'}</span>
        {many ? <span className="ml-auto shrink-0 font-semibold tabular-nums text-fg"><span aria-hidden="true">× {g.events.length}</span><span className="sr-only">{g.events.length} times</span></span> : null}
      </span>
      <span className="flex flex-wrap items-center gap-x-3 text-xs text-fg-secondary">
        <span title={many ? `First: ${consoleDate(g.first_at, { time: true })}\nLast: ${consoleDate(g.last_at, { time: true })}` : undefined}>
          <RelativeTime value={g.last_at} />
        </span>
        <span title={g.tokens.join(', ')}>
          {g.tokens.length === 1 ? <>Token <code>{shortReporterKey(g.tokens[0]!)}</code></> : `${g.tokens.length} tokens`}
        </span>
        {g.ip_address ? <code>{g.ip_address}</code> : null}
      </span>
    </>
  )
  return (
    <li className="border-b border-rule-subtle last:border-b-0" data-testid="anti-gaming-event">
      {many ? (
        <button type="button" aria-expanded={open} onClick={onToggle} className="flex w-full items-center gap-3 py-2 text-left hover:bg-surface-overlay/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/60">
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">{line}</span>
          <IconChevronDown size={14} className={`shrink-0 text-fg-muted motion-safe:transition-transform ${open ? 'rotate-180' : ''}`} />
        </button>
      ) : (
        <div className="flex flex-col gap-0.5 py-2">{line}</div>
      )}
      {many && open ? (
        <ul className="flex flex-col gap-0.5 pb-2 pl-4.5 text-xs tabular-nums text-fg-secondary">
          {[...g.events].sort((a, b) => (a.created_at < b.created_at ? 1 : -1)).map((e) => (
            <li key={e.id}>
              {consoleDate(e.created_at, { time: true })} · event <code>{e.id.slice(0, 8)}</code>
            </li>
          ))}
        </ul>
      ) : null}
    </li>
  )
}

export function EventLog({ events, loading, type, onType }: {
  events: readonly AntiGamingEvent[]
  /** The first read has not answered yet. */
  loading: boolean
  type: string
  onType: (type: string) => void
}) {
  const [identical, setIdentical] = useState(true)
  const [open, setOpen] = useState<string | null>(null)
  const [all, setAll] = useState(false)
  const groups = useMemo(() => groupEvents(events, identical), [events, identical])
  const none = events.length === 0 && !type
  return (
    <section id="anti-gaming-events" aria-label="Recent events" className="flex min-w-0 scroll-mt-4 flex-col gap-2" data-dav-anchor="anti-gaming:verify">
      <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2">
        <h3 className="section-title mr-auto">
          Recent events {none ? null : <span className="text-sm font-normal tabular-nums text-fg-secondary">{events.length}</span>}
        </h3>
        {none ? null : (
          <>
            <span className="inline-flex items-center gap-1.5 text-sm text-fg-secondary">
              <label className="inline-flex cursor-pointer items-center gap-1.5">
                <input type="checkbox" checked={identical} onChange={(e) => setIdentical(e.target.checked)} className="size-3.5 accent-brand" />
                Group identical
              </label>
              <ConfigHelp helpId="anti-gaming.aggregate_identical" />
            </span>
            <FilterSelect label="types" aria-label="Type" value={type} options={EVENT_TYPES} optionLabel={eventLabel} onChange={(e) => onType(e.currentTarget.value)} />
          </>
        )}
      </div>
      {/* Loading is not "none yet" (N4): the empty line said "No anti-gaming events yet." before the
          first read answered (Screens check r8, run f27bd011, /anti-gaming). */}
      {loading ? (
        <TableSkeleton rows={4} columns={3} showFilters={false} label="Loading events" />
      ) : events.length === 0 ? (
        <p className="text-sm text-fg-secondary" data-testid="anti-gaming-empty-line">
          {type ? 'No events of this type.' : 'No events yet. One is kept each time a device is flagged or unflagged.'}
        </p>
      ) : (
        <ul aria-label="Events" className="border-t border-rule-subtle">
          {(all ? groups : groups.slice(0, PREVIEW_ROWS)).map((g) => (
            <EventLine key={g.key} group={g} open={open === g.key} onToggle={() => setOpen(open === g.key ? null : g.key)} />
          ))}
        </ul>
      )}
      {groups.length > PREVIEW_ROWS ? (
        <Btn kind="open" glyph="down" variant="ghost" size="sm" className="self-start" onClick={() => setAll((v) => !v)}>
          {all ? `Show first ${PREVIEW_ROWS}` : `Show all ${groups.length}`}
        </Btn>
      ) : null}
    </section>
  )
}
