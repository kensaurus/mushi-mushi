/**
 * FILE: apps/admin/src/components/ops/OpsFeed.tsx
 * PURPOSE: The Ops feed. Unacknowledged urgent and warning rows are pinned on top (worst
 *          first); below them, newest first, info rows from one app and kind collapse into one
 *          group with a bulk Acknowledge, and the same event sent twice shows once. Replies nest
 *          under the event that opened their thread (a failed deploy, then
 *          the next good one). Each row: app icon and name, emoji and
 *          title, body, facts, time, severity as a glyph and a word, the
 *          Slack state (✓ posted / ✕ with the error on hover / – stored
 *          only) and Acknowledge for anything still open (in the row menu for news).
 */

import { useState } from 'react'
import type { OpsApp, OpsEvent } from '../../lib/opsTypes'
import { Btn, Badge } from '../ui'
import { Details } from '../ui/Details'
import { LINK_ACCENT } from '../../lib/chipTone'
import {
  SEVERITY_META,
  agoText,
  arrangeFeed,
  categoryCount,
  eventMark,
  formatMoney,
  isRefund,
  needsAck,
  opsAppName,
  slackChipShown,
  lookRowCount,
  slackState,
  splitBodyCta,
  unackedIds,
  type FeedGroupItem,
  type FeedThreadItem,
  type NeedsLookView,
} from '../../lib/opsView'
import { codeName } from '../../lib/displayName'
import { MoreActionsMenu } from '../signal/MoreActionsMenu'
import { Sign } from '../signal/Sign'
import { StatusGlyph } from '../signal/StatusGlyph'
import { IconChevronDown } from '../icons'
import { OpsAppIcon } from './OpsCoverage'
import { OpsEventMark } from './OpsMarks'
import { consoleDate } from '../../lib/format'

/** Alarms stored before 2027-01-01 say "Environment: not set", which nobody can set here (the server leaves it out now). */
const saysNothing = (f: OpsEvent['facts'][number]): boolean => f.label === 'Environment' && f.value === 'not set'

/** "Store: Over the air" -> label + value; a fact without a short label stays whole. */
function factParts(f: string): { label: string | null; value: string } {
  const m = /^([^:]{1,24}):\s+(.+)$/.exec(f)
  return m ? { label: m[1], value: m[2] } : { label: null, value: f }
}

/** An event body longer than this shows one line and opens the rest (a daily report ran 62 words). */
const LONG_BODY = 140
const LONG_BODY_PREVIEW = 90

interface FeedProps {
  events: OpsEvent[]
  apps: OpsApp[]
  now: number
  canAck: boolean
  acking: ReadonlySet<string>
  onAck: (id: string) => void
  /** Acknowledge several at once (a folded duplicate, or a group's bulk button). */
  onAckMany: (ids: string[]) => void
  /** Highlight one event (?event= from a Slack link). */
  focusId?: string | null
  /** The team's Slack bot is on: "stored only" is then worth a chip on the row. */
  slackEnabled: boolean
}

