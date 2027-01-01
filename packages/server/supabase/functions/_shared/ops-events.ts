/**
 * FILE: packages/server/supabase/functions/_shared/ops-events.ts
 * PURPOSE: Record an Ops event and deliver it to the organization's Slack
 *          (docs/execplans/ops-hub-slack.md §1-§4).
 *
 *   recordOpsEvent   insert one event; a repeated dedupe_key returns the
 *                    stored one (a retried webhook posts once). An alert
 *                    with no thread key gets its fingerprint (opsThreadKey).
 *                    A repeat within 24 h threads under the first post of
 *                    its thread in the same category; a resolve finds the
 *                    open incident however old it is. A release is always
 *                    its own message.
 *   deliverOpsEvent  post it with the org's bot (chat.postMessage, ts kept),
 *                    as a reply under its parent; a resolve replies in the
 *                    thread and edits the parent's mark to a check. No bot
 *                    token: the category's incoming webhook, else store
 *                    only. A muted alert (its kind and fingerprint) or a
 *                    muted app is stored, not posted. An app's own release
 *                    post deletes a GitHub "is live" post for the same
 *                    commit from the last 30 minutes (one post per release).
 *                    Never throws: a Slack failure is written to
 *                    slack_error and never fails the ingest.
 *   emitOpsEvent     what Mushi Mushi's own sources call (GitHub deploys,
 *                    Sentry, edge canaries): only for organizations with the
 *                    Slack bot switched on, PII redacted rather than refused,
 *                    run under waitUntil so the caller's webhook answers first.
 *   ackOpsEvent      Acknowledge (console or Slack button): set acked_*,
 *                    then ✅ on the message and "Seen by …" in its thread.
 *
 * Alert rules (ADR 0120, 2026-12-05; ops-rules.ts): with the workspace's rules
 * on, one incident is one message. A repeat or a reopen inside the window
 * edits the incident's message (its status line counts it) instead of posting;
 * a release on a day its app already posted edits that day's message; a
 * successful deploy resolves the app's open "deploy failed" incidents; a new
 * warning waits for the digest. The sweep (api/routes/ops-sweep.ts) escalates
 * and sends the digest.
 *
 * Small and dependency-free apart from the logger, because `api` (Sentry
 * webhook) and webhooks-github-indexer import it.
 */

import { escapeMrkdwn } from './chat-text.ts'
import { log as rootLog } from './logger.ts'
import { errorForLog } from './log-error.ts'
import {
  buildOpsMessage,
  buildReleaseRollup,
  buildResolvedParent,
  clampEvent,
  eventCommit,
  muteCovers,
  OPS_SUPERSEDED_PREFIX,
  OPS_REPEAT_WINDOW_MS,
  opsThreadKey,
  planThread,
  redactEventPii,
  stripLeadingMark,
  type OpsCategory,
  type OpsEventInput,
  type OpsEventRow,
  type OpsMessageContext,
} from './ops-format.ts'
import { postSlackWebhook, slackApi, type SlackCallDeps } from './ops-slack.ts'
import { isOneSitesDeployThread } from './production-deploy.ts'
import { ackedByLabel, holdFor, rulesFrom, startOfLocalDay, type OpsRules } from './ops-rules.ts'
import { projectOrgRow } from './project-org.ts'

const log = rootLog.child('ops-hub')

// deno-lint-ignore no-explicit-any
type Db = { from: (table: string) => any; rpc: (fn: string, args: Record<string, unknown>) => any }

/**
 * Dedupe keys and threads belong to one app (2026-11-18): all of an owner's
 * apps share an organization, and two apps sending `sales.daily:<date>` must
 * not dedupe or thread into each other. No project = organization-level.
 */
function sameApp<Q extends { eq: (c: string, v: unknown) => Q; is: (c: string, v: null) => Q }>(q: Q, projectId: string | null): Q {
  return projectId ? q.eq('project_id', projectId) : q.is('project_id', null)
}

/**
 * Every column: the incident-state columns of 20261205600000 (ADR 0120) come
 * back when they exist, and the code reads them as optional, so it runs before
 * and after that migration.
 */
export const OPS_EVENT_COLUMNS = '*'

export interface OpsSettingsRow {
  organization_id: string
  enabled: boolean
  team_id: string | null
  bot_user_id: string | null
  bot_token_secret_id: string | null
  signing_secret_id: string | null
  payments_webhook_secret_id: string | null
  releases_webhook_secret_id: string | null
  alerts_webhook_secret_id: string | null
  channel_payments: string | null
  channel_releases: string | null
  channel_alerts: string | null
  command: string
  icon_base_url: string | null
  updated_at?: string
  /** Alert rules (20261205600000, ADR 0120); absent before that migration. Read with rulesFrom. */
  release_mode?: 'daily' | 'each'
  warn_delivery?: 'digest' | 'post'
  digest_hour?: number
  timezone?: string
  quiet_start_hour?: number | null
  quiet_end_hour?: number | null
  escalate_after_min?: number | null
  escalate_to?: string | null
  reopen_window_min?: number
  last_digest_at?: string | null
  last_weekly_digest_at?: string | null
}

