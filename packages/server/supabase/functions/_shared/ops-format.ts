/**
 * FILE: packages/server/supabase/functions/_shared/ops-format.ts
 * PURPOSE: The pure half of the Ops hub (docs/execplans/ops-hub-slack.md):
 *
 *   - the PII guard (an app's event must not carry an email or a phone
 *     number; Mushi Mushi's own sources redact instead of refusing);
 *   - the Slack message for one event (app icon and name, emoji headline,
 *     body, facts, buttons), and the edit a parent gets when its incident
 *     resolves;
 *   - where a new event goes in Slack: a new message, a reply in its thread
 *     (repeats of one fingerprint within 24 h), or a resolve that replies in
 *     the thread and edits the parent's mark to ✅;
 *   - Sentry-style error messages as titles (cleanErrorTitle);
 *   - the slash command grammar.
 *
 * ADR 0120 adds the incident's status line and one fixed "why it matters"
 * line (ops-rules.ts), ONE primary button (Open in Mushi Mushi), and the
 * day's release message (buildReleaseRollup).
 *
 * Dependency-free on purpose (chat-text.ts and ops-rules.ts are pure too): `api` (Sentry webhook), webhooks-github-indexer
 * and site-watch-poll import the Ops emitter, which imports this, and `api`
 * sits at Supabase's deploy size limit. The vitest suite imports it directly.
 */

import { escapeMrkdwn, oneLine } from './chat-text.ts'
import { humanSpan, opsStatusLine, opsWhyLine } from './ops-rules.ts'
import { clock, codeBox, collapsed, contextLine, linked, mrkdwn, plain, richList, tableBlock } from './slack-rich.ts'

export const OPS_CATEGORIES = ['payments', 'releases', 'alerts'] as const
export type OpsCategory = (typeof OPS_CATEGORIES)[number]
export const OPS_SEVERITIES = ['info', 'warn', 'urgent', 'resolved'] as const
export type OpsSeverity = (typeof OPS_SEVERITIES)[number]
export type OpsSource = 'app' | 'github' | 'sentry' | 'uptime' | 'mushi'

export const OPS_TITLE_MAX = 150
export const OPS_BODY_MAX = 600
export const OPS_FACTS_MAX = 8
export const OPS_FACT_LABEL_MAX = 40
export const OPS_FACT_VALUE_MAX = 200

export interface OpsFact {
  label: string
  value: string
}

/**
 * A small chart a sender may add to a report (ADR 0120, 2026-12-24), drawn by
 * Slack itself (Block Kit `data_visualization`). Slack's limits: a title of 50
 * characters, names and labels of 20, at most 20 points, and one value per
 * label in every series.
 */
export interface OpsChart {
  type: 'bar' | 'line'
  title: string
  /** What the numbers are, beside the axis ("US dollars"). */
  unit?: string | null
  labels: string[]
  series: Array<{ name: string; values: number[] }>
}

export const OPS_CHART_TITLE_MAX = 50
export const OPS_CHART_NAME_MAX = 20
export const OPS_CHART_POINTS_MAX = 20
export const OPS_CHART_SERIES_MAX = 4

/** A small table a sender may add to a report: the first column names the row. */
export interface OpsTable {
  columns: string[]
  rows: string[][]
}

export const OPS_TABLE_COLUMNS_MAX = 5
export const OPS_TABLE_ROWS_MAX = 12
export const OPS_TABLE_CELL_MAX = 60

/** What a sender (an app, or one of Mushi Mushi's sources) asks to record. */
export interface OpsEventInput {
  category: OpsCategory
  severity: OpsSeverity
  kind: string
  title: string
  body?: string | null
  facts?: OpsFact[]
  chart?: OpsChart | null
  table?: OpsTable | null
  url?: string | null
  amountMinor?: number | null
  currency?: string | null
  threadKey?: string | null
  dedupeKey?: string | null
  occurredAt?: string | null
  source?: OpsSource
}

/** The stored row, as the delivery and the console read it. */
export interface OpsEventRow {
  id: string
  organization_id: string
  project_id: string | null
  category: OpsCategory
  severity: OpsSeverity
  kind: string
  title: string
  body: string | null
  facts: OpsFact[]
  url: string | null
  amount_minor: number | null
  currency: string | null
  thread_key: string | null
  dedupe_key: string | null
  parent_id: string | null
  occurred_at: string
  source: OpsSource
  slack_channel: string | null
  slack_ts: string | null
  slack_thread_ts: string | null
  slack_error: string | null
  acked_by: string | null
  acked_at: string | null
  created_at?: string
  /** Incident state on a root (20261205600000, ADR 0120); absent before that migration. */
  repeat_count?: number | null
  reopen_count?: number | null
  last_seen_at?: string | null
  resolved_at?: string | null
  escalated_at?: string | null
  held_for?: 'digest' | 'quiet' | 'folded' | null
  digest_sent_at?: string | null
  /** 20261225090000; absent before that migration. */
  chart?: OpsChart | null
  /** The report's table, under the column's name (20261225090000). */
  fact_table?: OpsTable | null
  /** The escalation reply's ts, so it can be brought up to date when the incident closes (20261225090000). */
  escalation_ts?: string | null
}

// ── PII guard ───────────────────────────────────────────────────────────────

/** A word an address can start with, and the address's domain (group 1) when it is one: each word is read once. */
const EMAIL_RE = /[A-Z0-9._%+-]+(?:@([A-Z0-9-]+(?:\.[A-Z0-9-]+)*\.[A-Z]{2,}))?/gi
// International form: + then 8 to 15 digits with optional spaces, dots,
// hyphens and parentheses between them.
const INTL_PHONE_RE = /(?<![\w+])\+\d[\d\s().-]{6,22}\d(?![\w])/g
// Local forms: 090-1234-5678, 03 1234 5678, (555) 123-4567, 555.123.4567.
// Bounded on both sides by a non-word, non-hyphen character, so a run inside a
// UUID, a SHA or an invoice id never matches, and the last group needs 3-4
// digits, so an ISO date (2026-11-17) never matches.
const LOCAL_PHONE_RE = /(?<![\w.-])(?:\(\d{2,4}\)\s?|\d{2,4}[\s.-])\d{2,4}[\s.-]\d{3,4}(?![\w.-])/g

function digitCount(s: string): number {
  return s.replace(/\D/g, '').length
}

function phoneMatches(text: string): string[] {
  const out: string[] = []
  for (const m of text.matchAll(INTL_PHONE_RE)) {
    const n = digitCount(m[0])
    if (n >= 8 && n <= 15) out.push(m[0])
  }
  for (const m of text.matchAll(LOCAL_PHONE_RE)) {
    const n = digitCount(m[0])
    if (n >= 9 && n <= 12) out.push(m[0])
  }
  return out
}

