/**
 * FILE: apps/admin/src/components/notifications/SentUpdates.tsx
 * PURPOSE: Every update sent to a reporter, newest first, with the one being read beside the list: what it
 *          said, whether it was opened, and exactly what the widget received.
 */

import { useState, type ReactNode } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { reporterLabel, sentRowTitle, sentTypeWord } from '../../lib/notificationsView'
import { PANE_FROM_REM } from '../../lib/pageLayout'
import { usePaneList, withParam } from '../../lib/usePaneList'
import { useWideBody } from '../../lib/useWideBody'
import { ConfigHelp } from '../ConfigHelp'
import { PageLoadError } from '../PageLoadError'
import { BugFactsBeside, Fact } from '../reports/BugFacts'
import { StatusGlyph } from '../signal/StatusGlyph'
import { TableSkeleton } from '../skeletons/TableSkeleton'
import { PaneBody } from '../split/PaneBody'
import { PaneGroup, PaneRow } from '../split/PaneList'
import { Btn, FilterSelect, LogBlock, RelativeTime } from '../ui'
import { TYPE_OPTIONS, type ReporterNotification } from './types'

function OpenedSign({ read }: { read: boolean }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-sm font-medium text-fg-secondary">
      <StatusGlyph tone={read ? 'ok' : 'off'} /> {read ? 'Opened' : 'Not opened'}
    </span>
  )
}

/** The words the reporter read, where the update carries them only for the widget. */
function saidInWidget(n: ReporterNotification): string | null {
  const said = n.payload?.message
  return typeof said === 'string' && said.trim() && said.trim() !== n.message?.trim() ? said.trim() : null
}

const hasPayload = (n: ReporterNotification) => !!n.payload && Object.keys(n.payload).length > 0

function Received({ update: n }: { update: ReporterNotification }) {
  return <LogBlock value={JSON.stringify(n.payload, null, 2)} label="What the widget received" tone="neutral" maxHeightClass="max-h-64" />
}

function MarkRead({ onClick }: { onClick: () => void }) {
  return (
    <Btn kind="save" variant="ghost" size="sm" onClick={onClick}>
      Mark read
    </Btn>
  )
}

function UpdatePane({ update: n, gone, onMarkRead }: { update: ReporterNotification; gone: boolean; onMarkRead: (() => void) | null }) {
  return (
    <div className="@container flex min-w-0 flex-col gap-3" data-testid="notifications-sent-pane" data-update={n.id}>
      <div className="flex min-w-0 flex-col gap-1">
        <OpenedSign read={!!n.read_at || gone} />
        <h3 className="text-xl leading-7 font-semibold tracking-tight text-fg text-pretty wrap-break-word">{sentRowTitle(n)}</h3>
      </div>
      {saidInWidget(n) ? <p className="max-w-reading border-l-4 border-l-edge pl-3 text-base text-fg wrap-break-word" data-testid="update-said">{saidInWidget(n)}</p> : null}
      {n.read_at || gone || !onMarkRead ? null : <div><MarkRead onClick={onMarkRead} /></div>}
      <BugFactsBeside
        facts={
          <>
            {/* A row without a message is called by its kind already. */}
            <Fact label="About">{sentTypeWord(n.notification_type) === sentRowTitle(n) ? null : sentTypeWord(n.notification_type)}</Fact>
            <Fact label="Sent"><RelativeTime value={n.created_at} /></Fact>
            <Fact label="Opened">{n.read_at ? <RelativeTime value={n.read_at} /> : null}</Fact>
            <Fact label="Reporter"><code title={n.reporter_token_hash}>{reporterLabel(n.reporter_token_hash)}</code></Fact>
          </>
        }
      >
        {n.report_id ? (
          <Link to={`/reports/${n.report_id}`} className="inline-flex min-h-8 items-center self-start text-sm font-semibold text-link hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/60">
            Open the bug<span aria-hidden="true" className="ml-1">›</span>
          </Link>
        ) : null}
        {hasPayload(n) ? <Received update={n} /> : null}
      </BugFactsBeside>
    </div>
  )
}

