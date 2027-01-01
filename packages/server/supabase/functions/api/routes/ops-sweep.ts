/**
 * FILE: packages/server/supabase/functions/api/routes/ops-sweep.ts
 * PURPOSE: The timed half of the Ops alert rules (ADR 0120), every 5 minutes
 *          from pg_cron (20261205600000_ops_alert_rules.sql):
 *
 *   escalation   an urgent incident nobody acknowledged, still open after the
 *                workspace's `escalate_after_min`, gets ONE reply in its thread
 *                (also shown in the channel) that mentions `escalate_to`; its
 *                status line then says "escalated". Off when unset.
 *   digest       warnings and info alerts held back (warn_delivery 'digest')
 *                go out once a day at `digest_hour` in the workspace's time
 *                zone, as ONE message grouped by app, each line with its count
 *                and whether it is still open; nothing held, nothing sent.
 *   quiet flush  alerts held during quiet hours go out as one message when
 *                the quiet hours end.
 *
 *   POST /v1/internal/ops/sweep   service role only; answers 202 at once and
 *                                 works in the background (pg_net's 30 s cut).
 *
 * Served by api-more. pg_cron posts to api-loop, which passes it on; api forwards the path too.
 */

import type { Hono } from 'npm:hono@4'
import type { Variables } from '../types.ts'
import { getServiceClient } from '../../_shared/db.ts'
import { requireServiceRoleAuth } from '../../_shared/auth.ts'
import { log as rootLog } from '../../_shared/logger.ts'
import { errorForLog } from '../../_shared/log-error.ts'
import { notifyOperator, type NotifyArgs } from '../../_shared/operator-notify.ts'
import { putOffUntil } from '../../_shared/security-check/later.ts'
import { isEndUserReport, reporterInputOf } from '../../_shared/close-notice.ts'
import { isFixUndone, type TruthAttempt } from '../../_shared/fix-report-truth.ts'
import { alarmRefusedReports } from '../../_shared/refused-report-alarm.ts'
import { SAMPLE_REPORT_METADATA_SOURCES } from '../../_shared/report-close-reasons.ts'
import { AUTOMATED_REPORT_SOURCES } from '../../_shared/team-card-gate.ts'
import {
  deliverOpsEvent,
  emitOpsEvent,
  messageContext,
  OPS_EVENT_COLUMNS,
  opsConsoleUrl,
  projectLook,
  readVaultSecret,
  recordOpsEvent,
  runInBackground,
  threadIsOpen,
  type OpsSettingsRow,
} from '../../_shared/ops-events.ts'
import { escapeMrkdwn } from '../../_shared/chat-text.ts'
import { buildOpsMessage, cutAtWord, stripLeadingMark, type OpsEventInput, type OpsEventRow } from '../../_shared/ops-format.ts'
import { collapsed, contextLine, linked, mrkdwn, plain, richList, tableBlock } from '../../_shared/slack-rich.ts'
import { escalationWaits, humanSpan, inQuietHours, localParts, rulesFrom, type OpsRules } from '../../_shared/ops-rules.ts'
import { slackApi, type SlackCallDeps } from '../../_shared/ops-slack.ts'
import { checkDbMemory, readProjectMetrics, type DbMemoryLevel } from '../../_shared/db-memory-alert.ts'

const log = rootLog.child('ops-sweep')

// deno-lint-ignore no-explicit-any
type Db = { from: (table: string) => any; rpc: (fn: string, args: Record<string, unknown>) => any }

export interface SweepDeps extends SlackCallDeps {
  now?: () => Date
  adminBaseUrl?: string | null
  /** Run the hourly checks on every call (tests). */
  everyRun?: boolean
  /** The operator notifier (tests stub it). */
  notify?: (args: NotifyArgs) => Promise<number>
  /** Reads the database host's metrics (tests stub it; default: this project's endpoint). */
  readMetrics?: () => Promise<string | null>
}

function adminBase(deps: SweepDeps): string | null {
  if (deps.adminBaseUrl !== undefined) return deps.adminBaseUrl
  try {
    const raw = (globalThis as { Deno?: { env: { get(n: string): string | undefined } } }).Deno?.env.get('ADMIN_BASE_URL')
    return raw ? raw.replace(/\/+$/, '') : null
  } catch {
    return null
  }
}

/** `<@U…>`, `<!channel>` or `<!here>` for the workspace's escalate_to. */
export function escalationMention(to: string | null): string {
  if (to === 'channel') return '<!channel>'
  if (to === 'here') return '<!here>'
  return to && /^[UW][A-Z0-9]{2,20}$/.test(to) ? `<@${to}>` : '<!here>'
}

// ── escalation ──────────────────────────────────────────────────────────────

/** Flapping longer than this escalates (lead, 2026-12-05). */
export const FLAP_ESCALATE_MS = 60 * 60_000