/** 'email' or 'phone' when the text carries one, else null. */
export function findPii(text: string | null | undefined): 'email' | 'phone' | null {
  if (!text) return null
  for (const m of text.matchAll(EMAIL_RE)) if (m[1]) return 'email'
  return phoneMatches(text).length > 0 ? 'phone' : null
}

/** The first field of an event that carries PII, for a 422 that says where. */
export function findEventPii(input: Pick<OpsEventInput, 'title' | 'body' | 'facts'>): { field: string; kind: 'email' | 'phone' } | null {
  const fields: Array<[string, string | null | undefined]> = [
    ['title', input.title],
    ['body', input.body],
    ...(input.facts ?? []).flatMap((f, i): Array<[string, string]> => [
      [`facts[${i}].label`, f.label],
      [`facts[${i}].value`, f.value],
    ]),
  ]
  for (const [field, value] of fields) {
    const kind = findPii(value)
    if (kind) return { field, kind }
  }
  return null
}

/** An email becomes its domain (`@example.com`), a phone number `[phone]`. */
export function redactPii(text: string): string {
  return hidePhones(text.replace(EMAIL_RE, (word, domain?: string) => (domain ? `@${domain}` : word)))
}

/** Each number found is hidden wherever it stands, also inside a longer word: one read, however many there are. */
function hidePhones(text: string): string {
  const phones = new Set(phoneMatches(text))
  if (phones.size === 0) return text
  const lengths = [...new Set([...phones].map((p) => p.length))].sort((a, b) => b - a)
  let out = ''
  let hidden = 0
  for (let i = 0; i < text.length; i++) {
    const length = '0123456789(+'.includes(text[i]!) ? lengths.find((n) => phones.has(text.slice(i, i + n))) : undefined
    if (!length) continue
    // Numbers that overlap are hidden as one, to the end of the last.
    if (i >= hidden) out += `${text.slice(hidden, i)}[phone]`
    hidden = Math.max(hidden, i + length)
  }
  return out + text.slice(hidden)
}

/** Redact every text field of an event (Mushi Mushi's own sources). */
export function redactEventPii(input: OpsEventInput): OpsEventInput {
  return {
    ...input,
    title: redactPii(input.title),
    body: input.body ? redactPii(input.body) : input.body,
    facts: input.facts?.map((f) => ({ label: redactPii(f.label), value: redactPii(f.value) })),
  }
}

/** Trim every field to the stored bounds (a source never fails on length). */
export function clampEvent(input: OpsEventInput): OpsEventInput {
  const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s)
  return {
    ...input,
    title: cut(input.title.replace(/\s+/g, ' ').trim() || input.kind, OPS_TITLE_MAX),
    body: input.body ? cut(input.body.trim(), OPS_BODY_MAX) : null,
    facts: (input.facts ?? [])
      .filter((f) => f.label.trim() && f.value.trim())
      .slice(0, OPS_FACTS_MAX)
      .map((f) => ({ label: cut(f.label.trim(), OPS_FACT_LABEL_MAX), value: cut(f.value.trim(), OPS_FACT_VALUE_MAX) })),
    url: input.url && /^https:\/\//.test(input.url) ? input.url.slice(0, 2000) : null,
    threadKey: input.threadKey ? input.threadKey.slice(0, 200) : null,
    dedupeKey: input.dedupeKey ? input.dedupeKey.slice(0, 200) : null,
  }
}

// ── Money ───────────────────────────────────────────────────────────────────

/** Minor units → "¥12,000" / "$1,234.50". Unknown currencies fall back to "12.34 XYZ". */
export function formatMoney(amountMinor: number, currency: string): string {
  try {
    const fmt = new Intl.NumberFormat('en-US', { style: 'currency', currency })
    const digits = fmt.resolvedOptions().maximumFractionDigits ?? 2
    return fmt.format(amountMinor / 10 ** digits)
  } catch {
    return `${(amountMinor / 100).toFixed(2)} ${currency}`
  }
}

/** True for an event that takes money back (a refund or a chargeback). */
export function isRefundKind(kind: string): boolean {
  return /refund|chargeback|reversal/i.test(kind)
}

// ── Slack message ───────────────────────────────────────────────────────────

/** True for a scheduled summary (`sales.daily`, `ops.digest`), not one payment or one alert. */
function isReportKind(kind: string): boolean {
  return /(^|\.)(daily|weekly|digest|report|rollup)$/.test(kind)
}

/** A glanceable mark: 💳 payment, ↩️ refund, 📊 daily report, ⚠️ warn, 🔴 urgent, 🚀 release, ✅ resolved, 🔔 other alert. */
export function opsEmoji(e: Pick<OpsEventInput, 'category' | 'severity' | 'kind'>): string {
  if (e.severity === 'resolved') return '✅'
  if (e.severity === 'urgent') return '🔴'
  if (e.severity === 'warn') return '⚠️'
  if (e.category === 'releases') return '🚀'
  // A day's report is not a sale: a card mark on it reads as "someone paid".
  if (isReportKind(e.kind)) return '📊'
  if (e.category === 'payments') return isRefundKind(e.kind) ? '↩️' : '💳'
  return '🔔'
}

export interface OpsMessageContext {
  /** The app's name, lowercase, as the team writes it (`glot.it`). */
  appName: string | null
  /** https URL of the app's icon, if any. */
  iconUrl: string | null
  /** The console's Ops feed for this event, if ADMIN_BASE_URL is set. */
  consoleUrl: string | null
}

export const OPS_ACTION_ACK = 'ops_ack'
/** The legacy Mute 24h button (messages posted before 2026-11-20). Muted the whole app; now mutes the alert. */
export const OPS_ACTION_MUTE = 'ops_mute'
/** The ⋯ menu on an alert: "Open in Mushi Mushi" (a link) and "Mute this alert for 24 h" (`ops_mute:<event id>`). */
export const OPS_ACTION_MORE = 'ops_more'
/** The overflow option value that mutes one alert: `ops_mute:<event id>`. */
export const OPS_MUTE_OPTION_PREFIX = 'ops_mute:'

/** At most this many fields under the summary; the rest go in one context line. */
const OPS_FIELDS_MAX = 4
/** At most this many elements in the actions row. */
const OPS_ACTIONS_MAX = 3
/** Repeats of one fingerprint thread under the first post for this long. */
export const OPS_REPEAT_WINDOW_MS = 24 * 60 * 60_000

const CATEGORY_LABEL: Record<OpsCategory, string> = { payments: 'Payments', releases: 'Releases', alerts: 'Alerts' }

/** Every mark opsEmoji uses, so a title that already starts with one is not marked twice. */
const OPS_MARKS = ['✅', '🔴', '⚠️', '⚠', '🚀', '↩️', '↩', '💳', '📊', '🔔']