export const OPS_SETTINGS_COLUMNS =
  'organization_id, enabled, team_id, bot_user_id, bot_token_secret_id, signing_secret_id, payments_webhook_secret_id, releases_webhook_secret_id, alerts_webhook_secret_id, channel_payments, channel_releases, channel_alerts, command, icon_base_url, updated_at'

/** PostgREST / Postgres "relation does not exist": the migration is not applied yet. */
export function isMissingRelation(err: { code?: string; message?: string } | null | undefined): boolean {
  if (!err) return false
  return err.code === '42P01' || err.code === 'PGRST205' || /does not exist|schema cache/i.test(err.message ?? '')
}

export type SettingsRead = { ok: true; row: OpsSettingsRow | null } | { ok: false; missing: boolean; error: string }

export async function readOpsSettings(db: Db, organizationId: string): Promise<SettingsRead> {
  // `*`: the alert-rule columns (20261205600000) come back when they exist; rulesFrom reads them.
  const { data, error } = await db.from('ops_slack_settings').select('*').eq('organization_id', organizationId).maybeSingle()
  if (error) return { ok: false, missing: isMissingRelation(error), error: String(error.message ?? 'read failed') }
  return { ok: true, row: (data as OpsSettingsRow | null) ?? null }
}

/** A Vault secret by id; null when unset or unreadable (callers fail closed). */
export async function readVaultSecret(db: Db, id: string | null | undefined): Promise<string | null> {
  if (!id) return null
  const { data, error } = await db.rpc('vault_get_secret', { secret_id: id })
  if (error) return null
  return typeof data === 'string' && data.length > 0 ? data : null
}

export function channelFor(row: OpsSettingsRow, category: OpsCategory): string | null {
  return category === 'payments' ? row.channel_payments : category === 'releases' ? row.channel_releases : row.channel_alerts
}

function webhookSecretFor(row: OpsSettingsRow, category: OpsCategory): string | null {
  return category === 'payments' ? row.payments_webhook_secret_id : category === 'releases' ? row.releases_webhook_secret_id : row.alerts_webhook_secret_id
}

export interface OpsDeps extends SlackCallDeps {
  now?: () => Date
  /** The console's base URL (ADMIN_BASE_URL); read lazily from the env when omitted. */
  adminBaseUrl?: string | null
}

function adminBase(deps: OpsDeps): string | null {
  if (deps.adminBaseUrl !== undefined) return deps.adminBaseUrl
  try {
    const raw = (globalThis as { Deno?: { env: { get(n: string): string | undefined } } }).Deno?.env.get('ADMIN_BASE_URL')
    return raw ? raw.replace(/\/+$/, '') : null
  } catch {
    return null
  }
}

/** The console feed, opened on this app. */
export function opsConsoleUrl(base: string | null, e: Pick<OpsEventRow, 'id' | 'project_id'>): string | null {
  if (!base) return null
  const q = new URLSearchParams({ event: e.id })
  if (e.project_id) q.set('project', e.project_id)
  return `${base}/ops?${q.toString()}`
}

// ── record ──────────────────────────────────────────────────────────────────

export type RecordResult =
  | { status: 'created'; event: OpsEventRow }
  | { status: 'duplicate'; event: OpsEventRow }
  | { status: 'error'; missing: boolean; error: string }

/**
 * The root of this thread's OPEN incident in this org and category, if any:
 * the latest event of the thread, unless it is a resolve (then the incident
 * is over and the next event starts a new root). So a second outage on the
 * same URL, weeks after the first was fixed, gets its own message and its own
 * resolve edits that message, not the first one.
 */
async function findThreadParent(
  db: Db,
  organizationId: string,
  projectId: string | null,
  threadKey: string,
  category: OpsCategory,
  repeat: { at: Date } | null,
  reopenWindowMs = 0,
): Promise<{ root: OpsEventRow; reopen: boolean } | null> {
  const { data, error } = await sameApp(db.from('ops_events').select(OPS_EVENT_COLUMNS).eq('organization_id', organizationId), projectId)
    .eq('thread_key', threadKey)
    .eq('category', category)
    .order('occurred_at', { ascending: false })
    .order('created_at', { ascending: false })
    .limit(1)
  if (error) return null
  const latest = ((data as OpsEventRow[] | null) ?? [])[0]
  if (!latest) return null
  if (latest.severity === 'resolved') {
    // ADR 0120: a failure soon after its resolve is the same incident coming
    // back (flapping), not news. It reopens the same message instead of
    // posting a new one. Outside the window it starts a new incident.
    if (!repeat || reopenWindowMs <= 0 || !latest.parent_id) return null
    if (Date.parse(latest.occurred_at) < repeat.at.getTime() - reopenWindowMs) return null
    const { data: found } = await db.from('ops_events').select(OPS_EVENT_COLUMNS).eq('id', latest.parent_id).maybeSingle()
    const root = found as OpsEventRow | null
    return root ? { root, reopen: true } : null
  }
  let root = latest
  if (latest.parent_id) {
    const { data: found } = await db.from('ops_events').select(OPS_EVENT_COLUMNS).eq('id', latest.parent_id).maybeSingle()
    root = (found as OpsEventRow | null) ?? latest
  }
  // A repeat (anything but a resolve) threads under a root from the last 24 h
  // only: an older root is buried, so the repeat starts a new message. With the
  // alert rules on (ADR 0120) the 24 h count from the incident's LAST event:
  // an incident that keeps happening stays one message ("Still open ×N").
  const since = reopenWindowMs > 0 ? (root.last_seen_at ?? root.occurred_at) : root.occurred_at
  if (repeat && Date.parse(since) < repeat.at.getTime() - OPS_REPEAT_WINDOW_MS) return null
  return { root, reopen: false }
}