/**
 * Why an open, unacknowledged urgent incident escalates now, or null:
 *   - it has been open longer than the workspace's escalate_after_min;
 *   - it failed two runs in a row without recovering in between;
 *   - it has been flapping (failing, recovering, failing) for over an hour.
 */
export function escalationReason(root: Pick<OpsEventRow, 'occurred_at' | 'repeat_count' | 'reopen_count'>, rules: Pick<OpsRules, 'escalateAfterMin'>, now: Date): string | null {
  if (rules.escalateAfterMin == null) return null
  const age = now.getTime() - Date.parse(root.occurred_at)
  const reopens = Math.max(0, root.reopen_count ?? 0)
  const straight = Math.max(0, (root.repeat_count ?? 0) - reopens)
  if (reopens > 0 && age >= FLAP_ESCALATE_MS) return `Flapping for ${humanSpan(age)} (failed ${reopens + 1} times)`
  if (straight >= 1) return `Failed ${straight + 1} runs in a row without recovering`
  if (age >= rules.escalateAfterMin * 60_000) return `Still open after ${humanSpan(age)}`
  return null
}

/** Urgent, unacknowledged, still-open incidents past the threshold: one escalation reply each. */
export async function escalateOpen(db: Db, settings: OpsSettingsRow, rules: OpsRules, token: string, deps: SweepDeps, now: Date): Promise<number> {
  if (rules.escalateAfterMin == null || !settings.channel_alerts) return 0
  const activeSince = now.getTime() - 24 * 60 * 60_000
  const { data, error } = await db
    .from('ops_events')
    .select(OPS_EVENT_COLUMNS)
    .eq('organization_id', settings.organization_id)
    .eq('category', 'alerts')
    .eq('severity', 'urgent')
    .is('parent_id', null)
    .is('acked_at', null)
    .is('resolved_at', null)
    .is('escalated_at', null)
    .gte('created_at', new Date(now.getTime() - 7 * 24 * 60 * 60_000).toISOString())
    .limit(100)
  if (error) {
    log.warn('escalation read failed', { org: settings.organization_id, err: errorForLog(error) })
    return 0
  }
  let sent = 0
  for (const root of (data as OpsEventRow[] | null) ?? []) {
    // Not a reason to wake anyone: the first sweep after the quiet hours escalates it.
    if (escalationWaits(root.kind, rules, now)) continue
    if (!root.slack_ts || !root.slack_channel || root.slack_channel === 'webhook') continue
    const why = escalationReason(root, rules, now)
    if (!why) continue
    // A long-quiet incident is not escalated: only one that happened in the last day.
    if (Date.parse(root.last_seen_at ?? root.occurred_at) < activeSince) continue
    if (root.thread_key && !(await threadIsOpen(db, root.organization_id, root.project_id, root.thread_key, 'alerts'))) continue
    // Claim it first, so two overlapping sweeps never both reply.
    const stamp = now.toISOString()
    const { data: claimed, error: claimErr } = await db.from('ops_events').update({ escalated_at: stamp }).eq('id', root.id).is('escalated_at', null).select('id')
    if (claimErr || !claimed || (claimed as unknown[]).length === 0) continue
    const ctx = messageContext(await projectLook(db, root.project_id), settings, opsConsoleUrl(adminBase(deps), root))
    const link = ctx.consoleUrl ? `  <${ctx.consoleUrl}|Open in Mushi Mushi>` : ''
    const text = `${escalationMention(rules.escalateTo)} 🔺 ${why} and nobody has acknowledged it: ${escapeMrkdwn(stripLeadingMark(root.title))}.${link}`
    const reply = await slackApi<{ ts?: string }>(token, 'chat.postMessage', { channel: root.slack_channel, thread_ts: root.slack_ts, reply_broadcast: true, text, unfurl_links: false }, deps)
    if (!reply.ok) {
      log.warn('escalation reply failed', { id: root.id, err: errorForLog(reply.error) })
      await db.from('ops_events').update({ escalated_at: null }).eq('id', root.id)
      continue
    }
    // Kept so the reply can be brought up to date when the incident closes (a separate write: the column may not exist yet).
    if (typeof reply.ts === 'string') await db.from('ops_events').update({ escalation_ts: reply.ts }).eq('id', root.id)
    const edit = buildOpsMessage({ ...root, escalated_at: stamp }, ctx)
    const updated = await slackApi(token, 'chat.update', { channel: root.slack_channel, ts: root.slack_ts, text: edit.text, blocks: edit.blocks }, deps)
    if (!updated.ok) log.warn('escalation status edit failed', { id: root.id, err: errorForLog(updated.error) })
    sent++
  }
  return sent
}

// ── digest ──────────────────────────────────────────────────────────────────

export interface DigestLine {
  app: string
  title: string
  url: string | null
  count: number
  open: boolean
  severity: string
}

/** Rows of the digest's table, and lines in its closed part. */
const DIGEST_OPEN_MAX = 20
const DIGEST_CLEARED_MAX = 15