/** Slack refuses a section text over 3,000 characters. */
const SECTION_MAX = 2900

/**
 * The title without a leading mark the renderer adds itself (mushi-mushi's own
 * release posts arrived as "🚀 Admin console 0.1.700 is live" and rendered as
 * "🚀 🚀 …"). Never empty: an all-emoji title keeps its text.
 * @internal Exported for tests.
 */
/**
 * CI and release markers a PR title carries for the pipelines ("[skip ota]",
 * "[skip mobile]", "[skip ci]", "[skip release]", "[release:all]"). They steer
 * the deploy and mean nothing to a reader, so the post never shows them
 * (2026-11-20: "help her take photo web is live · fix(events): … [skip ota]").
 */
const CI_MARKERS = /(?<!\s)\s*\[(?:skip[ -](?:ci|mobile|ota|release|actions|android|ios)|release:[^\]]*|no ci)\]/gi

export function stripLeadingMark(title: string): string {
  // A marker ends in "]", so nothing after the last one can be a marker.
  const last = title.lastIndexOf(']') + 1
  const unmarked = (title.slice(0, last).replace(CI_MARKERS, '') + title.slice(last)).trim()
  if (unmarked && unmarked !== title.trim()) title = unmarked
  let t = title.trim()
  for (let i = 0; i < 3; i++) {
    const mark = OPS_MARKS.find((m) => t.startsWith(m))
    if (!mark) break
    t = t.slice(mark.length).replace(/^\uFE0F/, '').trimStart()
  }
  return t || title.trim()
}

/** The environment the sender verified (an `Environment` fact), else null. Never assumed. */
function eventEnvironment(e: Pick<OpsEventRow, 'facts'>): string | null {
  const f = (e.facts ?? []).find((x) => /^environment$/i.test(x.label.trim()))
  const v = f?.value.trim()
  return v && !/^(not set|unknown|none)$/i.test(v) ? v : null
}