/** PostgREST / Postgres "column does not exist" (a migration not applied yet). */
function isMissingColumnError(err: { code?: string; message?: string } | null | undefined): boolean {
  if (!err) return false
  return err.code === '42703' || err.code === 'PGRST204' || /column .*(does not exist|not find)/i.test(err.message ?? '')
}

/**
 * Update the incident-state columns of 20261205600000. Before that migration
 * they do not exist: the update is skipped, never thrown (rules are off then).
 */
async function patchIncident(db: Db, id: string, patch: Record<string, unknown>): Promise<void> {
  const { error } = await db.from('ops_events').update(patch).eq('id', id)
  if (error && !isMissingColumnError(error)) log.warn('ops incident state not saved', { id, err: errorForLog(error) })
}

/** Fold an event into its incident's root: count it, and move resolved_at with it. */
async function foldIntoRoot(db: Db, root: OpsEventRow, e: { severity: string; occurred_at: string }, reopen: boolean): Promise<void> {
  if (e.severity === 'resolved') {
    await patchIncident(db, root.id, { resolved_at: e.occurred_at, last_seen_at: e.occurred_at })
    return
  }
  await patchIncident(db, root.id, {
    repeat_count: (root.repeat_count ?? 0) + 1,
    last_seen_at: e.occurred_at,
    ...(reopen ? { reopen_count: (root.reopen_count ?? 0) + 1, resolved_at: null } : {}),
  })
}

/** The rules of the org's workspace (LEGACY_RULES when unset or before the migration). */
async function orgRules(db: Db, organizationId: string): Promise<{ rules: OpsRules; settings: OpsSettingsRow | null }> {
  const read = await readOpsSettings(db, organizationId)
  const settings = read.ok ? read.row : null
  return { rules: rulesFrom(settings as unknown as Record<string, unknown> | null), settings }
}

/** Today's first posted release of this app (the day's one message), in the workspace's time zone. */
async function releaseDayRoot(db: Db, organizationId: string, projectId: string, at: Date, tz: string): Promise<OpsEventRow | null> {
  const { data, error } = await db
    .from('ops_events')
    .select(OPS_EVENT_COLUMNS)
    .eq('organization_id', organizationId)
    .eq('project_id', projectId)
    .eq('category', 'releases')
    .is('parent_id', null)
    .gte('occurred_at', startOfLocalDay(at, tz).toISOString())
    .order('occurred_at', { ascending: true })
    .limit(20)
  if (error) return null
  return ((data as OpsEventRow[] | null) ?? []).find((r) => r.slack_ts && r.slack_channel && r.slack_channel !== 'webhook') ?? null
}

export async function recordOpsEvent(
  db: Db,
  args: { organizationId: string; projectId: string | null; input: OpsEventInput },
  deps: OpsDeps = {},
): Promise<RecordResult> {
  const clamped = clampEvent(args.input)
  const e = { ...clamped, threadKey: opsThreadKey(clamped) }
  const now = (deps.now ?? (() => new Date()))()
  const at = e.occurredAt && Number.isFinite(Date.parse(e.occurredAt)) ? new Date(e.occurredAt) : now
  const { rules } = await orgRules(db, args.organizationId)
  // A release threads only into its app's message of the day (release_mode
  // 'daily', ADR 0120); otherwise every release is its own message.
  let found: { root: OpsEventRow; reopen: boolean } | null = null
  if (e.category === 'releases') {
    if (rules.active && rules.releaseMode === 'daily' && args.projectId) {
      const root = await releaseDayRoot(db, args.organizationId, args.projectId, at, rules.timezone)
      found = root ? { root, reopen: false } : null
    }
  } else if (e.threadKey) {
    found = await findThreadParent(db, args.organizationId, args.projectId, e.threadKey, e.category, e.severity === 'resolved' ? null : { at }, rules.active ? rules.reopenWindowMin * 60_000 : 0)
  }
  // An urgent event never hides inside an incident that is waiting for the
  // digest: it starts its own message (a held warning that turns into a
  // regression must page).
  if (found && e.severity === 'urgent' && (found.root.held_for === 'digest' || found.root.held_for === 'quiet')) found = null
  const parent = found?.root ?? null
  const row = {
    organization_id: args.organizationId,
    project_id: args.projectId,
    category: e.category,
    severity: e.severity,
    kind: e.kind,
    title: e.title,
    body: e.body ?? null,
    facts: e.facts ?? [],
    // Only when there is one, so an event without them needs no migration.
    ...(e.chart ? { chart: e.chart } : {}),
    ...(e.table ? { fact_table: e.table } : {}),
    url: e.url ?? null,
    amount_minor: e.amountMinor ?? null,
    currency: e.amountMinor != null ? (e.currency ?? null) : null,
    thread_key: e.threadKey ?? null,
    dedupe_key: e.dedupeKey ?? null,
    parent_id: parent?.id ?? null,
    occurred_at: e.occurredAt ?? now.toISOString(),
    source: e.source ?? 'app',
  }
  let { data, error } = await db.from('ops_events').insert(row).select(OPS_EVENT_COLUMNS).single()
  if (error && (row.chart || row.fact_table) && isMissingColumnError(error)) {
    // Before 20261225090000: keep the event, without its chart and table.
    const { chart: _chart, fact_table: _table, ...plain } = row
    ;({ data, error } = await db.from('ops_events').insert(plain).select(OPS_EVENT_COLUMNS).single())
  }
  if (!error && data) {
    if (found && rules.active && e.category === 'alerts') await foldIntoRoot(db, found.root, data as OpsEventRow, found.reopen)
    return { status: 'created', event: data as OpsEventRow }
  }
  if (error?.code === '23505' && row.dedupe_key) {
    const { data: existing } = await sameApp(db.from('ops_events').select(OPS_EVENT_COLUMNS).eq('organization_id', args.organizationId), args.projectId)
      .eq('dedupe_key', row.dedupe_key)
      .maybeSingle()
    if (existing) return { status: 'duplicate', event: existing as OpsEventRow }
  }
  return { status: 'error', missing: isMissingRelation(error), error: String(error?.message ?? 'insert failed').slice(0, 200) }
}