/**
 * ONE message for the held alerts: how many need a look in the title, a table
 * of those (what, which app, how often), then a closed part with what cleared
 * by itself, because there is nothing to do about it. ONE primary button.
 */
export function buildOpsDigest(input: DigestLine[], opts: { heading: string; consoleUrl: string | null }): { text: string; blocks: unknown[] } {
  // The same alert under several fingerprints is one line with its total.
  const merged = new Map<string, DigestLine>()
  for (const l of input) {
    const title = stripLeadingMark(l.title)
    const key = JSON.stringify([l.app, l.open, title])
    merged.set(key, { ...l, title, count: l.count + (merged.get(key)?.count ?? 0) })
  }
  const lines = [...merged.values()].sort((a, b) => b.count - a.count)
  const todo = lines.filter((l) => l.open)
  const done = lines.filter((l) => !l.open)
  const totals = [todo.length ? `${todo.length} to look at` : 'nothing to look at', done.length ? `${done.length} cleared` : null].filter(Boolean).join(', ')
  const blocks: unknown[] = [{ type: 'header', text: { type: 'plain_text', text: `🗞️ ${opts.heading}: ${totals}`.slice(0, 150), emoji: true } }]
  if (todo.length) {
    blocks.push(tableBlock(['To look at', 'App', 'Seen'], todo.slice(0, DIGEST_OPEN_MAX).map((l) => [linked(cutAtWord(l.title, 90), l.url), l.app, `${l.count}×`])))
    if (todo.length > DIGEST_OPEN_MAX) blocks.push(contextLine(`…and ${todo.length - DIGEST_OPEN_MAX} more to look at`))
  }
  if (done.length) {
    const items = done.slice(0, DIGEST_CLEARED_MAX).map((l) => [linked(cutAtWord(l.title, 90), l.url), plain(`  ${l.app}${l.count > 1 ? `, ${l.count}×` : ''}`)])
    if (done.length > DIGEST_CLEARED_MAX) items.push([plain(`and ${done.length - DIGEST_CLEARED_MAX} more`)])
    blocks.push(collapsed(`Cleared by themselves (${done.length})`, [richList(null, items)]))
  }
  const apps = new Set(lines.map((l) => l.app)).size
  blocks.push(contextLine(`Low-priority alerts from ${apps} ${apps === 1 ? 'app' : 'apps'}, in one message instead of one each.`))
  if (opts.consoleUrl) {
    blocks.push({ type: 'actions', elements: [{ type: 'button', action_id: 'ops_open_console', style: 'primary', text: { type: 'plain_text', text: 'Review in Mushi Mushi', emoji: true }, url: opts.consoleUrl }] })
  }
  return { text: `🗞️ ${escapeMrkdwn(opts.heading)}: ${totals}`, blocks }
}

/** True when the daily digest is due: the digest hour has come and today's has not gone out. */
export function digestDue(rules: OpsRules, lastDigestAt: string | null | undefined, now: Date): boolean {
  const here = localParts(now, rules.timezone)
  if (here.hour < rules.digestHour) return false
  if (!lastDigestAt) return true
  return localParts(new Date(lastDigestAt), rules.timezone).day !== here.day
}

/** Send the held alerts (all, or only quiet-hour ones) as one digest message. Returns how many went out. */
export async function sendDigest(db: Db, settings: OpsSettingsRow, rules: OpsRules, token: string, deps: SweepDeps, now: Date, which: 'daily' | 'quiet'): Promise<number> {
  if (!settings.channel_alerts) return 0
  let q = db
    .from('ops_events')
    .select(OPS_EVENT_COLUMNS)
    .eq('organization_id', settings.organization_id)
    .is('parent_id', null)
    .is('digest_sent_at', null)
  q = which === 'quiet' ? q.eq('held_for', 'quiet') : q.in('held_for', ['digest', 'quiet'])
  const { data, error } = await q.order('occurred_at', { ascending: true }).limit(500)
  if (error) {
    log.warn('digest read failed', { org: settings.organization_id, err: errorForLog(error) })
    return 0
  }
  const held = (data as OpsEventRow[] | null) ?? []
  if (!held.length) return 0
  const names = new Map<string, string>()
  for (const id of new Set(held.map((r) => r.project_id).filter((v): v is string => !!v))) {
    const p = await projectLook(db, id)
    names.set(id, (p?.name ?? 'mushi mushi').toLowerCase())
  }
  const lines: DigestLine[] = held.map((r) => ({
    app: r.project_id ? (names.get(r.project_id) ?? 'mushi mushi') : 'mushi mushi',
    title: r.title,
    url: r.url,
    count: 1 + Math.max(0, r.repeat_count ?? 0),
    open: !r.resolved_at,
    severity: r.severity,
  }))
  const base = adminBase(deps)
  const heading = which === 'quiet' ? 'While it was quiet' : 'Daily digest'
  const msg = buildOpsDigest(lines, { heading, consoleUrl: base ? `${base}/ops` : null })
  const posted = await slackApi(token, 'chat.postMessage', { channel: settings.channel_alerts, text: msg.text, blocks: msg.blocks, unfurl_links: false, unfurl_media: false }, deps)
  if (!posted.ok) {
    log.warn('digest post failed', { org: settings.organization_id, err: errorForLog(posted.error) })
    return 0
  }
  const stamp = now.toISOString()
  const ids = held.map((r) => r.id)
  for (let i = 0; i < ids.length; i += 100) await db.from('ops_events').update({ digest_sent_at: stamp }).in('id', ids.slice(i, i + 100))
  return held.length
}