function EventRow({
  e,
  app,
  now,
  canAck,
  acking,
  onAck,
  reply,
  focused,
  copies = 1,
  inGroup = false,
  slackEnabled,
  severityHeaded = false,
  lastEndedAt = null,
  latestAt = null,
  parentBody = null,
  first = false,
}: {
  e: OpsEvent
  app: OpsApp | undefined
  now: number
  canAck: boolean
  acking: boolean
  onAck: (id: string) => void
  reply?: boolean
  focused?: boolean
  /** The same event arrived this many times; shown once with xn. */
  copies?: number
  /** Inside an app's info group: the group already names the app and the severity. */
  inGroup?: boolean
  slackEnabled: boolean
  /** The row sits under a heading that already names its severity ("2 failures"). */
  severityHeaded?: boolean
  /** An open problem: when the last incident like it ended (lib/opsView lastEndedAt). */
  lastEndedAt?: string | null
  /** Repeats folded in: when the newest arrived ("×4 · last 4h ago"). */
  latestAt?: string | null
  /** A reply's thread head body: the same commit subject is not printed twice (text walls round 3). */
  parentBody?: string | null
  /** The worst open event of the page: its Acknowledge is the filled button. */
  first?: boolean
}) {
  const sev = SEVERITY_META[e.severity]
  const slack = slackState(e)
  const rawBody = splitBodyCta(e.body, e.url)
  // A bare "in /" (the error's location when it is the site root) says nothing (round 3).
  // A reply that repeats its thread head's body (released, then deployed: one commit) shows only its title.
  const repeatsParent = parentBody != null && e.body != null && e.body.trim() === parentBody.trim()
  const body = repeatsParent || /^\s*in\s*\/?\s*$/i.test(rawBody.text ?? '') ? { ...rawBody, text: '' } : rawBody
  // Under a "1 warning" heading a "Level: error" fact classified the row a second, different way
  // (round 3): the heading's severity is the one shown; the source's level stays on hover.
  const levelFact = e.facts.find((f) => /^level$/i.test(f.label))
  // Two incidents with one title read as one unless the open card says the last one ended.
  const again = lastEndedAt ? `A new incident: the last one ended ${agoText(lastEndedAt, now)}` : null
  // A code sent as a value ("Feature: receipt_read") reads as words (scorecard C2).
  const facts = [again, amountFact(e), ...e.facts.filter((f) => !(severityHeaded && f === levelFact) && !saysNothing(f)).map((f) => `${f.label}: ${codeName(f.value)}`)].filter(
    (f): f is string => Boolean(f),
  )
  return (
    <div
      className={`flex flex-wrap items-start gap-x-3 gap-y-1 py-2 ${reply ? 'pl-4' : ''} ${focused ? 'outline-2 outline-accent -outline-offset-2' : ''}`}
      data-testid={`ops-event-${e.id}`}
    >
      {!inGroup && (
        <span className="flex w-full shrink-0 items-center gap-1.5 text-xs font-semibold text-fg lg:w-36" title={opsAppName(app)}>
          <OpsAppIcon app={app} />
          <span className="truncate">{e.project_id ? opsAppName(app) : 'team'}</span>
        </span>
      )}
      {/* Below lg: the title takes the full row and the chips wrap under it (never one word per line). */}
      <div className="min-w-0 basis-full lg:basis-0 lg:flex-1">
        <p className="text-sm font-semibold text-pretty break-words text-fg" title={severityHeaded && levelFact ? `${levelFact.label}: ${levelFact.value}` : undefined}>
          {/* Under a severity heading the heading's mark is the one mark: no second red/amber emoji (round 3). */}
          {!severityHeaded && <OpsEventMark mark={eventMark(e)} />}
          {/* An event code sent as the title reads as words; the code stays on hover (scorecard C2). */}
          {e.url ? (
            <a href={e.url} target="_blank" rel="noopener noreferrer" className="underline-offset-2 hover:underline" title={codeName(e.title) !== e.title ? e.title : undefined}>
              {codeName(e.title)}
            </a>
          ) : (
            <span title={codeName(e.title) !== e.title ? e.title : undefined}>{codeName(e.title)}</span>
          )}
          {copies > 1 && (
            <span className="ml-1 text-xs font-semibold text-fg-secondary tabular-nums" title={`Sent ${copies} times`} data-testid={`ops-copies-${e.id}`}>
              ×{copies}
            </span>
          )}
        </p>
        {(body.text || body.cta) && (
          <div className="max-w-prose text-sm break-words text-fg-secondary">
            {/* text walls round 3: a long event body (a daily report) is one line; the whole text opens under it. */}
            {body.text && body.text.length > LONG_BODY ? (
              <details className="inline" data-testid={`ops-body-more-${e.id}`}>
                <summary className="cursor-pointer">{body.text.slice(0, LONG_BODY_PREVIEW).trimEnd()}…</summary>
                <span className="block whitespace-pre-wrap">{body.text}</span>
              </details>
            ) : body.text ? (
              // One line, the rest on hover: commit subjects ran to two lines each (text walls round 4).
              <span className="inline-block max-w-full truncate align-bottom" title={body.text}>{body.text}</span>
            ) : null}
            {body.cta && e.url && (
              <>
                {body.text ? ' ' : ''}
                <a href={e.url} target="_blank" rel="noopener noreferrer" className={`font-semibold ${LINK_ACCENT}`} data-testid={`ops-cta-${e.id}`}>
                  {body.cta} ↗
                </a>
              </>
            )}
          </div>
        )}
        {facts.length > 0 && (
          <ul className="flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-fg-secondary" data-testid={`ops-facts-${e.id}`}>
            {facts.map((f) => (
              <li key={f} className="break-words">
                {/* A fact is a label and a value ("Platform: Android"), drawn as two, not as a sentence. */}
                {factParts(f).label ? (
                  <>
                    <span className="text-fg-muted">{factParts(f).label}:</span> <span>{factParts(f).value}</span>
                  </>
                ) : (
                  f
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
      {/* max-w-full: on a phone the marks and Acknowledge wrap inside the row, never past its edge. */}
      <span className="flex max-w-full shrink-0 flex-wrap items-center gap-1.5">
        {!inGroup && !severityHeaded && (
          <Badge tone={sev.tone} className="whitespace-nowrap" icon={sev.glyph}>
            {sev.label}
          </Badge>
        )}
        {slackChipShown(slack, slackEnabled) && (
          <Badge tone={slack.tone === 'danger' ? 'danger' : 'neutral'} className="whitespace-nowrap" title={slack.detail ?? undefined} data-testid={`ops-slack-${e.id}`} icon={slack.glyph}>
            {slack.label}
          </Badge>
        )}
        {copies > 1 && latestAt ? (
          <time dateTime={latestAt} title={`First ${consoleDate(e.occurred_at, { time: true })}, last ${consoleDate(latestAt, { time: true })}`} className="text-xs whitespace-nowrap text-fg-secondary tabular-nums" data-testid={`ops-latest-${e.id}`}>
            last {agoText(latestAt, now)}
          </time>
        ) : (
          <time dateTime={e.occurred_at} title={consoleDate(e.occurred_at, { time: true })} className="text-xs whitespace-nowrap text-fg-secondary tabular-nums">
            {agoText(e.occurred_at, now)}
          </time>
        )}
        {e.acked_at ? (
          <span className="text-xs font-semibold text-ok-foreground" title={`Acknowledged ${consoleDate(e.acked_at, { time: true })}`}>
            <Sign char="✓" className="mr-1" />Seen
          </span>
        ) : (
          canAck &&
          needsAck(e) && (e.severity === 'info' ? (
            // News needs no decision: its Acknowledge waits in the row's menu, so the buttons left
            // on the feed are the problems (ADR 0147: one action a row, the rest under ⋯).
            <MoreActionsMenu
              label={e.title}
              testId={`ops-more-${e.id}`}
              actions={[{ key: 'ack', label: 'Acknowledge', busy: acking, title: 'Mark as seen here and in Slack', onSelect: () => onAck(e.id) }]}
            />
          ) : (
            <Btn kind="save" size="sm" variant={first ? 'primary' : 'link'} loading={acking} onClick={() => onAck(e.id)} aria-label={`Acknowledge: ${e.title}`} title="Mark as seen here and in Slack">
              Acknowledge
            </Btn>
          ))
        )}
      </span>
    </div>
  )
}

function amountFact(e: OpsEvent): string | null {
  if (e.amount_minor == null || !e.currency) return null
  return `Amount: ${isRefund(e.kind) ? '−' : ''}${formatMoney(Math.abs(e.amount_minor), e.currency)}`
}

type RowCtx = Omit<FeedProps, 'events' | 'apps'> & { byId: Map<string, OpsApp>; severityHeaded?: boolean; firstId?: string }

function ThreadItem({ item, ctx, inGroup = false }: { item: FeedThreadItem; ctx: RowCtx; inGroup?: boolean }) {
  const { event, replies } = item.thread
  const { byId, now, canAck, acking, onAck, onAckMany, focusId, slackEnabled } = ctx
  // A folded duplicate acknowledges every copy, so none of them comes back as open.
  const ackThis = item.ids.length > 1 ? () => onAckMany(item.ids) : onAck
  return (
    <>
      <EventRow e={event} app={byId.get(event.project_id ?? '')} now={now} canAck={canAck} acking={acking.has(event.id)} onAck={ackThis} focused={item.ids.includes(focusId ?? '')} copies={item.ids.length} inGroup={inGroup} slackEnabled={slackEnabled} severityHeaded={ctx.severityHeaded} lastEndedAt={item.lastEndedAt} latestAt={item.latestAt} first={ctx.firstId === event.id} />
      {item.alike && (
        <Details className="pb-2" summary={`Each of the ${item.alike.length + 1} alarms`} testId={`ops-alike-${event.id}`}>
          <ul className="flex flex-wrap gap-x-4 gap-y-1">
            {[event, ...item.alike].map((e) => (
              <li key={e.id}>
                {e.url ? <a href={e.url} target="_blank" rel="noopener noreferrer" className={LINK_ACCENT}>{consoleDate(e.occurred_at, { time: true })} ↗</a> : consoleDate(e.occurred_at, { time: true })}
              </li>
            ))}
          </ul>
        </Details>
      )}
      {replies.length > 0 && (
        <ol className="ml-8 pb-1" aria-label={`Replies to ${event.title}`}>
          {replies.map((r) => (
            <li key={r.id}>
              <EventRow e={r} app={byId.get(r.project_id ?? '')} now={now} canAck={canAck} acking={acking.has(r.id)} onAck={onAck} reply focused={focusId === r.id} slackEnabled={slackEnabled} parentBody={event.body} />
            </li>
          ))}
        </ol>
      )}
    </>
  )
}

function GroupItem({ group, events, ctx }: { group: FeedGroupItem; events: OpsEvent[]; ctx: RowCtx }) {
  const focused = group.items.some((i) => i.ids.includes(ctx.focusId ?? ''))
  const [open, setOpen] = useState(focused)
  const app = ctx.byId.get(group.projectId ?? '')
  const newest = group.items[0].thread.event
  const openIds = unackedIds(group.items, events)
  const busy = openIds.some((id) => ctx.acking.has(id))
  const count = group.items.reduce((n, i) => n + i.ids.length, 0)
  const name = group.projectId ? opsAppName(app) : 'team'
  const label = `${name} · ${categoryCount(group.category, count)}`
  return (
    <div data-testid={`ops-group-${group.key}`}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-sm font-semibold text-fg"
          data-testid={`ops-group-toggle-${group.key}`}
        >
          <IconChevronDown size={12} className={`shrink-0 text-fg-secondary ${open ? '' : '-rotate-90'}`} />
          <OpsAppIcon app={app} />
          {/* The name may truncate on a phone; the count never does. */}
          <span className="min-w-0 truncate">{name}</span>{' '}
          <span className="shrink-0 font-normal whitespace-nowrap text-fg-secondary">· {categoryCount(group.category, count)}</span>
        </button>
        <span className="flex shrink-0 items-center gap-1.5">
          <time dateTime={newest.occurred_at} title={consoleDate(newest.occurred_at, { time: true })} className="text-xs whitespace-nowrap text-fg-secondary tabular-nums">
            {agoText(newest.occurred_at, ctx.now)}
          </time>
          {/* Collapsed rows are all info (the feed heading says so once); the bulk button shows with the rows it acts on. */}
          {open && ctx.canAck && openIds.length > 0 && (
            <Btn kind="save" size="sm" variant="ghost" className="whitespace-nowrap" loading={busy} onClick={() => ctx.onAckMany(openIds)} aria-label={`Acknowledge all: ${label}`} title="Mark every row in this group as seen here and in Slack">
              Acknowledge all
            </Btn>
          )}
        </span>
      </div>
      {open && (
        <ol className="ml-8 divide-y divide-rule-subtle pb-1" aria-label={label}>
          {group.items.map((item) => (
            <li key={item.thread.event.id}>
              <ThreadItem item={item} ctx={ctx} inGroup />
            </li>
          ))}
        </ol>
      )}
    </div>
  )
}

export function OpsFeed({ events, apps, pinnedAbove, ...rest }: FeedProps & { pinnedAbove: boolean }) {
  const ctx: RowCtx = { ...rest, byId: new Map(apps.map((a) => [a.id, a])) }
  const { pinned, items } = arrangeFeed(events)
  // Unfiltered, the open rows are already listed under "Needs a look" at the top of the page. Under
  // a filter they stay in this list, first, so the filtered view is complete.
  const rows: Array<FeedThreadItem | FeedGroupItem> = pinnedAbove ? items : [...pinned, ...items]
  if (rows.length === 0) return <p className="py-2 text-sm text-fg-secondary">Every event on this page is listed under Needs a look, above.</p>
  return (
    <ol className="divide-y divide-rule-subtle" data-testid="ops-feed">
      {rows.map((item) => (
        <li key={item.kind === 'group' ? `g:${item.key}` : item.thread.event.id} className="ci-rise">
          {item.kind === 'group' ? <GroupItem group={item} events={events} ctx={ctx} /> : <ThreadItem item={item} ctx={ctx} />}
        </li>
      ))}
    </ol>
  )
}

/** A heading shows this many open rows; the rest open under them, so the grid of apps stays in reach. */
const LOOK_ROWS = 5

/**
 * The top of /ops: what still needs someone, worst first. Failures (red) and warnings (amber) are
 * separate groups, each headed by its own count; together they are the page's one
 * "needs a look" number (lib/opsView needsLookView).
 */
export function OpsNeedsLook({ view, apps, ...rest }: Omit<FeedProps, 'events'> & { view: NeedsLookView }) {
  const ctx: RowCtx = { ...rest, byId: new Map(apps.map((a) => [a.id, a])), severityHeaded: true, firstId: (view.failures[0] ?? view.warnings[0])?.thread.event.id }
  const [all, setAll] = useState(false)
  if (view.count === 0) return null
  const hidden = Math.max(0, view.failures.length - LOOK_ROWS) + Math.max(0, view.warnings.length - LOOK_ROWS)
  const group = (tone: 'danger' | 'warn', items: FeedThreadItem[], noun: [string, string]) => {
    if (items.length === 0) return null
    // A follow-up in the same thread (a second failed build) is its own row: the heading counts it.
    const n = lookRowCount(items)
    return (
      <div data-testid={`ops-needs-look-${tone}`}>
        <h3 className={`inline-flex items-center gap-1.5 text-sm font-semibold ${tone === 'danger' ? 'text-danger-foreground' : 'text-warn-foreground'}`}>
          <StatusGlyph tone={tone} />
          <span className="tabular-nums" data-testid={`ops-needs-look-${tone}-count`}>{n}</span> {noun[n === 1 ? 0 : 1]}
        </h3>
        <ol className="divide-y divide-rule-subtle">
          {(all ? items : items.filter((item, i) => i < LOOK_ROWS || item.ids.includes(ctx.focusId ?? ''))).map((item) => (
            <li key={item.thread.event.id} className="ci-rise">
              <ThreadItem item={item} ctx={ctx} />
            </li>
          ))}
        </ol>
      </div>
    )
  }
  return (
    <section aria-label={`Needs a look: ${view.count}`} id="ops-needs-look" data-testid="ops-needs-look" className="space-y-3">
      {group('danger', view.failures, ['failure', 'failures'])}
      {group('warn', view.warnings, ['warning', 'warnings'])}
      {hidden > 0 && (
        <Btn kind="open" glyph="down" size="sm" variant="ghost" aria-expanded={all} onClick={() => setAll((v) => !v)}>
          {all ? 'Show fewer' : `Show ${hidden} more`}
        </Btn>
      )}
    </section>
  )
}