// ── deliver ─────────────────────────────────────────────────────────────────

export type DeliverResult =
  | { delivered: true; via: 'bot' | 'webhook'; ts?: string; edited?: boolean }
  | { delivered: false; reason: 'slack_off' | 'muted' | 'no_channel' | 'failed' | 'held'; error?: string }

interface ProjectLook {
  name: string | null
  slug: string | null
  icon_url: string | null
}

export async function projectLook(db: Db, projectId: string | null): Promise<ProjectLook | null> {
  if (!projectId) return null
  const { data } = await db.from('projects').select('name, slug, icon_url').eq('id', projectId).maybeSingle()
  return (data as ProjectLook | null) ?? null
}

/** Name in lowercase, as the team writes it, and the app's icon. */
export function messageContext(project: ProjectLook | null, settings: Pick<OpsSettingsRow, 'icon_base_url'> | null, consoleUrl: string | null): OpsMessageContext {
  const iconFromBase = settings?.icon_base_url && project?.slug ? `${settings.icon_base_url.replace(/\/+$/, '')}/${encodeURIComponent(project.slug)}.png` : null
  const icon = project?.icon_url && /^https:\/\//.test(project.icon_url) ? project.icon_url : iconFromBase
  return { appName: project?.name ? project.name.toLowerCase() : null, iconUrl: icon, consoleUrl }
}

async function setSlackState(db: Db, id: string, patch: Partial<Pick<OpsEventRow, 'slack_channel' | 'slack_ts' | 'slack_thread_ts' | 'slack_error'>>): Promise<void> {
  const { error } = await db.from('ops_events').update(patch).eq('id', id)
  if (error) log.warn('ops event slack state not saved', { id, err: errorForLog(error) })
}

/**
 * When the event is muted, the latest `until` that covers it, else null. A row
 * with the empty scope (or from before the scope column) mutes the whole app;
 * a scoped row mutes one alert's kind and fingerprint (opsMuteScope).
 */
async function isEventMuted(db: Db, event: Pick<OpsEventRow, 'organization_id' | 'project_id' | 'category' | 'kind' | 'thread_key'>, now: Date): Promise<string | null> {
  if (!event.project_id) return null
  // `*`: the scope column arrives with 20261120090000_ops_mutes_scope; before it, every row is app-wide.
  const { data, error } = await db.from('ops_mutes').select('*').eq('organization_id', event.organization_id).eq('project_id', event.project_id)
  if (error) return null
  let latest: string | null = null
  for (const r of (data as Array<{ until?: string; scope?: string | null }> | null) ?? []) {
    if (!r.until || Date.parse(r.until) <= now.getTime() || !muteCovers(r.scope, event)) continue
    if (!latest || Date.parse(r.until) > Date.parse(latest)) latest = r.until
  }
  return latest
}

/**
 * The project's releases for this commit from the last `windowMs`, any
 * source: what a GitHub deployment checks before it posts "... is live".
 */
export async function releasesForCommit(db: Db, projectId: string, commit: string, now: Date, windowMs = 30 * 60_000): Promise<OpsEventRow[]> {
  const sha = commit.slice(0, 7).toLowerCase()
  const { data, error } = await db
    .from('ops_events')
    .select(OPS_EVENT_COLUMNS)
    .eq('project_id', projectId)
    .eq('category', 'releases')
    .gte('occurred_at', new Date(now.getTime() - windowMs).toISOString())
    .order('occurred_at', { ascending: false })
    .limit(50)
  if (error) return []
  return ((data as OpsEventRow[] | null) ?? []).filter((r) => eventCommit(r) === sha)
}

/**
 * An app's own release post for a commit replaces Mushi Mushi's GitHub
 * "... is live" post for the same commit (posted first, seconds earlier): the
 * GitHub one is deleted from Slack and marked superseded. Never throws.
 */