// ── weekly: findings from automated checks ─────────────────────────────────

/** Mondays at the digest hour (ADR 0120): the week's held automated findings, summed up per app. */
export function weeklyDue(rules: OpsRules, lastAt: string | null | undefined, now: Date): boolean {
  const here = localParts(now, rules.timezone)
  if (here.weekday !== 1 || here.hour < rules.digestHour) return false
  return !lastAt || now.getTime() - Date.parse(lastAt) > 6 * 24 * 60 * 60_000
}

/**
 * Findings from automated checks below the card floor (team-card-gate.ts)
 * post no card; this one message per week counts them per app, with the top
 * three titles, and links to the console. Nothing found, nothing sent.
 */
export async function sendWeeklyFindings(db: Db, settings: OpsSettingsRow, token: string, deps: SweepDeps, now: Date): Promise<number> {
  if (!settings.channel_alerts) return 0
  const { data: apps } = await db.from('projects').select('id, name').eq('organization_id', settings.organization_id).limit(200)
  const names = new Map(((apps as Array<{ id: string; name: string | null }> | null) ?? []).map((a) => [a.id, (a.name ?? 'app').toLowerCase()]))
  if (!names.size) return 0
  const { data, error } = await db
    .from('reports')
    .select('id, project_id, title, summary, severity, source, status, custom_metadata')
    .in('project_id', [...names.keys()])
    .in('source', [...AUTOMATED_REPORT_SOURCES])
    .in('severity', ['low', 'medium'])
    .gte('created_at', new Date(now.getTime() - 7 * 24 * 60 * 60_000).toISOString())
    .limit(1000)
  if (error) return 0
  // A finding on hold is not described in a channel (team-card-gate.ts).
  const rows = ((data as Array<{ id: string; project_id: string; title: string | null; summary: string | null; status: string | null; custom_metadata?: Record<string, unknown> | null }> | null) ?? [])
    .filter((r) => putOffUntil(r.custom_metadata, now) === null)
  if (!rows.length) return 0
  const base = adminBase(deps)
  const byApp = new Map<string, typeof rows>()
  for (const r of rows) byApp.set(r.project_id, [...(byApp.get(r.project_id) ?? []), r])
  const blocks: unknown[] = [
    { type: 'header', text: { type: 'plain_text', text: `🖼️ This week: ${rows.length} findings from automated checks`, emoji: true } },
    contextLine('Screen reviews, code and site audits, Sentry, below high severity. They wait in the console instead of one card each.'),
  ]
  for (const [pid, list] of [...byApp.entries()].sort((a, b) => b[1].length - a[1].length).slice(0, 10)) {
    const open = list.filter((r) => !['fixed', 'dismissed', 'resolved', 'verified'].includes(String(r.status))).length
    const top = list.slice(0, 3).map((r) => {
      const t = escapeMrkdwn((r.title ?? r.summary ?? 'Finding').trim()).slice(0, 110)
      return `• ${base ? `<${base}/reports/${r.id}?project=${pid}|${t}>` : t}`
    })
    blocks.push({ type: 'section', text: mrkdwn(`*${escapeMrkdwn(names.get(pid) ?? 'app')}*  ${list.length} found, ${open} still open\n${top.join('\n')}`.slice(0, 2900)) })
  }
  if (base) blocks.push({ type: 'actions', elements: [{ type: 'button', action_id: 'ops_open_console', style: 'primary', text: { type: 'plain_text', text: 'Review in Mushi Mushi', emoji: true }, url: `${base}/reports` }] })
  const posted = await slackApi(token, 'chat.postMessage', { channel: settings.channel_alerts, text: `🖼️ This week: ${rows.length} findings from automated checks`, blocks, unfurl_links: false }, deps)
  return posted.ok ? rows.length : 0
}

// ── missed alerts: stuck and failing crons, old drift, waiting reports ───────────────────────────────

/** A cron run still "running" after this long is stuck: no edge function call lives past 400 s. */
export const CRON_STUCK_MS = 60 * 60_000

/**
 * Mushi Mushi's own stuck crons (a run still "running" an hour later, such as
 * the fix verifier that sat "running" from 2026-12-01): one urgent alert per
 * stuck run, through the operator's Ops hub. Nothing posted this before.
 */
