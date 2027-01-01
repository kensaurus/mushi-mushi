/**
 * FILE: apps/admin/src/lib/opsView.ts
 * PURPOSE: Pure helpers for the Ops page (/ops): when each app last reported
 *          as a heat cell with a shape, the coverage rows (silent apps
 *          first), the feed nested by thread, money, and each event's
 *          severity and Slack state as a glyph plus words (never colour alone).
 */

import type { OpsApp, OpsCategory, OpsCoverageResponse, OpsEvent, OpsSeverity } from './opsTypes'
import { isPublicDemo } from './publicDemo'

export type OpsColumn = OpsCategory | 'bugs'

export const OPS_COLUMNS: ReadonlyArray<{ id: OpsColumn; label: string }> = [
  { id: 'payments', label: 'Payments' },
  { id: 'releases', label: 'Releases' },
  { id: 'alerts', label: 'Alerts' },
  { id: 'bugs', label: 'Bugs' },
]

const HOUR = 3_600_000
const DAY = 24 * HOUR

/** The app's name as every other page writes it ("Help Her Take Photo", not "help her take photo"; round 3). */
export function opsAppName(app: Pick<OpsApp, 'id' | 'name'> | undefined | null): string {
  if (!app) return 'no app'
  return app.name ?? app.id.slice(0, 8)
}

export function agoText(iso: string | null | undefined, now: number): string {
  if (!iso) return 'never'
  const ms = now - Date.parse(iso)
  if (!Number.isFinite(ms)) return 'never'
  if (ms < 60_000) return 'just now'
  if (ms < HOUR) return `${Math.floor(ms / 60_000)}m ago`
  if (ms < DAY) return `${Math.floor(ms / HOUR)}h ago`
  return `${Math.floor(ms / DAY)}d ago`
}

interface Freshness {
  bucket: 'hour' | 'day' | 'week' | 'old' | 'never'
  /** ci-heat ramp step (darker = more recent) or the hatched "never" cell. */
  className: string
  /** A shape, so the state never rests on colour: ● recent, ◐ this week, ○ older, – never. */
  glyph: string
  label: string
}

/** @internal Exported for tests. */
export function freshness(lastAt: string | null | undefined, now: number): Freshness {
  if (!lastAt) return { bucket: 'never', className: 'ci-cell-0 ci-nodata', glyph: '–', label: 'never' }
  const ms = now - Date.parse(lastAt)
  if (ms < HOUR) return { bucket: 'hour', className: 'ci-heat-6', glyph: '●', label: agoText(lastAt, now) }
  if (ms < DAY) return { bucket: 'day', className: 'ci-heat-4', glyph: '●', label: agoText(lastAt, now) }
  if (ms < 7 * DAY) return { bucket: 'week', className: 'ci-heat-2', glyph: '◐', label: agoText(lastAt, now) }
  return { bucket: 'old', className: 'ci-heat-1', glyph: '○', label: agoText(lastAt, now) }
}

interface CoverageCell {
  column: OpsColumn
  lastAt: string | null
  count7d: number
  fresh: Freshness
}

export interface CoverageRowView {
  app: OpsApp
  cells: CoverageCell[]
  /** Never sent a payments, releases or alerts event: not connected yet. */
  silent: boolean
  mutedUntil: string | null
}

/**
 * The columns that have data first (most apps reporting first), the all-hatched ones last, so a
 * phone that shows one column at a time shows one that says something. Stable for ties.
 */
function orderOpsColumns(rows: readonly CoverageRowView[]): OpsColumn[] {
  const filled = (id: OpsColumn) => rows.filter((r) => r.cells.some((c) => c.column === id && c.lastAt)).length
  return OPS_COLUMNS.map((c, i) => ({ id: c.id, i, n: filled(c.id) }))
    .sort((a, b) => b.n - a.n || a.i - b.i)
    .map((c) => c.id)
}

