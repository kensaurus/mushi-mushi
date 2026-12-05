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
 * Served by api-loop (api is at its upload budget); api forwards the path.
 */

import type { Hono } from 'npm:hono@4'
import type { Variables } from '../types.ts'
import { getServiceClient } from '../../_shared/db.ts'
import { requireServiceRoleAuth } from '../../_shared/auth.ts'
import { log as rootLog } from '../../_shared/logger.ts'
import {
  messageContext,
  OPS_EVENT_COLUMNS,
  opsConsoleUrl,
  projectLook,
  readVaultSecret,
  runInBackground,
  threadIsOpen,
  type OpsSettingsRow,
} from '../../_shared/ops-events.ts'
import { buildOpsMessage, escapeMrkdwn, stripLeadingMark, type OpsEventRow } from '../../_shared/ops-format.ts'
import { humanSpan, inQuietHours, localParts, rulesFrom, type OpsRules } from '../../_shared/ops-rules.ts'
import { slackApi, type SlackCallDeps } from '../../_shared/ops-slack.ts'

const log = rootLog.child('ops-sweep')

// deno-lint-ignore no-explicit-any
type Db = { from: (table: string) => any; rpc: (fn: string, args: Record<string, unknown>) => any }

export interface SweepDeps extends SlackCallDeps {
  now?: () => Date
  adminBaseUrl?: string | null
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

/** Urgent, unacknowledged, still-open incidents past the threshold: one escalation reply each. */
export async function escalateOpen(db: Db, settings: OpsSettingsRow, rules: OpsRules, token: string, deps: SweepDeps, now: Date): Promise<number> {
  if (rules.escalateAfterMin == null || !settings.channel_alerts) return 0
  const dueBefore = now.getTime() - rules.escalateAfterMin * 60_000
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
    log.warn('escalation read failed', { org: settings.organization_id, err: String(error.message ?? '') })
    return 0
  }
  let sent = 0
  for (const root of (data as OpsEventRow[] | null) ?? []) {
    if (!root.slack_ts || !root.slack_channel || root.slack_channel === 'webhook') continue
    if (Date.parse(root.occurred_at) > dueBefore) continue
    // A long-quiet incident is not escalated: only one that happened in the last day.
    if (Date.parse(root.last_seen_at ?? root.occurred_at) < activeSince) continue
    if (root.thread_key && !(await threadIsOpen(db, root.organization_id, root.project_id, root.thread_key, 'alerts'))) continue
    // Claim it first, so two overlapping sweeps never both reply.
    const stamp = now.toISOString()
    const { data: claimed, error: claimErr } = await db.from('ops_events').update({ escalated_at: stamp }).eq('id', root.id).is('escalated_at', null).select('id')
    if (claimErr || !claimed || (claimed as unknown[]).length === 0) continue
    const ctx = messageContext(await projectLook(db, root.project_id), settings, opsConsoleUrl(adminBase(deps), root))
    const link = ctx.consoleUrl ? `  <${ctx.consoleUrl}|Open in Mushi Mushi>` : ''
    const text = `${escalationMention(rules.escalateTo)} 🔺 Still open after ${humanSpan(now.getTime() - Date.parse(root.occurred_at))} and nobody has acknowledged it: ${escapeMrkdwn(stripLeadingMark(root.title))}.${link}`
    const reply = await slackApi(token, 'chat.postMessage', { channel: root.slack_channel, thread_ts: root.slack_ts, reply_broadcast: true, text, unfurl_links: false }, deps)
    if (!reply.ok) {
      log.warn('escalation reply failed', { id: root.id, err: reply.error })
      await db.from('ops_events').update({ escalated_at: null }).eq('id', root.id)
      continue
    }
    const edit = buildOpsMessage({ ...root, escalated_at: stamp }, ctx)
    const updated = await slackApi(token, 'chat.update', { channel: root.slack_channel, ts: root.slack_ts, text: edit.text, blocks: edit.blocks }, deps)
    if (!updated.ok) log.warn('escalation status edit failed', { id: root.id, err: updated.error })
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

const DIGEST_APPS_MAX = 10
const DIGEST_LINES_PER_APP = 8

/**
 * ONE message for the held alerts, grouped by app: a header with the totals,
 * one section per app (each line its mark, title, count and state), and ONE
 * primary button to the console's Ops feed.
 */
export function buildOpsDigest(lines: DigestLine[], opts: { heading: string; consoleUrl: string | null }): { text: string; blocks: unknown[] } {
  const open = lines.filter((l) => l.open).length
  const apps = new Map<string, DigestLine[]>()
  for (const l of lines) apps.set(l.app, [...(apps.get(l.app) ?? []), l])
  const summary = `${lines.length} ${lines.length === 1 ? 'alert' : 'alerts'} across ${apps.size} ${apps.size === 1 ? 'app' : 'apps'}, ${open} still open`
  const blocks: unknown[] = [
    { type: 'header', text: { type: 'plain_text', text: `🗞️ ${opts.heading}`.slice(0, 150), emoji: true } },
    { type: 'context', elements: [{ type: 'mrkdwn', text: `${summary}. Low-priority alerts wait here instead of posting one by one.` }] },
  ]
  const sorted = [...apps.entries()].sort((a, b) => b[1].filter((l) => l.open).length - a[1].filter((l) => l.open).length || b[1].length - a[1].length)
  for (const [app, list] of sorted.slice(0, DIGEST_APPS_MAX)) {
    const rows = [...list].sort((a, b) => Number(b.open) - Number(a.open) || b.count - a.count)
    const text = rows.slice(0, DIGEST_LINES_PER_APP).map((l) => {
      const mark = l.open ? (l.severity === 'warn' ? '⚠️' : '🔔') : '✅'
      const t = escapeMrkdwn(stripLeadingMark(l.title)).slice(0, 120)
      const name = l.url ? `<${l.url}|${t}>` : t
      return `${mark} ${name}${l.count > 1 ? `  ×${l.count}` : ''}  ·  ${l.open ? 'still open' : 'resolved'}`
    })
    if (rows.length > DIGEST_LINES_PER_APP) text.push(`…and ${rows.length - DIGEST_LINES_PER_APP} more`)
    blocks.push({ type: 'section', text: { type: 'mrkdwn', text: `*${escapeMrkdwn(app)}*  (${list.length})\n${text.join('\n')}`.slice(0, 2900) } })
  }
  if (sorted.length > DIGEST_APPS_MAX) blocks.push({ type: 'context', elements: [{ type: 'mrkdwn', text: `…and ${sorted.length - DIGEST_APPS_MAX} more apps` }] })
  if (opts.consoleUrl) {
    blocks.push({ type: 'actions', elements: [{ type: 'button', action_id: 'ops_open_console', style: 'primary', text: { type: 'plain_text', text: 'Review in Mushi Mushi', emoji: true }, url: opts.consoleUrl }] })
  }
  return { text: `🗞️ ${escapeMrkdwn(opts.heading)}: ${summary}`, blocks }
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
    log.warn('digest read failed', { org: settings.organization_id, err: String(error.message ?? '') })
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
    log.warn('digest post failed', { org: settings.organization_id, err: posted.error })
    return 0
  }
  const stamp = now.toISOString()
  const ids = held.map((r) => r.id)
  for (let i = 0; i < ids.length; i += 100) await db.from('ops_events').update({ digest_sent_at: stamp }).in('id', ids.slice(i, i + 100))
  return held.length
}

// ── the sweep ───────────────────────────────────────────────────────────────

export interface SweepResult {
  orgs: number
  escalated: number
  digested: number
}

export async function runOpsSweep(db: Db, deps: SweepDeps = {}): Promise<SweepResult> {
  const now = (deps.now ?? (() => new Date()))()
  const out: SweepResult = { orgs: 0, escalated: 0, digested: 0 }
  const { data, error } = await db.from('ops_slack_settings').select('*').eq('enabled', true).limit(500)
  if (error) {
    log.warn('sweep settings read failed', { err: String(error.message ?? '') })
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
      if (digestDue(rules, row.last_digest_at, now)) {
        out.digested += await sendDigest(db, row, rules, token, deps, now, 'daily')
        await db.from('ops_slack_settings').update({ last_digest_at: now.toISOString() }).eq('organization_id', row.organization_id)
      } else {
        out.digested += await sendDigest(db, row, rules, token, deps, now, 'quiet')
      }
    } catch (err) {
      log.warn('sweep failed for an org', { org: row.organization_id, err: String(err).slice(0, 200) })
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