export async function alertStuckCrons(db: Db, now: Date, notify: (args: NotifyArgs) => Promise<number>): Promise<number> {
  const { data, error } = await db
    .from('cron_runs')
    .select('id, job_name, started_at, status')
    .eq('status', 'running')
    .lt('started_at', new Date(now.getTime() - CRON_STUCK_MS).toISOString())
    .gte('started_at', new Date(now.getTime() - 14 * 24 * 60 * 60_000).toISOString())
    .limit(20)
  if (error) return 0
  let n = 0
  for (const run of (data as Array<{ id: string | number; job_name: string; started_at: string }> | null) ?? []) {
    await notify({
      title: `Cron ${run.job_name} is stuck`,
      body: `It started ${humanSpan(now.getTime() - Date.parse(run.started_at))} ago and never finished, so its work is not happening.`,
      level: 'urgent',
      category: 'alerts',
      kind: 'cron.stuck',
      threadKey: `cron:${run.job_name}`,
      dedupeKey: `cron-stuck:${run.id}`,
      fields: [{ label: 'Job', value: run.job_name }, { label: 'Started', value: run.started_at.slice(0, 16).replace('T', ' ') + ' UTC' }],
    })
    n++
  }
  return n
}

/** Weekly jobs count too: two runs in a row fit in this window. */
const CRON_FAILED_WINDOW_MS = 15 * 24 * 60 * 60_000
const CRON_FAILED = ['error', 'timeout']

/**
 * A job whose last two runs or more failed: one warning per streak and week.
 * One failure alone is not raised, because the next run usually works. The
 * library modernizer failed every weekly run in December 2026 and nobody knew.
 */
export async function alertFailedCrons(db: Db, now: Date, notify: (args: NotifyArgs) => Promise<number>): Promise<number> {
  const since = new Date(now.getTime() - CRON_FAILED_WINDOW_MS).toISOString()
  const { data, error } = await db
    .from('cron_runs')
    .select('job_name, started_at')
    .in('status', CRON_FAILED)
    .gte('started_at', since)
    .order('started_at', { ascending: false })
    .limit(500)
  if (error) return 0
  const failures = new Map<string, string[]>()
  for (const r of (data as Array<{ job_name: string; started_at: string }> | null) ?? []) {
    failures.set(r.job_name, [...(failures.get(r.job_name) ?? []), r.started_at])
  }
  const week = Math.floor(now.getTime() / (7 * 24 * 60 * 60_000))
  let n = 0
  for (const [job, times] of [...failures.entries()].filter(([, t]) => t.length > 1).slice(0, 20)) {
    // `degraded` did part of its work, so it ends a streak.
    const { data: good, error: goodErr } = await db
      .from('cron_runs')
      .select('id, started_at')
      .eq('job_name', job)
      .in('status', ['success', 'degraded'])
      .order('started_at', { ascending: false })
      .limit(1)
    if (goodErr) continue
    const last = (good as Array<{ id: string | number; started_at: string }> | null)?.[0]
    const streak = times.filter((t) => !last || Date.parse(t) > Date.parse(last.started_at)).length
    if (streak < 2) continue
    const name = job.replace(/^http:/, '')
    await notify({
      title: `Cron ${name} failed ${streak} times in a row`,
      body: last ? `Its last good run was ${humanSpan(now.getTime() - Date.parse(last.started_at))} ago.` : 'It has no good run on record.',
      level: 'warn',
      category: 'alerts',
      kind: 'cron.failed',
      threadKey: `cron-failed:${job}`,
      dedupeKey: `cron-failed:${job}:${last?.id ?? 'never'}:w${week}`,
      fields: [{ label: 'Job', value: name }, { label: 'Last failure', value: times[0].slice(0, 16).replace('T', ' ') + ' UTC' }],
    })
    n++
  }
  return n
}

/** A person who waits this long for an answer is raised (low: it waits for the digest). */
export const REPORT_WAITING_MS = 24 * 60 * 60_000

interface WaitingRow {
  id: string
  project_id: string
  created_at: string
  reopened_at?: string | null
  reporter_kind?: string | null
  source?: string | null
  custom_metadata?: Record<string, unknown> | null
}
interface SaidRow {
  report_id: string
  author_kind: string | null
  created_at: string
}

/**
 * Since when the person behind a report waits: since their report, or since it came back, or since
 * the first thing they wrote after our last answer. Null when the last word is ours.
 */
function waitsSince(r: Pick<WaitingRow, 'created_at' | 'reopened_at'>, said: ReadonlyArray<Pick<SaidRow, 'author_kind' | 'created_at'>>): string | null {
  const answered = said.filter((c) => c.author_kind === 'admin').map((c) => c.created_at).sort().at(-1)
  const theirs = [r.reopened_at ?? r.created_at, ...said.filter((c) => c.author_kind === 'reporter').map((c) => c.created_at)]
  return theirs.filter((t) => !answered || t > answered).sort()[0] ?? null
}