export function SentUpdates({ projectId, updates, loading, error, onRetry, show, type, onFilter, unread, bulking, mayChange = true, onMarkRead, onMarkAllRead, status, empty }: {
  projectId: string
  /** Null until the first answer. */
  updates: readonly ReporterNotification[] | null
  loading: boolean
  error: string | null
  onRetry: () => void
  show: 'all' | 'unread'
  type: string
  onFilter: (key: 'show' | 'type', value: string) => void
  unread: number
  bulking: boolean
  /** False: a viewer reads the updates and marks none. */
  mayChange?: boolean
  /** Resolves to whether it was saved. */
  onMarkRead: (id: string) => Promise<boolean>
  onMarkAllRead: () => void
  status: ReactNode
  /** What the list says with nothing in it: no update yet, or none that match. */
  empty: ReactNode
}) {
  const [params, setParams] = useSearchParams()
  const [bodyRef, wide] = useWideBody<HTMLDivElement>(PANE_FROM_REM)
  const [expanded, setExpanded] = useState<string | null>(null)
  const rows = updates ?? []
  const inHand = usePaneList({
    rows,
    idOf: (n) => n.id,
    picked: params.get('update'),
    scopeKey: `${projectId}:${show}:${type}`,
    onPick: (id) => setParams((now) => withParam(now, 'update', id), { replace: true, preventScrollReset: true }),
    wide,
    noun: 'update',
  })
  const markRead = async (id: string) => {
    if (await onMarkRead(id)) inHand.settled(id)
  }

  const head = (
    <div className="layout-nested flex shrink-0 flex-col gap-2 border-b border-rule-subtle bg-surface-raised px-4 py-3">
      {status}
      <div className="flex min-w-0 flex-wrap items-center gap-2" data-testid="notifications-inbox-filters">
        <FilterSelect id="filter-show" label="updates" value={show === 'unread' ? 'unread' : ''} options={['unread']} optionLabel={() => 'Unread only'} onChange={(e) => onFilter('show', e.currentTarget.value)} />
        <span className="inline-flex items-center gap-1.5">
          <FilterSelect id="filter-type" label="types" value={type} options={TYPE_OPTIONS} optionLabel={sentTypeWord} onChange={(e) => onFilter('type', e.currentTarget.value)} />
          <ConfigHelp helpId="notifications.type_filter" />
        </span>
        {mayChange ? <Btn kind="save" variant="ghost" size="sm" className="ml-auto" onClick={onMarkAllRead} disabled={bulking || unread === 0} loading={bulking}>
          Mark all read
        </Btn> : null}
      </div>
    </div>
  )

  const row = (n: ReporterNotification) => {
    if (wide) {
      return (
        <PaneRow
          key={n.id}
          id={n.id}
          data-testid="notifications-sent-row"
          current={inHand.rowId === n.id}
          mark={<OpenedSign read={!!n.read_at} />}
          title={sentRowTitle(n)}
          fullTitle={sentRowTitle(n)}
          to={{ search: withParam(params, 'update', n.id).toString() }}
          at={n.created_at}
          onPick={() => inHand.pick(n.id)}
        />
      )
    }
    const open = expanded === n.id
    return (
      <li key={n.id} className="flex flex-col gap-2 border-b border-rule-subtle px-4 py-3" data-testid="notifications-sent-row">
        <div className="flex min-w-0 flex-col gap-0.5">
          <OpenedSign read={!!n.read_at} />
          {n.report_id ? (
            <Link to={`/reports/${n.report_id}`} className="text-sm font-medium text-fg underline-offset-2 wrap-break-word hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/60">{sentRowTitle(n)}</Link>
          ) : (
            <p className="text-sm font-medium text-fg wrap-break-word">{sentRowTitle(n)}</p>
          )}
          {saidInWidget(n) ? <p className="text-sm text-fg wrap-break-word">{saidInWidget(n)}</p> : null}
          <p className="flex flex-wrap gap-x-2 text-xs text-fg-secondary">
            <span>Sent <RelativeTime value={n.created_at} /></span>
            {n.read_at ? <span>Opened <RelativeTime value={n.read_at} /></span> : null}
            <span title={n.reporter_token_hash}>Reporter {reporterLabel(n.reporter_token_hash)}</span>
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {hasPayload(n) ? (
            <Btn kind="open" glyph="down" variant="ghost" size="sm" onClick={() => setExpanded(open ? null : n.id)} aria-expanded={open}>
              {open ? 'Hide payload' : 'Show payload'}
            </Btn>
          ) : null}
          {n.read_at || !mayChange ? null : <MarkRead onClick={() => void markRead(n.id)} />}
        </div>
        {open && hasPayload(n) ? <Received update={n} /> : null}
      </li>
    )
  }

  return (
    <PaneBody
      bodyRef={bodyRef}
      wide={wide}
      id="notifications"
      listName="list of updates"
      listRef={inHand.listRef}
      head={head}
      list={
        <div data-dav-anchor="notifications:decide">
          {error && !updates ? (
            <div className="layout-nested px-4 py-3"><PageLoadError error={error} resource="the updates" onRetry={onRetry} /></div>
          ) : loading && !updates ? (
            <div className="px-4 py-3"><TableSkeleton rows={6} columns={3} showFilters={false} label="Loading updates" /></div>
          ) : rows.length === 0 ? (
            <div className="layout-nested px-4 py-3">{empty}</div>
          ) : (
            <PaneGroup title="Newest first" count={rows.length}>
              <ul aria-label="Sent updates" data-testid="notifications-sent-rows">{rows.map(row)}</ul>
            </PaneGroup>
          )}
        </div>
      }
      label="The selected update"
      itemId={inHand.rowId}
      paneTestId="notifications-side-pane"
      pane={
        inHand.row ? (
          <UpdatePane update={inHand.row} gone={inHand.gone} onMarkRead={mayChange ? () => void markRead(inHand.row!.id) : null} />
        ) : (
          <p className="text-sm text-fg-secondary">{loading ? 'Reading the updates.' : 'Pick an update to read it here.'}</p>
        )
      }
    />
  )
}