/** A fact label as mrkdwn bold, minus the characters that would break the bold. */
function boldLabel(label: string): string {
  const clean = escapeMrkdwn(label.replace(/[*_~`]/g, '').trim()) || 'Detail'
  return `*${clean}*`
}

/** The amount with its sign, or null when the event carries none. */
function eventAmount(e: Pick<OpsEventRow, 'amount_minor' | 'currency' | 'kind'>): string | null {
  if (e.amount_minor == null || !e.currency) return null
  return `${isRefundKind(e.kind) ? '−' : ''}${formatMoney(Math.abs(e.amount_minor), e.currency)}`
}

/** Whether a text says this sum: "¥500" is not in "¥500,000". */
function statesAmount(text: string, amount: string): boolean {
  const sum = amount.replace('−', '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`(?<![\\d.,])${sum}(?!\\d|[.,]\\d)`).test(text)
}

/** The amount first, then the sender's facts, minus the Environment the context line shows. */
function eventFacts(e: Pick<OpsEventRow, 'facts' | 'amount_minor' | 'currency' | 'kind'>): OpsFact[] {
  const out: OpsFact[] = []
  const amount = eventAmount(e)
  if (amount) out.push({ label: 'Amount', value: amount })
  const env = eventEnvironment(e as Pick<OpsEventRow, 'facts'>)
  for (const f of e.facts ?? []) {
    // A verified environment is in the context line; "not set" stays a fact so nobody reads it as production.
    if (env && /^environment$/i.test(f.label.trim())) continue
    // The amount is already the first field: the sender's own "Amount" says it twice, unless it holds another sum.
    if (out[0]?.label === 'Amount' && /^amount$/i.test(f.label.trim()) && statesAmount(f.value, out[0].value)) continue
    out.push(f)
  }
  return out
}

/** The facts line used by `/kensaurus` answers: `label: value · …`, the amount first. */
export function factsLine(e: Pick<OpsEventRow, 'facts' | 'amount_minor' | 'currency' | 'kind'>): string | null {
  const parts = eventFacts({ ...e, facts: e.facts ?? [] }).map((f) => `${boldLabel(f.label)}: ${escapeMrkdwn(f.value)}`)
  return parts.length ? parts.join('  ·  ').slice(0, 2900) : null
}

/** `<!date^…>`: Slack shows the reader's local time; the fallback is UTC. */
function slackTime(iso: string): string | null {
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) return null
  return `<!date^${Math.floor(ms / 1000)}^{date_short_pretty} {time}|${shortUtc(iso)}>`
}

/** A payment's amount, unless the title already states it. */
function untitledAmount(e: Pick<OpsEventRow, 'category' | 'amount_minor' | 'currency' | 'kind'>, title: string): string | null {
  const amount = e.category === 'payments' ? eventAmount(e) : null
  return amount && !statesAmount(title, amount) ? amount : null
}

/** A title shorter than this gets the summary's first line after it in the one-line text. */
const NOTIFICATION_SHORT_TITLE = 48
/** The most the one-line text carries from the summary. */
const NOTIFICATION_SUMMARY_MAX = 110

/**
 * The top-level `text`: the news in one line. It is all a push notification,
 * a channel preview or a bridge into another chat shows (owner, 2026-12-14:
 * "💳 kensaur.us: kensaurus daily · 2026-12-14" said nothing), so it must
 * stand alone: the app, what happened, the amount of a payment the title does
 * not already state, the environment the sender verified, and for a short
 * title the summary's first line.
 */
function opsNotificationText(
  e: Pick<OpsEventRow, 'category' | 'severity' | 'kind' | 'title' | 'facts' | 'body' | 'amount_minor' | 'currency' | 'chart' | 'fact_table'>,
  appName: string | null,
): string {
  const app = escapeMrkdwn(appName ?? 'mushi mushi')
  const title = stripLeadingMark(e.title)
  const env = e.category !== 'releases' ? eventEnvironment(e) : null
  const amount = untitledAmount(e, title)
  // Beside a chart or a table the body is small print.
  const firstLine = (e.chart || e.fact_table ? '' : (e.body ?? '')).split('\n').map((l) => l.trim()).find(Boolean) ?? ''
  const summary = title.length < NOTIFICATION_SHORT_TITLE && firstLine && firstLine !== title ? cutAtWord(firstLine, NOTIFICATION_SUMMARY_MAX) : null
  return [
    `${opsEmoji(e)} ${app}: ${escapeMrkdwn(title)}`,
    amount ? ` · ${escapeMrkdwn(amount)}` : '',
    env ? ` (${escapeMrkdwn(env)})` : '',
    summary ? ` — ${escapeMrkdwn(summary)}` : '',
  ].join('')
}

function button(actionId: string, text: string, extra: Record<string, unknown>): Record<string, unknown> {
  return { type: 'button', action_id: actionId, text: { type: 'plain_text', text, emoji: true }, ...extra }
}

/**
 * The actions row, at most three elements, by kind:
 *   - an open alert (ADR 0120: ONE primary call to action): "Open in Mushi
 *     Mushi" first and primary (the incident in the console, where it is fixed),
 *     then Acknowledge until somebody has, then a ⋯ menu with Open (the source) and "Mute this
 *     alert for 24 h" (this alert's kind and fingerprint only: never the app,
 *     never payments or releases). Without a console link, Open is primary;
 *     without either, Acknowledge is;
 *   - a release, a payment or a resolve: Open and Open in Mushi Mushi. Nothing
 *     to acknowledge, nothing to mute.
 */
function opsActions(e: Pick<OpsEventRow, 'id' | 'category' | 'severity' | 'url' | 'project_id' | 'acked_at'>, consoleUrl: string | null): Record<string, unknown>[] {
  const open = e.url ? button('ops_open', 'Open', { url: e.url }) : null
  const consoleBtn = consoleUrl ? button('ops_open_console', 'Open in Mushi Mushi', { url: consoleUrl }) : null
  if (e.category !== 'alerts' || e.severity === 'resolved') return [open, consoleBtn].filter((b): b is Record<string, unknown> => b !== null)

  const primary = consoleBtn ?? open
  const out: Record<string, unknown>[] = []
  if (primary) out.push({ ...primary, style: 'primary' })
  if (!e.acked_at) out.push(button(OPS_ACTION_ACK, 'Acknowledge', { value: e.id, ...(primary ? {} : { style: 'primary' }) }))
  const menu: Record<string, unknown>[] = []
  if (open && primary !== open) menu.push({ text: { type: 'plain_text', text: 'Open', emoji: true }, value: 'ops_open', url: open.url })
  if (e.project_id) menu.push({ text: { type: 'plain_text', text: 'Mute this alert for 24 h', emoji: true }, value: `${OPS_MUTE_OPTION_PREFIX}${e.id}` })
  // Slack refuses an overflow menu with fewer than two options (invalid_blocks): a lone item is a button.
  if (menu.length >= 2) out.push({ type: 'overflow', action_id: OPS_ACTION_MORE, options: menu })
  else if (menu.length === 1) {
    const only = menu[0] as { value: string; url?: string; text: { text: string } }
    out.push(only.url ? button('ops_open', only.text.text, { url: only.url }) : button(OPS_ACTION_MUTE, 'Mute 24h', { value: e.id }))
  }
  return out.slice(0, OPS_ACTIONS_MAX)
}

/** The chart as Slack's own block, or null when it does not meet Slack's rules (then the text alone posts). */
export function chartBlock(chart: OpsChart | null | undefined): Record<string, unknown> | null {
  if (!chart || !Array.isArray(chart.labels) || !Array.isArray(chart.series)) return null
  const { labels, series } = chart
  const named = (names: string[], max: number) => names.length >= 1 && names.length <= max && new Set(names).size === names.length && names.every((n) => n.length >= 1 && n.length <= OPS_CHART_NAME_MAX)
  if (!named(labels, OPS_CHART_POINTS_MAX) || !named(series.map((x) => x.name), OPS_CHART_SERIES_MAX)) return null
  if (series.some((x) => x.values.length !== labels.length || !x.values.every(Number.isFinite))) return null
  return {
    type: 'data_visualization',
    title: chart.title.slice(0, OPS_CHART_TITLE_MAX),
    chart: {
      type: chart.type,
      series: series.map((x) => ({ name: x.name, data: labels.map((label, i) => ({ label, value: x.values[i] })) })),
      axis_config: { categories: labels, ...(chart.unit ? { y_label: chart.unit.slice(0, OPS_CHART_TITLE_MAX) } : {}) },
    },
  }
}

/**
 * chat.postMessage `text` + `blocks` for one event, one format for every kind:
 *
 *   text      the news in one line ("🚀 yen-yen: Android 1.22.67 sent to Google
 *             Play", "🔴 glot.it: Practice page error (production)");
 *   context   the app icon, then name · category · environment · time;
 *   header    the emoji, the title and a payment's amount, plain_text (the
 *             title is shown once, and no sender text is ever parsed);
 *   context   an open alert's state, right under its title;
 *   section   why it matters, and the summary; a line Sentry's code wrote is
 *             in a code box;
 *   section   up to four fields (eight in a report); the rest of the facts,
 *             and every bare id, in one context line; a release's facts are
 *             all in that line;
 *   table, chart   the sender's, if any; what the sender says about them is
 *             small print below;
 *   actions   up to three (opsActions).
 *
 * Block Kit only, never legacy attachments: with attachments Slack renders the
 * top-level text as a visible line, which doubled every title.
 */
export function buildOpsMessage(event: OpsEventRow, ctx: OpsMessageContext): { text: string; blocks: unknown[] } {
  const e = event.category === 'releases' ? readableRelease(event) : event
  const app = ctx.appName ?? 'mushi mushi'
  const title = stripLeadingMark(e.title)
  const env = eventEnvironment(e)
  const blocks: unknown[] = []

  const meta = [escapeMrkdwn(app), CATEGORY_LABEL[e.category] ?? e.category, env ? escapeMrkdwn(env) : null, slackTime(e.occurred_at)].filter(Boolean).join('  ·  ')
  const contextElements: unknown[] = []
  if (ctx.iconUrl) contextElements.push({ type: 'image', image_url: ctx.iconUrl, alt_text: app })
  contextElements.push(mrkdwn(meta))
  blocks.push({ type: 'context', elements: contextElements })

  const amount = untitledAmount(e, title)
  const tail = amount ? ` · ${amount}` : ''
  // The title gives way, never the amount.
  const header = `${`${opsEmoji(e)} ${title}`.slice(0, 150 - tail.length)}${tail}`
  blocks.push({ type: 'header', text: { type: 'plain_text', text: header, emoji: true } })
  const openAlert = e.category === 'alerts' && e.severity !== 'resolved'
  // The incident's state (ADR 0120): New / Still open ×N / Flapping ×N, edited in place as it changes.
  if (openAlert) blocks.push(contextLine(opsStatusLine(e)))
  const why = openAlert ? opsWhyLine(e.kind) : null
  const body = e.body?.trim() ?? ''
  const chart = chartBlock(e.chart)
  const table = e.fact_table?.rows?.length ? tableBlock(e.fact_table.columns, e.fact_table.rows) : null
  const code = body !== '' && e.kind.startsWith('sentry.')
  const smallPrint = body !== '' && (chart !== null || table !== null)
  const bodyText = [why, code || smallPrint || !body ? null : escapeMrkdwn(body)].filter(Boolean).join('\n')
  if (bodyText) blocks.push({ type: 'section', text: mrkdwn(bodyText.slice(0, SECTION_MAX)) })
  // Sentry bodies fence their JSON; the box shows fences as they are.
  if (code) blocks.push(codeBox(body.replace(/\s*```\s*/g, '\n').trim() || body))

  // The amount is in the header already, unless a long title pushed it out.
  const sum = e.category === 'payments' ? eventAmount(e) : null
  const facts = eventFacts(e).slice(sum && statesAmount(header, sum) ? 1 : 0)
  const inFields = e.category === 'releases' ? 0 : isReportKind(e.kind) ? OPS_FACTS_MAX : OPS_FIELDS_MAX
  const fields = facts.filter((f) => !isBareId(f.value)).slice(0, inFields)
  if (fields.length) blocks.push({ type: 'section', fields: fields.map((f) => mrkdwn(`${boldLabel(f.label)}\n${factValue(f)}`.slice(0, 2000))) })
  const rest = facts.filter((f) => !fields.includes(f))
  if (rest.length) blocks.push(contextLine(rest.map((f) => `${boldLabel(f.label)}: ${factValue(f)}`).join('  ·  ').slice(0, SECTION_MAX)))
  if (table) blocks.push(table)
  if (chart) blocks.push(chart)
  if (smallPrint) blocks.push(contextLine(escapeMrkdwn(body).slice(0, SECTION_MAX)))

  const actions = opsActions(e, ctx.consoleUrl)
  if (actions.length) blocks.push({ type: 'actions', elements: actions })
  // `text` is the notification and the fallback: escaped too, or a title such
  // as "<!channel>" from a Sentry error message would ping the whole channel.
  return { text: opsNotificationText(e, app), blocks }
}