/**
 * People who have waited over a day for an answer: one line for all the workspace's apps into the
 * digest, when somebody new waits, and again each week. Who counts as a person is close-notice.ts's
 * rule: these are the reports an expiry never closes, so they must show here. Left out: sample data,
 * a report put off on purpose, and one whose fix is written and waits to go live. A reopened report
 * counts again, because its fix did not hold.
 */
export async function alertWaitingReports(db: Db, organizationId: string, now: Date, deps: SweepDeps): Promise<number> {
  const { data: apps } = await db.from('projects').select('id, name').eq('organization_id', organizationId).limit(200)
  const names = new Map(((apps as Array<{ id: string; name: string | null }> | null) ?? []).map((a) => [a.id, (a.name ?? 'app').toLowerCase()]))
  if (!names.size) return 0
  const cutoff = new Date(now.getTime() - REPORT_WAITING_MS).toISOString()
  const { data, error } = await db
    .from('reports')
    .select('id, project_id, status, created_at, reopened_at, reporter_kind, source, custom_metadata')
    .in('project_id', [...names.keys()])
    .or('reporter_kind.eq.end_user,reporter_kind.is.null')
    .in('status', ['new', 'classified', 'triaged', 'grouped', 'reopened'])
    .lt('created_at', cutoff)
    .order('created_at', { ascending: true })
    .limit(500)
  if (error) return 0
  const open = ((data as Array<WaitingRow & { status: string }> | null) ?? [])
    .filter((r) => isEndUserReport(reporterInputOf(r)) && putOffUntil(r.custom_metadata, now) === null && !SAMPLE_REPORT_METADATA_SOURCES.has(String(r.custom_metadata?.source)))
  const fixed = new Set<string>()
  const said = new Map<string, SaidRow[]>()
  const byId = new Map(open.map((r) => [r.id, r]))
  const ids = [...byId.keys()]
  for (let i = 0; i < ids.length; i += 100) {
    const some = ids.slice(i, i + 100)
    const [fixes, comments] = await Promise.all([
      db.from('fix_attempts').select('report_id, pr_url, pr_state, merged_at, shipped_at, regressed_at, created_at, started_at').in('report_id', some).eq('status', 'completed'),
      db.from('report_comments').select('report_id, author_kind, created_at').in('report_id', some).eq('visible_to_reporter', true).order('created_at', { ascending: false }).limit(1000),
    ])
    // Without these the count would be wrong, so say nothing; tomorrow's check tries again.
    if (fixes.error || comments.error) return 0
    // A PR closed without a merge brings nobody a fix, and neither does one the report came back after.
    for (const f of (fixes.data as Array<TruthAttempt & { report_id: string }> | null) ?? []) {
      if (f.pr_url && (f.pr_state !== 'closed' || f.merged_at || f.shipped_at) && !isFixUndone(f, byId.get(f.report_id))) fixed.add(f.report_id)
    }
    for (const c of (comments.data as SaidRow[] | null) ?? []) said.set(c.report_id, [...(said.get(c.report_id) ?? []), c])
  }
  const waiting = open
    .filter((r) => !fixed.has(r.id))
    .map((r) => ({ id: r.id, project_id: r.project_id, since: waitsSince(r, said.get(r.id) ?? []) }))
    .filter((r): r is typeof r & { since: string } => r.since !== null && r.since < cutoff)
    .sort((x, y) => x.since.localeCompare(y.since))
  if (!waiting.length) return 0
  const perApp = new Map<string, number>()
  for (const r of waiting) perApp.set(r.project_id, (perApp.get(r.project_id) ?? 0) + 1)
  const ranked = [...perApp.entries()].sort((x, y) => y[1] - x[1])
  const where = ranked.slice(0, 3).map(([id, n]) => `${names.get(id)} ${n}`).join(', ') + (ranked.length > 3 ? `, ${ranked.length - 3} more apps` : '')
  const age = humanSpan(now.getTime() - Date.parse(waiting[0]!.since))
  const newest = waiting.at(-1)!.id
  const base = adminBase(deps)
  const week = Math.floor(now.getTime() / (7 * 24 * 60 * 60_000))
  const recorded = await recordOpsEvent(db, {
    organizationId,
    projectId: null,
    input: {
      category: 'alerts',
      severity: 'warn',
      kind: 'reports.waiting',
      title: waiting.length === 1 ? `1 person has waited ${age} for an answer: ${where}` : `${waiting.length} people have waited over a day for an answer, the longest ${age}: ${where}`,
      url: base ? `${base}/reports` : null,
      // By the newest one who waits: under yesterday's key this line would fold into a digest that is already out.
      threadKey: `reports-waiting:${newest}`,
      dedupeKey: `reports-waiting:w${week}:${newest}`,
      source: 'mushi',
    },
  }, deps)
  if (recorded.status === 'created') await deliverOpsEvent(db, recorded.event, deps)
  return waiting.length
}