/** One row per app; apps that never sent an Ops event first (worst first), then by name. */
export function buildCoverageRows(data: OpsCoverageResponse, now: number): CoverageRowView[] {
  const byKey = new Map(data.coverage.map((r) => [`${r.project_id}|${r.category}`, r]))
  const muted = new Map(data.mutes.filter((m) => Date.parse(m.until) > now).map((m) => [m.project_id, m.until]))
  // The public demo app sends nothing real: no row for it (round 3).
  const rows = data.apps.filter((app) => !isPublicDemo({ name: app.name ?? null, slug: null })).map((app) => {
    const cells = OPS_COLUMNS.map(({ id }) => {
      const r = byKey.get(`${app.id}|${id}`)
      return { column: id, lastAt: r?.last_at ?? null, count7d: r?.count_7d ?? 0, fresh: freshness(r?.last_at, now) }
    })
    const silent = cells.filter((c) => c.column !== 'bugs').every((c) => !c.lastAt)
    return { app, cells, silent, mutedUntil: muted.get(app.id) ?? null }
  })
  return rows.sort((a, b) => Number(b.silent) - Number(a.silent) || opsAppName(a.app).localeCompare(opsAppName(b.app)))
}

interface ThreadView {
  event: OpsEvent
  replies: OpsEvent[]
}

/** Replies under their parent (oldest reply first); a reply whose parent is off this page stands alone. @internal Exported for tests. */
export function nestThreads(events: OpsEvent[]): ThreadView[] {
  const ids = new Set(events.map((e) => e.id))
  const replies = new Map<string, OpsEvent[]>()
  for (const e of events) {
    if (e.parent_id && ids.has(e.parent_id)) replies.set(e.parent_id, [...(replies.get(e.parent_id) ?? []), e])
  }
  return events
    .filter((e) => !(e.parent_id && ids.has(e.parent_id)))
    .map((event) => ({ event, replies: (replies.get(event.id) ?? []).sort((a, b) => Date.parse(a.occurred_at) - Date.parse(b.occurred_at)) }))
}

export function formatMoney(amountMinor: number, currency: string): string {
  try {
    const fmt = new Intl.NumberFormat('en-US', { style: 'currency', currency })
    const digits = fmt.resolvedOptions().maximumFractionDigits ?? 2
    return fmt.format(amountMinor / 10 ** digits)
  } catch {
    return `${(amountMinor / 100).toFixed(2)} ${currency}`
  }
}

export function isRefund(kind: string): boolean {
  return /refund|chargeback|reversal/i.test(kind)
}

/** "¥12,000 · $40.00", or "none yet". */
export function paymentsToday(payments: Record<string, number>): string {
  const parts = Object.entries(payments).map(([cur, n]) => formatMoney(n, cur))
  return parts.length ? parts.join(' · ') : 'none yet'
}

export const SEVERITY_META: Record<OpsSeverity, { label: string; glyph: string; tone: 'danger' | 'warn' | 'info' | 'ok' }> = {
  urgent: { label: 'Urgent', glyph: '▲', tone: 'danger' },
  warn: { label: 'Warning', glyph: '◆', tone: 'warn' },
  info: { label: 'Info', glyph: '■', tone: 'info' },
  resolved: { label: 'Resolved', glyph: '✓', tone: 'ok' },
}

export type OpsEventMark = 'resolved' | 'urgent' | 'warn' | 'releases' | 'refund' | 'payments' | 'alerts'

/** Which one mark an event gets (OpsMarks.tsx draws it), in the order the Slack message picks its emoji: how bad, then what kind. */
export function eventMark(e: Pick<OpsEvent, 'category' | 'severity' | 'kind'>): OpsEventMark {
  if (e.severity === 'resolved' || e.severity === 'urgent' || e.severity === 'warn') return e.severity
  if (e.category === 'releases') return 'releases'
  if (e.category === 'payments') return isRefund(e.kind) ? 'refund' : 'payments'
  return 'alerts'
}

export interface SlackState {
  glyph: '✓' | '✕' | '–'
  label: string
  /** Full error, for the hover title. */
  detail: string | null
  tone: 'ok' | 'danger' | 'neutral'
}

export function slackState(e: Pick<OpsEvent, 'slack_ts' | 'slack_channel' | 'slack_error'>): SlackState {
  if (e.slack_error) {
    const muted = e.slack_error.startsWith('muted')
    return { glyph: muted ? '–' : '✕', label: muted ? 'Muted' : 'Not posted', detail: e.slack_error, tone: muted ? 'neutral' : 'danger' }
  }
  if (e.slack_ts || e.slack_channel === 'webhook') return { glyph: '✓', label: 'In Slack', detail: null, tone: 'ok' }
  return { glyph: '–', label: 'Stored only', detail: 'The Slack bot is off for this team, or the event was not posted yet.', tone: 'neutral' }
}

