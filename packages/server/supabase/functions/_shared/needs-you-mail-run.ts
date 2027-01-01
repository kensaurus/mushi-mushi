/**
 * FILE: packages/server/supabase/functions/_shared/needs-you-mail-run.ts
 * PURPOSE: One hourly round of mails to people a bug needs and nothing else would tell (ADR 0159, amended
 *          2027-01-01): they may decide in an app, signed up no device, and none of their apps has a team
 *          channel. needs-you-mail.ts says what is news; "Needs you" is read as the phone notices read it.
 *
 *          A round sends nothing when the switch is off (mushi_runtime_config.needs_you_emails_enabled), when
 *          the mail sender or the secret of the stop link is missing, or when it can't read who stopped the
 *          mails or has a device. Sample bugs and test reports are never mailed.
 *
 *          A dry run works with the switch off, writes nothing, sends nothing and returns counts only.
 *
 *          As in bug-notices-run.ts a round takes the row first (round_at) and saves before it sends, so two
 *          rounds at once send one mail.
 */
import type { getServiceClient } from './db.ts'
import { AI_PART } from './ai-text-mark.ts'
import { NOTICE_KINDS, type NoticeItem, type NoticeKind } from './bug-notices.ts'
import { APPS_PER_ROUND, chunk, heldAmong, itemsOf, sameMemory, type AppNeeds } from './bug-notices-run.ts'
import { consolePageUrl } from './console-page-url.ts'
import { renderDocOnKit } from './email-doc-kit.ts'
import { emailProviderConfigured, sendTransactionalEmail } from './email.ts'
import { shouldReleaseClaim } from './lifecycle-emails.ts'
import { apiPublicUrl, signUnsubscribeToken, unsubscribeSecret } from './lifecycle-unsubscribe.ts'
import { log as rootLog } from './logger.ts'
import { errorForLog } from './log-error.ts'
import { needsYouMail, planMail, type MailMemory } from './needs-you-mail.ts'
import { readAllPages } from './paged-read.ts'
import { accessibleProjectIds, writableApps } from './project-access.ts'
import { SAMPLE_REPORT_METADATA_SOURCES } from './report-close-reasons.ts'

type Db = ReturnType<typeof getServiceClient>
const log = rootLog.child('needs-you-mail')

export const NEEDS_YOU_MAIL_SWITCH = 'needs_you_emails_enabled'
const PEOPLE_PER_ROUND = 100
const PEOPLE_AT_ONCE = 10
const MAX_ROWS = 50_000
const MEMORY_COLUMNS = 'user_id, waiting, told, last_mail_at, round_at'
const ALL_KINDS = Object.fromEntries(NOTICE_KINDS.map((k) => [k, true])) as Record<NoticeKind, boolean>

type MemoryRow = MailMemory & { user_id: string; round_at: string }

/** Why a person gets a mail or not; every person of a round is counted once. */
const OUTCOMES = ['mail', 'nothing', 'seen', 'later', 'has_device', 'has_channel', 'stopped_mails', 'test_account', 'no_app', 'no_address', 'unread', 'failed'] as const
export type MailOutcome = (typeof OUTCOMES)[number]

export interface NeedsYouMailResult {
  /** Why nothing was looked at. */
  skipped: 'off' | 'no_sender' | 'no_stop_link' | null
  dry_run: boolean
  /** The switch and both secrets are in place. Only a dry run says it. */
  ready?: boolean
  people: Record<MailOutcome, number>
  /** Of `people.mail`, the operators of this server. Only a dry run says it. */
  operators?: number
  /** People left for the next round. */
  waiting: number
}

export interface NeedsYouMailDeps {
  appsOf: (db: Db, userId: string) => Promise<string[]>
  /** The confirmed address, or null. A failed read throws. */
  addressOf: (db: Db, userId: string) => Promise<string | null>
  send: typeof sendTransactionalEmail
  sender: () => boolean
  stopSecret: () => string | null
}

const liveDeps: NeedsYouMailDeps = {
  appsOf: async (db, userId) => writableApps(db, userId, await accessibleProjectIds(db, userId, { strict: true })),
  addressOf: async (db, userId) => {
    const { data, error } = await db.auth.admin.getUserById(userId)
    if (error) throw new Error(error.message)
    return data.user?.email && data.user.email_confirmed_at ? data.user.email : null
  },
  send: sendTransactionalEmail,
  sender: emailProviderConfigured,
  stopSecret: unsubscribeSecret,
}