/** A provider's id (re_3Pq…, a commit): for looking something up, never the news. */
function isBareId(value: string): boolean {
  return /^(?:[a-z]{2,12}_[A-Za-z0-9_]{6,}|[0-9a-f]{7,40})$/.test(value.trim())
}

/** Facts about code: a page, a version, a commit. */
const CODE_FACT = /^(?:page|path|route|where|url|commit|release|version|build|function|file|branch|culprit)$/i

/** A fact's value as mrkdwn; what a machine would type is set as code. */
function factValue(f: OpsFact): string {
  const v = f.value.trim()
  const code = isBareId(v) || (CODE_FACT.test(f.label.trim()) && v.length <= 80 && /[\d/]/.test(v) && !/https?:/.test(v))
  return code && !v.includes('`') ? `\`${escapeMrkdwn(oneLine(v))}\`` : escapeMrkdwn(f.value)
}

/** HH:MM UTC, short enough for a context line. */
export function shortUtc(iso: string): string {
  const d = new Date(iso)
  return Number.isFinite(d.getTime()) ? `${d.toISOString().slice(11, 16)} UTC` : ''
}

/** An incident's title without the words that describe it while it was open. */
function incidentTitle(title: string): string {
  return stripLeadingMark(title).replace(/^Regressed:\s+/i, '')
}

/** What closed the incident, without the incident's own title: "Resolved in Sentry: X" under "X" says X twice. */
function resolveNote(title: string, parentTitle: string): string {
  const note = stripLeadingMark(title)
  const named = /^(Resolved in Sentry):\s+(.+)$/i.exec(note)
  // Both titles can be cut at different lengths, so the shorter one decides.
  const bare = (t: string) => incidentTitle(t).replace(/…$/, '').toLowerCase()
  if (!named) return `*Resolved:* ${escapeMrkdwn(note)}`
  const [x, y] = [bare(named[2]!), bare(parentTitle)]
  return x.startsWith(y) || y.startsWith(x) ? `*${escapeMrkdwn(named[1]!)}*` : `*Resolved:* ${escapeMrkdwn(note)}`
}

/**
 * The parent's new look once its incident resolved: the same message with ✅
 * in place of its status mark, a "Resolved: …" line, and no buttons but the
 * links. The resolve itself is a reply in the thread.
 */
export function buildResolvedParent(parent: OpsEventRow, resolved: Pick<OpsEventRow, 'title' | 'occurred_at'>, ctx: OpsMessageContext): { text: string; blocks: unknown[] } {
  const title = incidentTitle(parent.title)
  const original = buildOpsMessage({ ...parent, title, severity: 'resolved' }, { ...ctx })
  const when = slackTime(resolved.occurred_at)
  // ADR 0120: how long it was open, and how often it came back (a flapping incident is one message).
  const openMs = Date.parse(resolved.occurred_at) - Date.parse(parent.occurred_at)
  const span = Number.isFinite(openMs) && openMs > 0 ? `  ·  open ${humanSpan(openMs)}` : ''
  const reopens = Math.max(0, parent.reopen_count ?? 0)
  // G2 (2026-12-06): a repeated incident kept its count once resolved ("seen 5 times").
  const repeats = Math.max(0, parent.repeat_count ?? 0)
  const back = reopens > 0 ? `  ·  came back ${reopens} ${reopens === 1 ? 'time' : 'times'}` : repeats > 0 ? `  ·  seen ${repeats + 1} times` : ''
  const line = `${resolveNote(resolved.title, parent.title)}${when ? `  ·  ${when}` : ''}${span}${back}`
  const blocks = [...original.blocks]
  const headerAt = blocks.findIndex((b) => (b as { type?: string }).type === 'header')
  blocks.splice(headerAt + 1, 0, contextLine(line))
  return { text: `✅ ${escapeMrkdwn(ctx.appName ?? 'mushi mushi')}: ${escapeMrkdwn(title)} (resolved)`, blocks }
}

// ── Releases ────────────────────────────────────────────────────────────────

/** Where a release landed, in the order the day's summary counts them. */
const SURFACES = {
  web: ['🌐', 'web', 'web'],
  app: ['📱', 'app update', 'app updates'],
  store: ['🏪', 'store release', 'store releases'],
  server: ['⚙️', 'server', 'server'],
  console: ['🖥️', 'console', 'console'],
  docs: ['📝', 'docs', 'docs'],
  npm: ['📦', 'package', 'packages'],
} as const
type Surface = keyof typeof SURFACES

const CHANGE_GROUPS = [
  { mark: '✨', name: 'New', types: ['feat'] },
  { mark: '🔧', name: 'Fixed', types: ['fix', 'perf', 'revert'] },
  { mark: '🧹', name: 'Upkeep', types: ['chore', 'ci', 'build', 'refactor', 'test', 'style', 'docs'] },
  { mark: '🚀', name: 'Also out', types: [] as string[] },
] as const
const UPKEEP = 2
const ALSO_OUT = CHANGE_GROUPS.length - 1