/** An event that still needs someone. */
export function needsAck(e: Pick<OpsEvent, 'severity' | 'acked_at'>): boolean {
  return e.severity !== 'resolved' && !e.acked_at
}

/** A thread still waiting for someone: an unacknowledged urgent or warning that no later resolve closed. */
function needsLook(t: ThreadView): boolean {
  const e = t.event
  return (e.severity === 'urgent' || e.severity === 'warn') && needsAck(e) && !t.replies.some((r) => r.severity === 'resolved')
}

export interface FeedThreadItem {
  kind: 'thread'
  thread: ThreadView
  /** Every event this row stands for: the thread itself plus identical copies folded into it. */
  ids: string[]
  /**
   * An open problem only: when the last incident like it (same app, kind and title) ended, before
   * this one started. Null when there was none on this page.
   */
  lastEndedAt?: string | null
  /** When the newest copy folded into this row arrived (set only when copies were folded). */
  latestAt?: string
  /** Separate alarms that read the same as this one, newest first, folded into this row: each keeps its own link. */
  alike?: OpsEvent[]
}

/** The facts as one comparable string, in the order they were sent. */
const factsKey = (e: Pick<OpsEvent, 'facts'>): string => JSON.stringify(e.facts ?? [])

/**
 * Follow-ups that repeat their opening event (same kind, severity, title, body and facts) fold
 * into it: one release failure showed as a row plus three identical replies, each with its own
 * Acknowledge (scorecard 2026-12-03 C7). A follow-up whose facts differ (another build number)
 * is a new failure and keeps its own row. Returns the thread without the repeats and their ids.
 */
function foldRepeatedReplies(t: ThreadView): { thread: ThreadView; repeatIds: string[]; latestAt: string | null } {
  const e = t.event
  const key = factsKey(e)
  const same = (r: OpsEvent) =>
    r.kind === e.kind && r.severity === e.severity && r.title === e.title && (r.body ?? '') === (e.body ?? '') && factsKey(r) === key
  const repeats = t.replies.filter(same)
  if (repeats.length === 0) return { thread: t, repeatIds: [], latestAt: null }
  return { thread: { event: e, replies: t.replies.filter((r) => !same(r)) }, repeatIds: repeats.map((r) => r.id), latestAt: repeats[repeats.length - 1]!.occurred_at }
}

/** A thread as one feed row, its repeated follow-ups folded in. */
function threadItem(t: ThreadView, lastEndedAt?: string | null): FeedThreadItem {
  const f = foldRepeatedReplies(t)
  return {
    kind: 'thread',
    thread: f.thread,
    ids: [t.event.id, ...f.repeatIds],
    ...(lastEndedAt !== undefined ? { lastEndedAt } : {}),
    ...(f.latestAt ? { latestAt: f.latestAt } : {}),
  }
}

/**
 * When the last incident like this open one (same app, kind and title) ended before it started.
 * The same "A live call was rejected" came back the day after the last one ended, and the open
 * card sat above a resolved row with the same title and no word that they were two incidents
 * (scorecard 2026-12-02: read as "failing now" beside "resolved").
 */
function lastEndedBefore(open: ThreadView, threads: readonly ThreadView[]): string | null {
  const e = open.event
  const start = Date.parse(e.occurred_at)
  let best: string | null = null
  for (const t of threads) {
    if (t === open || t.event.project_id !== e.project_id || t.event.kind !== e.kind || t.event.title !== e.title) continue
    for (const r of t.replies) {
      if (r.severity !== 'resolved' || !(Date.parse(r.occurred_at) <= start)) continue
      if (!best || Date.parse(r.occurred_at) > Date.parse(best)) best = r.occurred_at
    }
  }
  return best
}

export interface FeedGroupItem {
  kind: 'group'
  key: string
  projectId: string | null
  category: OpsCategory
  items: FeedThreadItem[]
}

type FeedItem = FeedThreadItem | FeedGroupItem

export interface ArrangedFeed {
  /** Unacknowledged urgent, then warning rows, newest first within each: pinned on top. */
  pinned: FeedThreadItem[]
  /** The rest, newest first: info rows grouped per app and kind, identical rows folded together. */
  items: FeedItem[]
}

type OpsFact = OpsEvent['facts'][number]

/** Said by the heading of a list by severity, so its rows leave it out. */
export const isLevel = (f: OpsFact): boolean => /^level$/i.test(f.label)