/** The sample bug of a new app, the demo seed and the test reports of the console and the CLI. */
const isSample = (metadata: Record<string, unknown> | null): boolean =>
  typeof metadata?.source === 'string' && (SAMPLE_REPORT_METADATA_SOURCES.has(metadata.source) || metadata.source === 'cli_wizard')

async function switchedOn(db: Db): Promise<boolean> {
  const { data, error } = await db.from('mushi_runtime_config').select('value').eq('key', NEEDS_YOU_MAIL_SWITCH).maybeSingle()
  return !error && (data as { value?: string } | null)?.value?.trim() === 'true'
}

/** Everybody who may decide somewhere, with their last visit to the console in any of their teams. */
async function deciders(db: Db): Promise<Map<string, string | null>> {
  const [members, apps] = await Promise.all([
    readAllPages<{ user_id: string; role: string; last_active_at: string | null }>(
      (from, to, count) => db.from('organization_members').select('user_id, role, last_active_at', { count }).order('organization_id').order('user_id').range(from, to),
      { what: 'team members', maxRows: MAX_ROWS },
    ),
    readAllPages<{ owner_id: string | null }>((from, to, count) => db.from('projects').select('owner_id', { count }).order('id').range(from, to), { what: 'apps', maxRows: MAX_ROWS }),
  ])
  const may = new Set([...members.rows.filter((m) => m.role !== 'viewer').map((m) => m.user_id), ...apps.rows.flatMap((a) => (a.owner_id ? [a.owner_id] : []))])
  const out = new Map<string, string | null>([...may].map((id) => [id, null]))
  // A visit to a team they only read in is a visit to the console too.
  for (const { user_id: id, last_active_at: at } of members.rows) {
    if (at && may.has(id) && Date.parse(at) > Date.parse(out.get(id) ?? '1970-01-01')) out.set(id, at)
  }
  return out
}

async function idsIn(db: Db, table: 'user_push_subscriptions' | 'lifecycle_email_optout' | 'synthetic_accounts' | 'operator_users', key: string): Promise<Set<string>> {
  const { rows, truncated } = await readAllPages<{ user_id: string }>((from, to, count) => db.from(table).select('user_id', { count }).order(key).range(from, to), { what: table, maxRows: MAX_ROWS })
  // Half a list of people to leave out would mail the other half.
  if (truncated) throw new Error(`${table}: more than ${MAX_ROWS} rows`)
  return new Set(rows.map((r) => r.user_id))
}

/** The apps with a team channel: Slack, Discord, Teams or a linked Telegram chat. A failed read throws. */
async function appsWithChannel(db: Db, ids: readonly string[]): Promise<Set<string>> {
  const out = new Set<string>()
  for (const part of chunk(ids, 100)) {
    const [settings, chats] = await Promise.all([
      db.from('project_settings').select('project_id, slack_channel_id, slack_webhook_url, discord_webhook_url, teams_webhook_url').in('project_id', part),
      db.from('telegram_chat_bindings').select('project_id').in('project_id', part),
    ])
    const error = settings.error ?? chats.error
    if (error) throw new Error(`team channels: ${error.message}`)
    for (const s of (settings.data ?? []) as Array<Record<string, string | null> & { project_id: string }>) {
      if (s.slack_channel_id || s.slack_webhook_url || s.discord_webhook_url || s.teams_webhook_url) out.add(s.project_id)
    }
    for (const c of (chats.data ?? []) as Array<{ project_id: string }>) out.add(c.project_id)
  }
  return out
}