/** Answers older than this and still unread count; answers older than two weeks are no longer news. */
const ANSWER_UNREAD_MS = 3 * 24 * 60 * 60_000
const ANSWER_WINDOW_MS = 14 * 24 * 60 * 60_000
const ANSWERS_UNREAD_MIN = 5
/** Notices that answer somebody's report. Points and "we are looking at it" say nothing about that. */
const ANSWER_TYPES = ['comment_reply', 'info_requested', 'merged', 'fixed', 'released', 'dismissed', 'closed']

/**
 * The answers that went to a person. Our own agents' reports get answers too, and an agent never opens
 * one, so counted in they make the number far too high. Null when the reports could not be read.
 */
async function answersToPeople(db: Db, reportIds: ReadonlyArray<string | null>): Promise<number | null> {
  const ids = [...new Set(reportIds.filter((id): id is string => !!id))]
  const people = new Set<string>()
  for (let i = 0; i < ids.length; i += 100) {
    const { data, error } = await db.from('reports').select('id, reporter_kind, source, custom_metadata').in('id', ids.slice(i, i + 100))
    if (error) return null
    for (const r of (data as WaitingRow[] | null) ?? []) {
      if (isEndUserReport(reporterInputOf(r)) && !SAMPLE_REPORT_METADATA_SOURCES.has(String(r.custom_metadata?.source))) people.add(r.id)
    }
  }
  return reportIds.filter((id) => id && people.has(id)).length
}

/**
 * Apps where no person opened any answer for two weeks. It says only that they are not read: why is not
 * known here. One line a week for all the workspace's apps, into the digest.
 */
export async function alertUnreadAnswers(db: Db, organizationId: string, now: Date, deps: SweepDeps): Promise<number> {
  const { data: apps } = await db.from('projects').select('id, name').eq('organization_id', organizationId).limit(200)
  const since = new Date(now.getTime() - ANSWER_WINDOW_MS).toISOString()
  const silent: Array<{ name: string; n: number }> = []
  for (const app of (apps as Array<{ id: string; name: string | null }> | null) ?? []) {
    const sent = () => db.from('reporter_notifications').select('id, report_id').eq('project_id', app.id).eq('status', 'sent').in('notification_type', ANSWER_TYPES)
    const { data: unread, error } = await sent().is('read_at', null).gte('created_at', since).lt('created_at', new Date(now.getTime() - ANSWER_UNREAD_MS).toISOString()).limit(500)
    if (error) continue
    const n = await answersToPeople(db, ((unread as Array<{ report_id: string | null }> | null) ?? []).map((a) => a.report_id))
    if (n === null || n < ANSWERS_UNREAD_MIN) continue
    // Any answer a person opened in that time, however old the answer, keeps the app out.
    const { data: read, error: readErr } = await sent().not('read_at', 'is', null).gte('read_at', since).limit(500)
    if (readErr) continue
    if ((await answersToPeople(db, ((read as Array<{ report_id: string | null }> | null) ?? []).map((a) => a.report_id))) === 0) silent.push({ name: (app.name ?? 'app').toLowerCase(), n })
  }
  if (!silent.length) return 0
  const where = silent.sort((x, y) => y.n - x.n).slice(0, 5).map((a) => `${a.name} ${a.n}`).join(', ') + (silent.length > 5 ? `, ${silent.length - 5} more apps` : '')
  const base = adminBase(deps)
  const week = Math.floor(now.getTime() / (7 * 24 * 60 * 60_000))
  const recorded = await recordOpsEvent(db, {
    organizationId,
    projectId: null,
    input: {
      category: 'alerts',
      severity: 'warn',
      kind: 'answers.unread',
      title: `Answers to users not read, none in two weeks: ${where}`,
      url: base ? `${base}/notifications` : null,
      threadKey: 'answers-unread',
      dedupeKey: `answers-unread:w${week}`,
      source: 'mushi',
    },
  }, deps)
  if (recorded.status === 'created') await deliverOpsEvent(db, recorded.event, deps)
  return silent.length
}

/** A drift finding open this long is raised (low: it waits for the digest). */
export const DRIFT_STALE_MS = 7 * 24 * 60 * 60_000