/** Alarms stored before 2027-01-01 say "Environment: not set", which nobody can set here (the server leaves it out now). */
export const saysNothing = (f: OpsFact): boolean => f.label === 'Environment' && f.value === 'not set'

/**
 * What a person reads of an alarm with no follow-up, its facts too. REGRESSION (2027-01-01): Sentry splits one error into several
 * issues, so Alarms had the same row up to seven times.
 */
function sameWords(t: ThreadView): string | null {
  const e = t.event
  return t.replies.length > 0 ? null : JSON.stringify([e.project_id, e.kind, e.severity, e.title, e.body ?? '', e.facts.filter((f) => !isLevel(f) && !saysNothing(f)).map((f) => [f.label, f.value])])
}

const CATEGORY_NOUN: Record<OpsCategory, [string, string]> = {
  payments: ['payment', 'payments'],
  releases: ['release', 'releases'],
  alerts: ['alert', 'alerts'],
}

/** "6 releases", "1 payment". */
export function categoryCount(category: OpsCategory, n: number): string {
  return `${n} ${CATEGORY_NOUN[category][n === 1 ? 0 : 1]}`
}

/**
 * Problems first: unacknowledged urgent and warning threads pinned on top, worst first; the ones that
 * read the same (`sameWords`) are one row, which stands where its newest was. Below,
 * the same event sent twice (same app, kind, severity and title, no replies) shows once, and two or
 * more info rows from one app and kind collapse into one group, placed where its newest row was.
 */
export function arrangeFeed(events: OpsEvent[]): ArrangedFeed {
  const threads = nestThreads(events)
  const rank = (s: OpsSeverity) => (s === 'urgent' ? 0 : 1)
  const pinned = threads
    .filter(needsLook)
    .sort((a, b) => rank(a.event.severity) - rank(b.event.severity) || Date.parse(b.event.occurred_at) - Date.parse(a.event.occurred_at))
    .reduce<FeedThreadItem[]>((rows, thread) => {
      const item = threadItem(thread, lastEndedBefore(thread, threads))
      const words = sameWords(item.thread)
      const row = words && rows.find((r) => sameWords(r.thread) === words)
      if (!row) return [...rows, item]
      row.ids.push(...item.ids)
      row.alike = [...(row.alike ?? []), thread.event]
      return rows
    }, [])

  const singles: FeedThreadItem[] = []
  const seen = new Map<string, FeedThreadItem>()
  for (const thread of threads) {
    if (needsLook(thread)) continue
    const e = thread.event
    const key = thread.replies.length === 0 ? `${e.project_id ?? ''}|${e.category}|${e.severity}|${e.title}` : null
    const copy = key ? seen.get(key) : undefined
    if (copy) {
      copy.ids.push(e.id)
      continue
    }
    const item: FeedThreadItem = threadItem(thread)
    if (key) seen.set(key, item)
    singles.push(item)
  }

  const groupKey = (t: ThreadView) => (t.event.severity === 'info' ? `${t.event.project_id ?? ''}|${t.event.category}` : null)
  const sizes = new Map<string, number>()
  for (const s of singles) {
    const k = groupKey(s.thread)
    if (k) sizes.set(k, (sizes.get(k) ?? 0) + 1)
  }
  const groups = new Map<string, FeedGroupItem>()
  const items: FeedItem[] = []
  for (const s of singles) {
    const k = groupKey(s.thread)
    if (!k || (sizes.get(k) ?? 0) < 2) {
      items.push(s)
      continue
    }
    let g = groups.get(k)
    if (!g) {
      g = { kind: 'group', key: k, projectId: s.thread.event.project_id, category: s.thread.event.category, items: [] }
      groups.set(k, g)
      items.push(g)
    }
    g.items.push(s)
  }
  return { pinned, items }
}

/** The ids in these rows that still need an acknowledgement. */
export function unackedIds(items: readonly FeedThreadItem[], events: readonly OpsEvent[]): string[] {
  const byId = new Map(events.map((e) => [e.id, e]))
  return items.flatMap((i) => i.ids).filter((id) => {
    const e = byId.get(id)
    return e ? needsAck(e) : false
  })
}