interface ReadRelease {
  /** What was released, as the sender put it ("glot.it web 1.122.1 is live"). */
  head: string
  /** What changed, in the pull request's words, without its prefix and number. */
  change: string | null
  /** Index into CHANGE_GROUPS. */
  group: number
  pr: string | null
  surfaces: Surface[]
}

/** Senders write a release as "<what> is live · <commit subject>", or put the subject in the body. */
export function readRelease(e: Pick<OpsEventRow, 'title' | 'body' | 'facts'>): ReadRelease {
  const title = stripLeadingMark(e.title)
  const at = title.indexOf(' · ')
  const first = stripLeadingMark((e.body ?? '').split('\n')[0] ?? '')
  const bareSha = /^[0-9a-f]{7,40} is live( in [\w-]+)?$/i.exec(title)
  const typed = /^(\w+)(?:\([^)]*\))?!?:\s+\S/
  const subject = at > 0 ? title.slice(at + 3) : first && (bareSha || typed.test(first) || /\(#\d+\)$/.test(first)) ? first : null
  const type = subject ? typed.exec(subject)?.[1]?.toLowerCase() : undefined
  const known = CHANGE_GROUPS.findIndex((g) => (g.types as readonly string[]).includes(type ?? ''))
  let change = subject ? (known >= 0 ? subject.replace(/^[^:]*:\s+/, '') : subject).replace(/\s*\(#\d+\)$/, '').trim() : null
  if (change) change = change[0]!.toUpperCase() + change.slice(1)
  const head = at > 0 ? title.slice(0, at) : bareSha ? `Live${bareSha[1] ?? ''}` : title
  const prFact = (e.facts ?? []).map((f) => /#(\d+)\b/.exec(f.value)?.[1]).find(Boolean)

  const surfaces: Surface[] = []
  if (/\bnpm\b|registry/i.test(head)) surfaces.push('npm')
  else if (/\bOTA\b|live update|update is rolling out/i.test(head)) surfaces.push('app')
  else if (/app store|google play|\bto play\b|testflight/i.test(head)) surfaces.push('store')
  else if (/edge function|\bAPI\b|backend/i.test(head)) surfaces.push('server')
  else if (/\bdocs\b/i.test(head)) surfaces.push('docs')
  else if (/\bconsole\b/i.test(head)) surfaces.push('console')
  else if (/\bweb\b|^live\b/i.test(head)) surfaces.push('web')
  // One post can stand for two places: "… web is live" with "App update 3.20.0 published" under it.
  if (/^app update\b.*\bpublished/i.test(first) && !surfaces.includes('app')) surfaces.push('app')
  return { head, change: change || null, group: known >= 0 ? known : ALSO_OUT, pr: /\(#(\d+)\)$/.exec(subject ?? '')?.[1] ?? prFact ?? null, surfaces }
}

/** Facts that only name the pipeline: the Open button leads to the same run. */
const PIPELINE_FACTS = /^(workflow|where|repo)$/i

/** One release as people read it: what is out as the title, what changed under it, the pipeline's own facts left out. */
function readableRelease(e: OpsEventRow): OpsEventRow {
  const r = readRelease(e)
  const keep = (e.facts ?? []).filter((f) => !PIPELINE_FACTS.test(f.label.trim()))
  if (!r.change) return { ...e, facts: keep }
  const rest = (e.body ?? '').split('\n').slice(e.title.includes(' · ') ? 0 : 1).join('\n').trim()
  // "a45bc76 is live in production" says nothing: the change is the news.
  if (/^Live\b/.test(r.head)) return { ...e, title: r.change, body: [r.head, rest].filter(Boolean).join('\n'), facts: keep }
  return { ...e, title: r.head, body: [r.change, rest].filter(Boolean).join('\n'), facts: keep }
}

/** At most this many lines in a day's release message. */
export const OPS_ROLLUP_LINES_MAX = 15

interface DayChange {
  group: number
  text: string
  url: string | null
  at: string
  surfaces: Surface[]
}

/**
 * The day's releases as changes, newest first. One change is one line however
 * many places it went to: its web, app and server releases share a commit, a
 * pull request or the same words. An app's own post wins over Mushi Mushi's
 * GitHub "… is live" post for the same change; superseded rows are left out.
 */
export function dayChanges(rows: OpsEventRow[]): DayChange[] {
  const live = rows.filter((r) => !isSupersededRelease(r)).sort((a, b) => Date.parse(b.occurred_at) - Date.parse(a.occurred_at))
  const groups: Array<{ keys: Set<string>; items: Array<{ row: OpsEventRow; read: ReadRelease }> }> = []
  for (const row of live) {
    const read = readRelease(row)
    const commit = eventCommit(row)
    const keys = [commit && `c:${commit}`, read.pr && `p:${read.pr}`, read.change && `t:${read.change.toLowerCase()}`].filter((k): k is string => Boolean(k))
    // The same words under two pull requests are two changes ("version packages").
    const otherPr = (g: Set<string>) => read.pr && !g.has(`p:${read.pr}`) && [...g].some((k) => k.startsWith('p:'))
    const [into, ...also] = groups.filter((g) => keys.some((k) => g.keys.has(k) && !(k.startsWith('t:') && otherPr(g.keys))))
    if (!into) {
      groups.push({ keys: new Set(keys), items: [{ row, read }] })
      continue
    }
    // This row can be what ties two groups together: one knew the commit, the other the words.
    for (const g of also) {
      into.items.push(...g.items)
      g.keys.forEach((k) => into.keys.add(k))
      groups.splice(groups.indexOf(g), 1)
    }
    into.items.push({ row, read })
    keys.forEach((k) => into.keys.add(k))
  }
  return groups.flatMap(({ items }) => {
    const own = items.filter((i) => i.row.source !== 'github')
    const from = own.length ? own : items
    // The commit subject may only be in the GitHub post.
    const told = from.find((i) => i.read.change) ?? items.find((i) => i.read.change)
    const landed = new Set(from.flatMap((i) => i.read.surfaces))
    const surfaces = (Object.keys(SURFACES) as Surface[]).filter((s) => landed.has(s))
    if (told) return [{ group: told.read.group, text: told.read.change!, url: told.row.url, at: from[0]!.row.occurred_at, surfaces }]
    return from.map((i) => ({ group: ALSO_OUT, text: i.read.head, url: i.row.url, at: i.row.occurred_at, surfaces: i.read.surfaces }))
  })
}

/**
 * One app's releases of the day as ONE message (ADR 0120), edited as each
 * release lands: how many changes shipped and where they went, then one line
 * per change under New, Fixed, Upkeep and Also out. The root's Slack ts stays;
 * only its content changes, so the channel gets one post per app per day.
 */
export function buildReleaseRollup(root: OpsEventRow, rows: OpsEventRow[], ctx: OpsMessageContext): { text: string; blocks: unknown[] } {
  const all = rows.length ? rows : [root]
  const latest = all.filter((r) => !isSupersededRelease(r)).sort((a, b) => Date.parse(b.occurred_at) - Date.parse(a.occurred_at))[0] ?? root
  const changes = dayChanges(all)
  const base = buildOpsMessage({ ...latest, id: root.id }, ctx)
  if (changes.length < 2) return base

  const count = `${changes.length} changes shipped`
  const places = (Object.keys(SURFACES) as Surface[]).flatMap((s) => {
    const n = changes.filter((c) => c.surfaces.includes(s)).length
    return n ? [`${SURFACES[s][0]} ${n} ${n === 1 ? SURFACES[s][1] : SURFACES[s][2]}`] : []
  })

  const lineOf = (c: DayChange) => {
    const icons = c.surfaces.map((s) => SURFACES[s][0]).join(' ')
    return [linked(cutAtWord(c.text, 130), c.url), plain(`  ${icons}${icons ? '  ' : ''}`), clock(c.at, shortUtc(c.at))]
  }
  const listed = changes.slice(0, OPS_ROLLUP_LINES_MAX)
  const inGroup = CHANGE_GROUPS.map((_, i) => listed.filter((c) => c.group === i))
  const sections: Record<string, unknown>[] = []
  CHANGE_GROUPS.forEach((g, i) => {
    const mine = inGroup[i]!
    if (mine.length && i !== UPKEEP) sections.push(richList(`${g.mark} ${g.name}`, mine.map(lineOf)))
  })
  // Upkeep changes nothing for a user: one closed line, unless it is all there is.
  const upkeep = inGroup[UPKEEP]!
  if (upkeep.length) {
    const g = CHANGE_GROUPS[UPKEEP]
    sections.push(sections.length ? collapsed(`${g.name} (${upkeep.length})`, [richList(null, upkeep.map(lineOf))]) : richList(`${g.mark} ${g.name}`, upkeep.map(lineOf)))
  }
  if (changes.length > listed.length) sections.push(contextLine(`…and ${changes.length - listed.length} more in Mushi Mushi`))

  const keep = (type: string) => base.blocks.filter((b) => (b as { type?: string }).type === type)
  const header = { type: 'header', text: { type: 'plain_text', text: `🚀 ${count}`, emoji: true } }
  const newest = escapeMrkdwn(cutAtWord(changes[0]!.text, NOTIFICATION_SUMMARY_MAX))
  return {
    text: `🚀 ${escapeMrkdwn(ctx.appName ?? 'mushi mushi')}: ${count}, latest: ${newest}`,
    blocks: [base.blocks[0], header, ...(places.length ? [contextLine(places.join('  ·  '))] : []), ...sections, ...keep('actions')],
  }
}

// ── Fingerprints and mutes ──────────────────────────────────────────────────

/**
 * The thread an event belongs to. The sender's thread key when it gave one;
 * else, for an alert, `fp:<kind>:<title>`, so a repeat with a fresh run id
 * ("Android 1.22.62 release failed", three runs in 20 minutes) threads under
 * the first post instead of posting anew. Payments and releases have none.
 */
export function opsThreadKey(e: Pick<OpsEventInput, 'category' | 'kind' | 'title' | 'threadKey'>): string | null {
  if (e.threadKey) return e.threadKey.slice(0, 200)
  if (e.category !== 'alerts') return null
  const t = stripLeadingMark(e.title).toLowerCase().replace(/\s+/g, ' ').trim()
  return t ? `fp:${e.kind}:${t}`.slice(0, 200) : null
}

/**
 * What a Mute 24h on this event silences: its category, kind and fingerprint
 * (`alerts:deploy.failed:fp:…`). The empty scope is the whole app (the
 * `mute <app>` slash command). Only an alert can be muted from its message.
 */
export function opsMuteScope(e: Pick<OpsEventRow, 'category' | 'kind' | 'thread_key'>): string {
  return `${e.category}:${e.kind}:${e.thread_key ?? ''}`.slice(0, 300)
}

/** True when a mute row with this scope silences the event. */
export function muteCovers(scope: string | null | undefined, e: Pick<OpsEventRow, 'category' | 'kind' | 'thread_key'>): boolean {
  const s = scope ?? ''
  return s === '' || s === opsMuteScope(e)
}

/** The slack_error prefix of a GitHub release post that the app's own post for the same commit replaced. */
export const OPS_SUPERSEDED_PREFIX = 'superseded by'

/** True for a release row the app's own post replaced: counted and listed once, as the app's post. */
export function isSupersededRelease(e: { slack_error?: string | null }): boolean {
  return String(e.slack_error ?? '').startsWith(OPS_SUPERSEDED_PREFIX)
}

/** The short sha an event names (its `Commit` fact), lowercased, else null. */
export function eventCommit(e: Pick<OpsEventRow, 'facts'>): string | null {
  const f = (e.facts ?? []).find((x) => /^commit$/i.test(x.label.trim()))
  const m = /^([0-9a-f]{7,40})\b/i.exec(f?.value.trim() ?? '')
  return m ? m[1].slice(0, 7).toLowerCase() : null
}

// ── Titles from error messages ──────────────────────────────────────────────

export const OPS_ERROR_TITLE_MAX = 120

/** Cut at a word boundary to at most `max` characters, with "…" when cut. Text with no spaces (Japanese) is cut hard. */
export function cutAtWord(s: string, max: number): string {
  const t = s.trim()
  if (t.length <= max) return t
  const head = t.slice(0, max - 1)
  const space = head.lastIndexOf(' ')
  return `${(space >= max * 0.5 ? head.slice(0, space) : head).replace(/[\s,:;.-]+$/, '')}…`
}

/**
 * An error message as a title: the first line, a JSON payload moved out into a
 * code snippet, and at most 120 characters. "Langfuse HTTP 410:
 * {"_deprecation":…}" → title "Langfuse HTTP 410", snippet the JSON.
 * Empty in, empty title out: the caller picks the fallback.
 */
export function cleanErrorTitle(raw: string | null | undefined): { title: string; snippet: string | null } {
  const text = (raw ?? '').replace(/\r\n?/g, '\n').trim()
  const lines = text.split('\n')
  let first = (lines[0] ?? '').trim()
  let snippet: string | null = lines.length > 1 ? lines.slice(1).join('\n').trim() || null : null
  const json = /[{[]\s*["{[]/.exec(first)
  if (json && json.index > 0) {
    snippet = [first.slice(json.index).trim(), snippet].filter(Boolean).join('\n')
    first = first.slice(0, json.index).replace(/(?<![\s:=-])[\s:=-]+$/, '').trim()
  }
  first = first.replace(/^Error:\s+/, '')
  return { title: cutAtWord(first, OPS_ERROR_TITLE_MAX), snippet: snippet ? snippet.slice(0, 400) : null }
}

// ── Threads ─────────────────────────────────────────────────────────────────

export interface ThreadPlan {
  /** Post as a reply under this message ts. */
  threadTs: string | null
  /** Show the reply in the channel too. Always false since 2026-11-20: a resolve is a thread reply and edits the parent's mark. */
  broadcast: boolean
  /** Edit the parent with `chat.update` (a resolve under a posted parent). */
  updateParent: boolean
}

/**
 * Where an event goes, given the first event of its thread in the same org
 * and category (Slack threads live in one channel). A parent that never
 * reached Slack has no ts to reply under, so the event posts on its own.
 */
export function planThread(e: Pick<OpsEventRow, 'severity'>, parent: Pick<OpsEventRow, 'slack_ts' | 'slack_channel'> | null, channel: string): ThreadPlan {
  const ts = parent && parent.slack_ts && parent.slack_channel === channel ? parent.slack_ts : null
  if (!ts) return { threadTs: null, broadcast: false, updateParent: false }
  return { threadTs: ts, broadcast: false, updateParent: e.severity === 'resolved' }
}

// ── Slash command grammar ───────────────────────────────────────────────────

export type SalesRange = 'today' | 'week' | 'month'

export type OpsCommand =
  | { sub: 'help' }
  | { sub: 'status' }
  | { sub: 'sales'; range: SalesRange }
  | { sub: 'releases'; n: number }
  | { sub: 'alerts' }
  | { sub: 'bugs' }
  | { sub: 'ci' }
  | { sub: 'apps' }
  | { sub: 'mute'; app: string; ms: number; label: string }
  | { sub: 'unmute'; app: string }
  | { sub: 'usage'; text: string }

export const MUTE_MAX_MS = 7 * 24 * 60 * 60_000

/** `30m`, `2h`, `1d` → ms (at most 7 days), else null. */
export function parseMuteDuration(raw: string | undefined): { ms: number; label: string } | null {
  const m = /^(\d{1,3})\s*(m|min|h|hr|d|day)s?$/i.exec((raw ?? '').trim())
  if (!m) return null
  const n = Number(m[1])
  if (!n) return null
  const unit = m[2].toLowerCase()[0]
  const ms = n * (unit === 'm' ? 60_000 : unit === 'h' ? 3_600_000 : 86_400_000)
  if (ms > MUTE_MAX_MS) return null
  return { ms, label: `${n}${unit}` }
}

/** Parse the text after the command (`/kensaurus sales week` → `sales week`). */
export function parseOpsCommand(rawText: string | null | undefined): OpsCommand {
  const text = (rawText ?? '').trim()
  if (!text) return { sub: 'help' }
  const [first, ...rest] = text.split(/\s+/)
  const sub = first.toLowerCase()
  switch (sub) {
    case 'help':
    case '?':
      return { sub: 'help' }
    case 'status':
    case 'st':
      return { sub: 'status' }
    case 'sales':
    case 'revenue': {
      const r = (rest[0] ?? 'today').toLowerCase()
      if (r === 'today' || r === 'day' || r === 'd') return { sub: 'sales', range: 'today' }
      if (r === 'week' || r === 'w' || r === '7d') return { sub: 'sales', range: 'week' }
      if (r === 'month' || r === 'm' || r === '30d') return { sub: 'sales', range: 'month' }
      return { sub: 'usage', text: 'Usage: `sales [today|week|month]`' }
    }
    case 'releases':
    case 'deploys': {
      const n = rest[0] ? Number(rest[0]) : 5
      if (!Number.isInteger(n) || n < 1) return { sub: 'usage', text: 'Usage: `releases [n]` (1 to 20)' }
      return { sub: 'releases', n: Math.min(20, n) }
    }
    case 'alerts':
      return { sub: 'alerts' }
    case 'bugs':
    case 'reports':
      return { sub: 'bugs' }
    case 'ci':
      return { sub: 'ci' }
    case 'apps':
      return { sub: 'apps' }
    case 'mute': {
      const dur = parseMuteDuration(rest[rest.length - 1])
      const app = (dur ? rest.slice(0, -1) : rest).join(' ').trim()
      if (!app || !dur) return { sub: 'usage', text: 'Usage: `mute <app> <2h|1d>` (at most 7d)' }
      return { sub: 'mute', app, ms: dur.ms, label: dur.label }
    }
    case 'unmute': {
      const app = rest.join(' ').trim()
      return app ? { sub: 'unmute', app } : { sub: 'usage', text: 'Usage: `unmute <app>`' }
    }
    default:
      return { sub: 'usage', text: `Unknown command \`${escapeMrkdwn(first.slice(0, 30))}\`. Try \`help\`.` }
  }
}

/** The help card, with the team's own command name. */
export function opsHelpText(command: string): string {
  const c = escapeMrkdwn(command)
  return [
    `*${c}* — your apps at a glance`,
    `• \`${c} status\` — each app's last release, open alerts, open bugs and today's CI failures`,
    `• \`${c} sales [today|week|month]\` — payments by app and currency, refunds taken off`,
    `• \`${c} releases [n]\` — the last n releases (5 by default)`,
    `• \`${c} alerts\` — alerts nobody has acknowledged yet`,
    `• \`${c} bugs\` — the newest open bug reports per app, with links`,
    `• \`${c} ci\` — today's CI runs per app`,
    `• \`${c} apps\` — every app and when each last reported`,
    `• \`${c} mute <app> <2h|1d>\` / \`${c} unmute <app>\` — pause an app's messages here (events are still kept)`,
  ].join('\n')
}

/** Find an app by name, slug or a unique prefix of either (case-insensitive). */
export function matchApp<T extends { id: string; name: string | null; slug?: string | null }>(apps: T[], query: string): { ok: true; app: T } | { ok: false; message: string } {
  const q = query.trim().toLowerCase()
  const names = (a: T) => [a.name, a.slug].filter((v): v is string => typeof v === 'string' && v.length > 0).map((v) => v.toLowerCase())
  const exact = apps.filter((a) => names(a).includes(q))
  if (exact.length === 1) return { ok: true, app: exact[0] }
  const prefix = apps.filter((a) => names(a).some((n) => n.startsWith(q)))
  if (prefix.length === 1) return { ok: true, app: prefix[0] }
  if (prefix.length === 0) return { ok: false, message: `No app called \`${escapeMrkdwn(query)}\`. Try \`apps\`.` }
  return { ok: false, message: `\`${escapeMrkdwn(query)}\` matches ${prefix.length} apps: ${prefix.slice(0, 5).map((a) => `\`${escapeMrkdwn((a.name ?? a.id).toLowerCase())}\``).join(', ')}.` }
}