async function supersedeGithubRelease(db: Db, event: OpsEventRow, token: string, deps: OpsDeps, now: Date): Promise<void> {
  const commit = eventCommit(event)
  if (!commit || !event.project_id || event.source === 'github') return
  const rows = await releasesForCommit(db, event.project_id, commit, now)
  for (const r of rows) {
    if (r.id === event.id || r.source !== 'github' || !r.slack_ts || !r.slack_channel || r.slack_channel === 'webhook') continue
    const del = await slackApi(token, 'chat.delete', { channel: r.slack_channel, ts: r.slack_ts }, deps)
    if (!del.ok && del.error !== 'message_not_found') {
      log.warn('ops github release not removed', { id: r.id, err: del.error })
      continue
    }
    await setSlackState(db, r.id, { slack_ts: null, slack_error: `${OPS_SUPERSEDED_PREFIX} the app's own release post ${event.id}` })
  }
}

/**
 * Bring an incident's escalation reply up to date. The reply also shows in the
 * channel, where "Still open … nobody has acknowledged it" stayed up after the
 * fix. Slack may refuse to edit a reply shown in the channel; then it is
 * removed, since the incident's own message says the same. Never throws.
 */
async function settleEscalation(token: string, root: Pick<OpsEventRow, 'id' | 'title' | 'slack_channel' | 'escalation_ts'>, state: string, deps: OpsDeps): Promise<void> {
  if (!root.escalation_ts || !root.slack_channel) return
  const at = { channel: root.slack_channel, ts: root.escalation_ts }
  const edit = await slackApi(token, 'chat.update', { ...at, text: `${state}: ${escapeMrkdwn(stripLeadingMark(root.title))}` }, deps)
  if (edit.ok || edit.error === 'message_not_found') return
  const del = edit.error === 'cant_update_message' || edit.error === 'edit_window_closed' ? await slackApi(token, 'chat.delete', at, deps) : edit
  if (!del.ok) log.warn('ops escalation reply not updated', { id: root.id, err: errorForLog(del.error) })
}

/** Mark an event as not posted on its own (held for the digest, or folded into its incident's message). */
async function markHeld(db: Db, id: string, heldFor: 'digest' | 'quiet' | 'folded', channel: string | null): Promise<void> {
  await patchIncident(db, id, { held_for: heldFor, ...(channel ? { slack_channel: channel } : {}) })
}

/**
 * Delivery with the alert rules on (ADR 0120). One incident is one message:
 *   - a release on a day its app already posted edits that day's message;
 *   - a repeat or a reopen of an open alert edits its incident's message (the
 *     status line counts it), and posts nothing new;
 *   - a resolve of a flapping incident only edits it (a normal incident's
 *     first resolve still replies in the thread, so the thread tells the story);
 *   - a new warning or info alert waits for the digest; a non-urgent one waits
 *     out quiet hours.
 * Null: deliver the classic way (post, or reply in the thread).
 */
async function deliverWithRules(
  db: Db,
  event: OpsEventRow,
  rules: OpsRules,
  settings: OpsSettingsRow,
  token: string,
  channel: string,
  deps: OpsDeps,
  now: Date,
): Promise<DeliverResult | null> {
  if (!event.parent_id) {
    const hold = holdFor(event, rules, now)
    if (!hold) return null
    await markHeld(db, event.id, hold, null)
    return { delivered: false, reason: 'held' }
  }
  const { data } = await db.from('ops_events').select(OPS_EVENT_COLUMNS).eq('id', event.parent_id).maybeSingle()
  const root = (data as OpsEventRow | null) ?? null
  if (!root) return null
  if (root.held_for === 'digest' || root.held_for === 'quiet') {
    // Its incident waits for the digest: this event is counted there, not posted.
    await markHeld(db, event.id, 'folded', null)
    return { delivered: false, reason: 'held' }
  }
  if (!root.slack_ts || root.slack_channel !== channel) return null
  const ctx = messageContext(await projectLook(db, root.project_id), settings, opsConsoleUrl(adminBase(deps), root))

  let edit: { text: string; blocks: unknown[] } | null = null
  if (event.category === 'releases') {
    const { data: kids } = await db.from('ops_events').select(OPS_EVENT_COLUMNS).eq('parent_id', root.id).limit(200)
    edit = buildReleaseRollup(root, [root, ...((kids as OpsEventRow[] | null) ?? [])], ctx)
  } else if (event.category === 'alerts' && event.severity !== 'resolved') {
    edit = buildOpsMessage(root, ctx)
  } else if (event.category === 'alerts' && (root.reopen_count ?? 0) > 0) {
    edit = buildResolvedParent(root, event, ctx)
  }
  if (!edit) return null
  const updated = await slackApi(token, 'chat.update', { channel: root.slack_channel, ts: root.slack_ts, text: edit.text, blocks: edit.blocks }, deps)
  if (!updated.ok) {
    log.warn('ops incident edit failed', { id: root.id, err: updated.error })
    await setSlackState(db, event.id, { slack_channel: channel, slack_error: `edit failed: ${updated.error ?? 'unknown'}` })
    return { delivered: false, reason: 'failed', error: updated.error }
  }
  if (event.severity === 'resolved') await settleEscalation(token, root, '✅ Resolved', deps)
  // The reply said "✅ Resolved"; an incident escalates once, so nothing else would correct it.
  else if ((root.reopen_count ?? 0) > 0) await settleEscalation(token, root, `🔁 Open again${root.acked_at ? `, acknowledged by ${ackedByLabel(root.acked_by)}` : ''}`, deps)
  await markHeld(db, event.id, 'folded', channel)
  return { delivered: true, via: 'bot', ts: root.slack_ts, edited: true }
}