export interface NeedsLookView {
  /** Unacknowledged urgent events (a failed deploy, a failed release), newest first. A reply is here when that reply is urgent. */
  failures: FeedThreadItem[]
  /** Unacknowledged warnings, never inside the red failures box. A reply is here when that reply is a warning. */
  warnings: FeedThreadItem[]
  /** The one count the page shows for "needs a look": every unacknowledged urgent or warning under those headings. */
  count: number
}

/** An urgent or warning row that still needs someone. Info, resolved, and acknowledged rows do not. */
function actionableLook(row: Pick<OpsEvent, 'severity' | 'acked_at'>): boolean {
  return (row.severity === 'urgent' || row.severity === 'warn') && needsAck(row)
}

/**
 * Rows under these headings that still need someone. Each row counts by its
 * own severity, so an urgent reply under a warning counts, and so does a
 * warning reply under a failure. A recovery or an already acknowledged reply
 * stays in the thread without adding to the number.
 */
export function lookRowCount(items: readonly FeedThreadItem[]): number {
  return items.reduce((n, item) => {
    const rows = [item.thread.event, ...item.thread.replies]
    return n + rows.filter((row) => actionableLook(row)).length
  }, 0)
}

/**
 * One heading's rows. The opening event stays in its own severity's heading.
 * An unacknowledged reply of the other severity is listed under that severity
 * instead, so the heading count and the rows under it name the same events.
 * A recovery or an acknowledged reply stays under the opening event.
 */
function headingItems(pinned: readonly FeedThreadItem[], severity: 'urgent' | 'warn'): FeedThreadItem[] {
  const items: FeedThreadItem[] = []
  for (const item of pinned) {
    const opener = item.thread.event
    if (opener.severity === severity) {
      const replies = item.thread.replies.filter((row) => !(actionableLook(row) && row.severity !== severity))
      // Keep the row's folded copies and its "last ended" note (ports #1309 round 2 onto them).
      items.push({ ...item, thread: { ...item.thread, replies } })
      continue
    }
    for (const row of item.thread.replies) {
      if (row.severity === severity && needsAck(row)) {
        items.push({ kind: 'thread', thread: { event: row, replies: [] }, ids: [row.id] })
      }
    }
  }
  return items.sort((a, b) => Date.parse(b.thread.event.occurred_at) - Date.parse(a.thread.event.occurred_at))
}

/** The "Needs a look" list and its count, from one source (arrangeFeed's pinned rows). */
export function needsLookView(events: OpsEvent[]): NeedsLookView {
  const { pinned } = arrangeFeed(events)
  const failures = headingItems(pinned, 'urgent')
  const warnings = headingItems(pinned, 'warn')
  return { failures, warnings, count: lookRowCount(failures) + lookRowCount(warnings) }
}

/**
 * Columns any app has sent at least once, in `orderOpsColumns` order, and the ones nobody has
 * (a column of "– never" on every row says one thing ten times: name it once instead).
 */
export function splitOpsColumns(rows: readonly CoverageRowView[]): { shown: OpsColumn[]; empty: OpsColumn[] } {
  const order = orderOpsColumns(rows)
  const hasData = (id: OpsColumn) => rows.some((r) => r.cells.some((c) => c.column === id && c.lastAt))
  const shown = order.filter(hasData)
  const empty = order.filter((id) => !hasData(id))
  // With no data anywhere, keep the grid so the hatched "never" cells show what to connect.
  return shown.length === 0 ? { shown: order, empty: [] } : { shown, empty }
}

/**
 * An event body that ends by pointing at its run ("… Open the run to see which step failed.")
 * becomes text plus a real link when the event has a URL. Without a URL the body is left alone.
 */
export function splitBodyCta(body: string | null, url: string | null): { text: string | null; cta: string | null } {
  if (!body) return { text: null, cta: null }
  if (!url) return { text: body, cta: null }
  const m = /^(.*?)\s*\b(Open (?:the|this) [^.]{1,60}\.)\s*$/s.exec(body)
  if (!m) return { text: body, cta: null }
  return { text: m[1].trim() || null, cta: m[2].replace(/\.$/, '') }
}

/**
 * Draw the Slack chip only when it says something the page does not: a post that failed, a mute,
 * or "stored only" while the bot is on. "✓ In Slack" on every row, or "stored only" on every row
 * under the "Slack bot is off" callout, is repetition.
 */
export function slackChipShown(state: SlackState, slackEnabled: boolean): boolean {
  if (state.tone === 'ok') return false
  if (state.label === 'Stored only') return slackEnabled
  return true
}