export async function runNeedsYouMails(
  db: Db,
  opts: { dryRun?: boolean; now?: Date } = {},
  deps: NeedsYouMailDeps = liveDeps,
): Promise<NeedsYouMailResult> {
  const now = opts.now ?? new Date()
  const dryRun = opts.dryRun === true
  const out: NeedsYouMailResult = { skipped: null, dry_run: dryRun, people: Object.fromEntries(OUTCOMES.map((o) => [o, 0])) as Record<MailOutcome, number>, waiting: 0 }
  const secret = deps.stopSecret()
  const missing = !(await switchedOn(db)) ? 'off' : !deps.sender() ? 'no_sender' : !secret ? 'no_stop_link' : null
  if (dryRun) out.ready = missing === null
  else if (missing) return { ...out, skipped: missing }

  const [lastVisit, devices, stopped, tests, operators, rounds] = await Promise.all([
    deciders(db),
    idsIn(db, 'user_push_subscriptions', 'id'),
    idsIn(db, 'lifecycle_email_optout', 'user_id'),
    idsIn(db, 'synthetic_accounts', 'user_id'),
    dryRun ? idsIn(db, 'operator_users', 'user_id') : new Set<string>(),
    readAllPages<MemoryRow>((from, to, count) => db.from('needs_you_mails').select(MEMORY_COLUMNS, { count }).order('user_id').range(from, to), { what: 'mail memory', maxRows: MAX_ROWS }),
  ])
  if (dryRun) out.operators = 0
  const memories = new Map(rounds.rows.map((r) => [r.user_id, r]))
  // Taken now: this round writes its own time into the rows.
  const lastRound = new Map(rounds.rows.map((r) => [r.user_id, r.told ? r.round_at : null]))
  const people: string[] = []
  for (const id of lastVisit.keys()) {
    const not: MailOutcome | null = tests.has(id) ? 'test_account' : stopped.has(id) ? 'stopped_mails' : devices.has(id) ? 'has_device' : null
    if (not) out.people[not] += 1
    else people.push(id)
  }
  const lookedAt = (id: string) => Date.parse(memories.get(id)?.round_at ?? '1970-01-01')
  people.sort((a, b) => lookedAt(a) - lookedAt(b))
  out.waiting = people.length

  const needs = new Map<string, AppNeeds>()
  const asked = new Set<string>()
  for (const part of chunk(people.slice(0, PEOPLE_PER_ROUND), PEOPLE_AT_ONCE)) {
    if (asked.size >= APPS_PER_ROUND) break
    out.waiting -= part.length
    const rows = dryRun ? part.map((user_id) => memories.get(user_id) ?? emptyRow(user_id)) : await takeRows(db, part, now)
    const appsOf = new Map<string, string[]>()
    await Promise.all(
      part.map(async (id) => {
        try {
          appsOf.set(id, await deps.appsOf(db, id))
        } catch (err) {
          log.warn('apps of a person could not be read', { userId: id, err: errorForLog(err) })
        }
      }),
    )
    const withChannel = await appsWithChannel(db, [...new Set([...appsOf.values()].flat())])
    const wants = await kindsOf(db, part)
    const quiet = (apps: readonly string[]) => !apps.some((a) => withChannel.has(a))
    const toRead = [...new Set([...appsOf.values()].filter(quiet).flat())].filter((id) => !asked.has(id))
    for (const id of toRead) asked.add(id)
    for (const [id, app] of await itemsOf(db, toRead, now)) needs.set(id, app)

    for (const row of rows) {
      const apps = appsOf.get(row.user_id)
      let result: MailOutcome
      if (!apps) result = 'unread'
      else if (apps.length === 0) result = 'no_app'
      else if (!quiet(apps)) result = 'has_channel'
      else if (apps.some((id) => !needs.has(id))) result = 'unread'
      else {
        try {
          result = await mailOne(db, row, apps.map((id) => needs.get(id)!), { activeAt: lastVisit.get(row.user_id) ?? null, lastRound: lastRound.get(row.user_id) ?? null, wants: wants.get(row.user_id) ?? ALL_KINDS, now, dryRun, secret }, deps)
        } catch (err) {
          log.warn('mail not sent', { userId: row.user_id, err: errorForLog(err) })
          result = 'failed'
        }
      }
      out.people[result] += 1
      if (dryRun && result === 'mail' && operators.has(row.user_id)) out.operators! += 1
    }
  }
  return out
}

const emptyRow = (user_id: string): MemoryRow => ({ user_id, waiting: {}, told: null, last_mail_at: null, round_at: '' })

/** Makes the missing rows and takes all of them for this round; they are the last ones of the next. */
async function takeRows(db: Db, ids: readonly string[], now: Date): Promise<MemoryRow[]> {
  const made = await db.from('needs_you_mails').upsert(ids.map((user_id) => ({ user_id })), { onConflict: 'user_id', ignoreDuplicates: true })
  if (made.error) throw new Error(`mail memory: ${made.error.message}`)
  const { data, error } = await db.from('needs_you_mails').update({ round_at: now.toISOString() }).in('user_id', ids).select(MEMORY_COLUMNS)
  if (error) throw new Error(`mail memory: ${error.message}`)
  return ((data ?? []) as unknown as MemoryRow[]).map((r) => ({ ...r, waiting: r.waiting ?? {}, told: r.told ?? null, last_mail_at: r.last_mail_at ?? null }))
}