/**
 * ADR 0120: a successful deploy of an app resolves its open "deploy failed"
 * incidents (all 9 failed-deploy incidents of 2026-11-21..12-05 were followed
 * by a green deploy and stayed red in Slack). Each resolve goes through the
 * normal path, so the incident's message turns ✅ and says what fixed it.
 */
async function resolveFailedDeploys(db: Db, release: OpsEventRow, deps: OpsDeps): Promise<number> {
  if (release.category !== 'releases' || !release.project_id || isSupersededReleaseRow(release)) return 0
  const { rules } = await orgRules(db, release.organization_id)
  if (!rules.active) return 0
  const since = new Date(Date.parse(release.occurred_at) - 14 * 24 * 60 * 60_000).toISOString()
  const { data, error } = await db
    .from('ops_events')
    .select(OPS_EVENT_COLUMNS)
    .eq('organization_id', release.organization_id)
    .eq('project_id', release.project_id)
    .eq('category', 'alerts')
    .eq('kind', 'deploy.failed')
    .is('parent_id', null)
    .gte('occurred_at', since)
    .limit(50)
  if (error) return 0
  let resolved = 0
  for (const root of (data as OpsEventRow[] | null) ?? []) {
    if (root.resolved_at || !root.thread_key || Date.parse(root.occurred_at) > Date.parse(release.occurred_at)) continue
    // One of several sites in the repo: its own next deploy closes it (opsEventsFromDeploymentStatus).
    if (isOneSitesDeployThread(root.thread_key)) continue
    if (!(await threadIsOpen(db, root.organization_id, root.project_id, root.thread_key, 'alerts'))) continue
    const rec = await recordOpsEvent(db, {
      organizationId: root.organization_id,
      projectId: root.project_id,
      input: {
        category: 'alerts',
        severity: 'resolved',
        kind: 'deploy.recovered',
        title: `Fixed by the next deploy: ${release.title}`.slice(0, 150),
        url: release.url,
        threadKey: root.thread_key,
        dedupeKey: `autoresolve:${root.id}`,
        occurredAt: release.occurred_at,
        source: 'mushi',
      },
    }, deps)
    if (rec.status === 'created') {
      await deliverCore(db, rec.event, deps)
      resolved++
    }
  }
  return resolved
}

function isSupersededReleaseRow(e: { slack_error?: string | null }): boolean {
  return String(e.slack_error ?? '').startsWith(OPS_SUPERSEDED_PREFIX)
}

export async function deliverOpsEvent(db: Db, event: OpsEventRow, deps: OpsDeps = {}): Promise<DeliverResult> {
  const result = await deliverCore(db, event, deps)
  if (event.category === 'releases' && event.kind === 'deploy.succeeded') {
    await resolveFailedDeploys(db, event, deps).catch((err) => log.warn('ops deploy auto-resolve failed', { id: event.id, err: errorForLog(err) }))
  }
  return result
}