/** Open drift findings older than a week: one warning per finding per week, into the digest. */
export async function alertStaleDrift(db: Db, now: Date, emit: (projectId: string, input: OpsEventInput) => Promise<unknown>): Promise<number> {
  const { data, error } = await db
    .from('drift_findings')
    .select('id, project_id, finding_type, severity, message, created_at, status')
    .eq('status', 'open')
    .lt('created_at', new Date(now.getTime() - DRIFT_STALE_MS).toISOString())
    .limit(50)
  if (error) return 0
  const week = Math.floor(now.getTime() / (7 * 24 * 60 * 60_000))
  let n = 0
  for (const f of (data as Array<{ id: string; project_id: string; finding_type: string | null; message: string | null; created_at: string }> | null) ?? []) {
    await emit(f.project_id, {
      category: 'alerts',
      severity: 'warn',
      kind: 'drift.open',
      title: `Drift open for ${humanSpan(now.getTime() - Date.parse(f.created_at))}: ${(f.message ?? f.finding_type ?? 'a drift finding').slice(0, 90)}`,
      threadKey: `drift:${f.id}`,
      dedupeKey: `drift:${f.id}:w${week}`,
      source: 'mushi',
    })
    n++
  }
  return n
}

// ── the sweep ───────────────────────────────────────────────────────────────

export interface SweepResult {
  orgs: number
  escalated: number
  digested: number
  weekly: number
  stuckCrons: number
  failedCrons: number
  staleDrift: number
  waitingReports: number
  unreadAnswers: number
  refusedReports: number
  dbMemory: DbMemoryLevel | 'skipped'
}

export async function runOpsSweep(db: Db, deps: SweepDeps = {}): Promise<SweepResult> {
  const now = (deps.now ?? (() => new Date()))()
  const out: SweepResult = { orgs: 0, escalated: 0, digested: 0, weekly: 0, stuckCrons: 0, failedCrons: 0, staleDrift: 0, waitingReports: 0, unreadAnswers: 0, refusedReports: 0, dbMemory: 'skipped' }
  // Database host memory, every run (the 2026-12-05 outage gave ~13 minutes of warning).
  // Each reading is logged once, so memory can be followed over days; `level` in that line is the memory level.
  out.dbMemory = await checkDbMemory(now, deps.readMetrics ?? (() => readProjectMetrics()), deps.notify ?? notifyOperator, (s) =>
    log.info('db.memory.sample', s),
  ).catch(() => 'skipped' as const)
  // Lost reports, every run and for every app: also where no workspace chat is set.
  out.refusedReports = await alarmRefusedReports(db as never, now, deps).catch(() => 0)
  // Missed alerts (ADR 0120), once an hour: stuck and failing crons go to the operator, stale drift to the digest.
  if (now.getUTCMinutes() < 5 || deps.everyRun) {
    out.stuckCrons = await alertStuckCrons(db, now, deps.notify ?? notifyOperator).catch(() => 0)
    out.failedCrons = await alertFailedCrons(db, now, deps.notify ?? notifyOperator).catch(() => 0)
    out.staleDrift = await alertStaleDrift(db, now, (projectId, input) => emitOpsEvent(db, { projectId, input }, deps)).catch(() => 0)
  }
  const { data, error } = await db.from('ops_slack_settings').select('*').eq('enabled', true).limit(500)
  if (error) {
    log.warn('sweep settings read failed', { err: errorForLog(error) })
    return out
  }
  for (const row of (data as OpsSettingsRow[] | null) ?? []) {
    const rules = rulesFrom(row as unknown as Record<string, unknown>)
    if (!rules.active) continue
    const token = await readVaultSecret(db, row.bot_token_secret_id)
    if (!token) continue
    out.orgs++
    try {
      out.escalated += await escalateOpen(db, row, rules, token, deps, now)
      // Nothing low-priority goes out during quiet hours, the digest included.
      if (inQuietHours(rules, now)) continue
      if (weeklyDue(rules, row.last_weekly_digest_at, now)) {
        out.weekly += await sendWeeklyFindings(db, row, token, deps, now)
        await db.from('ops_slack_settings').update({ last_weekly_digest_at: now.toISOString() }).eq('organization_id', row.organization_id)
      }
      if (digestDue(rules, row.last_digest_at, now)) {
        // First, so the lines are in the digest that goes out now.
        out.waitingReports += await alertWaitingReports(db, row.organization_id, now, deps).catch(() => 0)
        out.unreadAnswers += await alertUnreadAnswers(db, row.organization_id, now, deps).catch(() => 0)
        out.digested += await sendDigest(db, row, rules, token, deps, now, 'daily')
        await db.from('ops_slack_settings').update({ last_digest_at: now.toISOString() }).eq('organization_id', row.organization_id)
      } else {
        out.digested += await sendDigest(db, row, rules, token, deps, now, 'quiet')
      }
    } catch (err) {
      log.warn('sweep failed for an org', { org: row.organization_id, err: errorForLog(err) })
    }
  }
  return out
}

export function registerOpsSweepRoutes(app: Hono<{ Variables: Variables }>): void {
  app.post('/v1/internal/ops/sweep', (c) => {
    const denied = requireServiceRoleAuth(c.req.raw)
    if (denied) return denied
    const job = runOpsSweep(getServiceClient() as never).then((r) => log.info('ops sweep done', { ...r }))
    runInBackground(job)
    return c.json({ ok: true, data: { started: true } }, 202)
  })
}