/** The three notice switches of those who have settings (a device they no longer use). */
async function kindsOf(db: Db, ids: readonly string[]): Promise<Map<string, Record<NoticeKind, boolean>>> {
  const { data, error } = await db.from('user_notice_settings').select('user_id, serious, ready, stuck').in('user_id', ids)
  if (error) throw new Error(`notice settings: ${error.message}`)
  return new Map(((data ?? []) as Array<{ user_id: string } & Record<NoticeKind, boolean>>).map(({ user_id, ...kinds }) => [user_id, kinds]))
}

/** When each fix ended: from then on it needs somebody, not from when it was started. A failed read throws. */
async function endOfFixes(db: Db, items: readonly NoticeItem[]): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  for (const ids of chunk([...new Set(items.flatMap((i) => (i.attempt_id ? [i.attempt_id] : [])))], 100)) {
    const { data, error } = await db.from('fix_attempts').select('id, completed_at').in('id', ids)
    if (error) throw new Error(`fixes: ${error.message}`)
    for (const a of (data ?? []) as Array<{ id: string; completed_at: string | null }>) if (a.completed_at) out.set(a.id, a.completed_at)
  }
  return out
}

async function mailOne(
  db: Db,
  row: MemoryRow,
  apps: readonly AppNeeds[],
  o: { activeAt: string | null; lastRound: string | null; wants: Record<NoticeKind, boolean>; now: Date; dryRun: boolean; secret: string | null },
  deps: NeedsYouMailDeps,
): Promise<MailOutcome> {
  const all = apps.flatMap((a) => a.items)
  const news = all.filter((i) => row.told?.[i.key] === undefined)
  const held = news.length > 0 ? await heldAmong(db, [...new Set(news.map((i) => i.report_id))], o.now, isSample) : new Set<string>()
  const ended = await endOfFixes(db, news.filter((i) => row.waiting[i.key] === undefined))
  const plan = planMail(
    row,
    all.filter((i) => !held.has(i.report_id) || row.told?.[i.key] !== undefined).map((i) => ({ ...i, since: (i.attempt_id ? ended.get(i.attempt_id) : null) ?? i.since })),
    o,
  )
  const address = plan.batch.length > 0 ? await deps.addressOf(db, row.user_id) : null
  const result: MailOutcome = plan.batch.length > 0 && !address ? 'no_address' : plan.result
  if (o.dryRun) return result

  const taken = o.now.toISOString()
  // One millisecond on: a round that took the row in the same millisecond finds it changed too.
  const saved = new Date(o.now.getTime() + 1).toISOString()
  const save = async (from: string, to: string, values: Partial<MailMemory>): Promise<boolean> => {
    const { data, error } = await db.from('needs_you_mails').update({ ...values, round_at: to }).eq('user_id', row.user_id).eq('round_at', from).select('user_id')
    if (error) log.warn('memory of mails not saved', { userId: row.user_id, err: errorForLog(error) })
    return !error && (data ?? []).length > 0
  }
  if (plan.batch.length === 0 || !address || !o.secret) {
    if (!sameMemory(row.told, plan.before.told!) || !sameMemory(row.waiting, plan.before.waiting)) await save(taken, saved, plan.before)
    return result
  }

  const stop = `${apiPublicUrl()}/v1/public/email/unsubscribe?t=${encodeURIComponent(await signUnsubscribeToken(row.user_id, o.secret))}`
  const { subject, doc, byAi } = needsYouMail(plan.batch, { page: consolePageUrl, stop })
  const mail = renderDocOnKit(doc, { subject, campaign: 'needs-you', crossLinks: false })
  if (!(await save(taken, saved, { ...plan.after, last_mail_at: taken }))) return 'failed'
  const sent = await deps.send({
    to: address,
    subject: mail.subject,
    text: mail.text,
    html: mail.html,
    headers: { ...mail.headers, 'List-Unsubscribe': `<${stop}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' },
    tags: { kind: 'needs_you' },
    idempotencyKey: `needs-you/${row.user_id}/${taken.slice(0, 10)}`,
    ai: byAi ? AI_PART.title : undefined,
  })
  if (sent.ok) return 'mail'
  log.warn('mail was not accepted', { userId: row.user_id, reason: sent.reason })
  // A lost connection may have delivered it. The next try is a new mail, so only a clear refusal gives the turn back.
  if (sent.reason !== 'network_error' && shouldReleaseClaim(sent)) await save(saved, taken, { ...plan.before, last_mail_at: row.last_mail_at })
  return 'failed'
}