async function deliverCore(db: Db, event: OpsEventRow, deps: OpsDeps = {}): Promise<DeliverResult> {
  try {
    const now = (deps.now ?? (() => new Date()))()
    const read = await readOpsSettings(db, event.organization_id)
    const settings = read.ok ? read.row : null
    if (!settings?.enabled) return { delivered: false, reason: 'slack_off' }

    const mutedUntil = await isEventMuted(db, event, now)
    if (mutedUntil) {
      await setSlackState(db, event.id, { slack_error: `muted until ${mutedUntil.slice(0, 16).replace('T', ' ')} UTC` })
      return { delivered: false, reason: 'muted' }
    }

    const ctx = messageContext(await projectLook(db, event.project_id), settings, opsConsoleUrl(adminBase(deps), event))
    const channel = channelFor(settings, event.category)
    const token = await readVaultSecret(db, settings.bot_token_secret_id)
    const rules = rulesFrom(settings as unknown as Record<string, unknown>)

    if (rules.active && token && channel) {
      const ruled = await deliverWithRules(db, event, rules, settings, token, channel, deps, now)
      if (ruled) return ruled
    }

    if (token && channel) {
      let parent: OpsEventRow | null = null
      if (event.parent_id) {
        const { data } = await db.from('ops_events').select(OPS_EVENT_COLUMNS).eq('id', event.parent_id).maybeSingle()
        parent = (data as OpsEventRow | null) ?? null
      }
      const plan = planThread(event, parent, channel)
      const msg = buildOpsMessage(event, ctx)
      const posted = await slackApi<{ ts?: string; channel?: string }>(
        token,
        'chat.postMessage',
        {
          channel,
          text: msg.text,
          blocks: msg.blocks,
          unfurl_links: false,
          unfurl_media: false,
          ...(plan.threadTs ? { thread_ts: plan.threadTs } : {}),
          ...(plan.broadcast ? { reply_broadcast: true } : {}),
        },
        deps,
      )
      if (!posted.ok) {
        await setSlackState(db, event.id, { slack_channel: channel, slack_error: posted.error })
        return { delivered: false, reason: 'failed', error: posted.error }
      }
      await setSlackState(db, event.id, {
        slack_channel: channel,
        slack_ts: typeof posted.ts === 'string' ? posted.ts : null,
        slack_thread_ts: plan.threadTs,
        slack_error: null,
      })
      if (plan.updateParent && parent?.slack_ts && parent.slack_channel) {
        const edit = buildResolvedParent(parent, event, messageContext(await projectLook(db, parent.project_id), settings, opsConsoleUrl(adminBase(deps), parent)))
        const updated = await slackApi(token, 'chat.update', { channel: parent.slack_channel, ts: parent.slack_ts, text: edit.text, blocks: edit.blocks }, deps)
        if (!updated.ok) log.warn('ops parent edit failed', { id: parent.id, err: errorForLog(updated.error) })
        await settleEscalation(token, parent, '✅ Resolved', deps)
      }
      if (event.category === 'releases') await supersedeGithubRelease(db, event, token, deps, now)
      return { delivered: true, via: 'bot', ts: typeof posted.ts === 'string' ? posted.ts : undefined }
    }

    const hookUrl = await readVaultSecret(db, webhookSecretFor(settings, event.category))
    if (hookUrl) {
      // An incoming webhook takes no button clicks: keep only the links (a menu's link becomes a button).
      const msg = buildOpsMessage(event, ctx)
      const blocks = msg.blocks.flatMap((b): unknown[] => {
        const block = b as { type?: string; elements?: Array<{ type?: string; url?: string; options?: Array<{ text: unknown; url?: string; value?: string }> }> }
        if (block.type !== 'actions') return [block]
        const links = (block.elements ?? []).flatMap((el): unknown[] => {
          if (el.type === 'overflow') return (el.options ?? []).filter((o) => typeof o.url === 'string').map((o) => ({ type: 'button', action_id: String(o.value ?? 'ops_link'), text: o.text, url: o.url }))
          return typeof el.url === 'string' ? [el] : []
        })
        return links.length ? [{ ...block, elements: links.slice(0, 3) }] : []
      })
      const sent = await postSlackWebhook(hookUrl, { text: msg.text, blocks }, deps)
      if (!sent.ok) {
        await setSlackState(db, event.id, { slack_channel: 'webhook', slack_error: sent.error })
        return { delivered: false, reason: 'failed', error: sent.error }
      }
      await setSlackState(db, event.id, { slack_channel: 'webhook', slack_error: null })
      return { delivered: true, via: 'webhook' }
    }

    const why = !channel ? `no ${event.category} channel set` : 'no bot token or webhook set'
    await setSlackState(db, event.id, { slack_error: why })
    return { delivered: false, reason: 'no_channel', error: why }
  } catch (err) {
    const msg = String(err instanceof Error ? err.message : err).slice(0, 200)
    log.error('ops delivery threw', { id: event.id, err: msg })
    await setSlackState(db, event.id, { slack_error: msg.slice(0, 300) }).catch(() => {})
    return { delivered: false, reason: 'failed', error: msg }
  }
}

// ── Mushi Mushi's own sources ───────────────────────────────────────────────

/** Keep the isolate alive for background work; without EdgeRuntime the promise just runs. */
export function runInBackground(p: Promise<unknown>): void {
  const edge = (globalThis as { EdgeRuntime?: { waitUntil(p: Promise<unknown>): void } }).EdgeRuntime
  if (edge && typeof edge.waitUntil === 'function') edge.waitUntil(p)
}

/**
 * Record and deliver an event from one of Mushi Mushi's own sources, for the
 * project's organization, only when its Slack bot is switched on. Never throws.
 */
export interface EmitArgs {
  projectId: string
  input: OpsEventInput
  /**
   * Only record when the thread's latest event in this category is still
   * open (not a resolve). A "back up" or "deploy succeeded" resolve with no
   * incident before it would otherwise post "✅ fixed" on every good run.
   */
  requireOpenThread?: boolean
}

/** True when the thread's latest event in this org, app and category exists and is not a resolve. */
export async function threadIsOpen(db: Db, organizationId: string, projectId: string | null, threadKey: string, category: OpsCategory): Promise<boolean> {
  const { data, error } = await sameApp(db.from('ops_events').select('severity').eq('organization_id', organizationId), projectId)
    .eq('thread_key', threadKey)
    .eq('category', category)
    .order('occurred_at', { ascending: false })
    .order('created_at', { ascending: false })
    .limit(1)
  if (error) return false
  const last = ((data as Array<{ severity: string }> | null) ?? [])[0]
  return Boolean(last && last.severity !== 'resolved')
}

export async function emitOpsEvent(db: Db, args: EmitArgs, deps: OpsDeps = {}): Promise<RecordResult['status'] | 'skipped'> {
  try {
    const { data: project, error } = await projectOrgRow(db, args.projectId)
    const orgId = (project as { organization_id?: string | null } | null)?.organization_id
    if (error || !orgId) return 'skipped'
    const read = await readOpsSettings(db, orgId)
    if (!read.ok || !read.row?.enabled) return 'skipped'
    if (args.requireOpenThread && (!args.input.threadKey || !(await threadIsOpen(db, orgId, args.projectId, args.input.threadKey, args.input.category)))) return 'skipped'
    const recorded = await recordOpsEvent(db, { organizationId: orgId, projectId: args.projectId, input: redactEventPii(args.input) }, deps)
    if (recorded.status === 'created') await deliverOpsEvent(db, recorded.event, deps)
    if (recorded.status === 'error') log.warn('ops source event not stored', { projectId: args.projectId, kind: args.input.kind, err: errorForLog(recorded.error) })
    return recorded.status
  } catch (err) {
    log.warn('ops source event threw', { projectId: args.projectId, kind: args.input.kind, err: errorForLog(err) })
    return 'skipped'
  }
}

/** emitOpsEvent under waitUntil: the caller's webhook or cron answers first. */
export function scheduleOpsEvent(db: Db, args: EmitArgs, deps: OpsDeps = {}): Promise<unknown> {
  const p = emitOpsEvent(db, args, deps)
  runInBackground(p)
  return p
}

// ── acknowledge ─────────────────────────────────────────────────────────────

export interface AckActor {
  /** Stored in acked_by: `slack:U123` or `console`. Never a name or an email. */
  id: string
  /** How the thread reply names them: a Slack mention, or "someone in Mushi Mushi". */
  mention: string
}

/** Set acked_* once; then ✅ on the Slack message, a "Seen by" reply, and the open alert's status line. */
export async function ackOpsEvent(db: Db, event: OpsEventRow, actor: AckActor, deps: OpsDeps = {}): Promise<{ ok: true; already: boolean } | { ok: false; error: string }> {
  const now = (deps.now ?? (() => new Date()))()
  if (event.acked_at) return { ok: true, already: true }
  const { data, error } = await db
    .from('ops_events')
    .update({ acked_by: actor.id.slice(0, 120), acked_at: now.toISOString() })
    .eq('id', event.id)
    .is('acked_at', null)
    .select('id')
  if (error) return { ok: false, error: String(error.message ?? 'update failed') }
  if (!data || (data as unknown[]).length === 0) return { ok: true, already: true }
  if (event.slack_ts && event.slack_channel && event.slack_channel !== 'webhook') {
    const read = await readOpsSettings(db, event.organization_id)
    const slack = read.ok ? read.row : null
    const token = slack ? await readVaultSecret(db, slack.bot_token_secret_id) : null
    if (slack && token) {
      const react = await slackApi(token, 'reactions.add', { channel: event.slack_channel, timestamp: event.slack_ts, name: 'white_check_mark' }, deps)
      if (!react.ok && react.error !== 'already_reacted') log.warn('ops ack reaction failed', { id: event.id, err: react.error })
      const reply = await slackApi(token, 'chat.postMessage', { channel: event.slack_channel, thread_ts: event.slack_thread_ts ?? event.slack_ts, text: `Seen by ${actor.mention}` }, deps)
      if (!reply.ok) log.warn('ops ack reply failed', { id: event.id, err: errorForLog(reply.error) })
      if (event.category === 'alerts' && !event.parent_id && !event.resolved_at) {
        const msg = buildOpsMessage({ ...event, acked_at: now.toISOString(), acked_by: actor.id }, messageContext(await projectLook(db, event.project_id), slack, opsConsoleUrl(adminBase(deps), event)))
        const edit = await slackApi(token, 'chat.update', { channel: event.slack_channel, ts: event.slack_ts, text: msg.text, blocks: msg.blocks }, deps)
        if (!edit.ok) log.warn('ops ack edit failed', { id: event.id, err: errorForLog(edit.error) })
        await settleEscalation(token, event, `👀 Seen by ${actor.mention}`, deps)
      }
    }
  }
  return { ok: true, already: false }
}

/** PostgREST / Postgres "column does not exist": 20261120090000_ops_mutes_scope is not applied yet. */
function isMissingColumn(err: { code?: string; message?: string } | null | undefined): boolean {
  if (!err) return false
  return err.code === '42703' || err.code === 'PGRST204' || err.code === '42P10' || /column .*(does not exist|not find)|'scope'/i.test(err.message ?? '')
}

/**
 * Mute Slack messages until `until` (events are still stored). `scope` empty
 * (the default) mutes the whole app, as `mute <app>` does; a scope from
 * opsMuteScope mutes one alert's kind and fingerprint, as the Mute button
 * does. A scoped mute never falls back to an app-wide one: before its
 * migration it fails with `migration_pending`.
 */
export async function muteProject(db: Db, args: { organizationId: string; projectId: string; until: Date; by: string; scope?: string }): Promise<{ ok: boolean; error?: string }> {
  const scope = (args.scope ?? '').slice(0, 300)
  const row = { organization_id: args.organizationId, project_id: args.projectId, until: args.until.toISOString(), muted_by: args.by.slice(0, 120) }
  const { error } = await db.from('ops_mutes').upsert({ ...row, scope }, { onConflict: 'organization_id,project_id,scope' })
  if (!error) return { ok: true }
  if (isMissingColumn(error)) {
    if (scope) return { ok: false, error: 'migration_pending' }
    const legacy = await db.from('ops_mutes').upsert(row, { onConflict: 'organization_id,project_id' })
    return legacy.error ? { ok: false, error: String(legacy.error.message ?? 'mute failed') } : { ok: true }
  }
  return { ok: false, error: String(error.message ?? 'mute failed') }
}
