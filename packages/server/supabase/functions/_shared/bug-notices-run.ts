/**
 * FILE: packages/server/supabase/functions/_shared/bug-notices-run.ts
 * PURPOSE: One round of notices (every five minutes, POST /v1/internal/notices/tick): for each person
 *          with a device and notice settings, read "Needs you" of the apps they may decide in, ask
 *          bug-notices.ts what is new, and send it. Apps a person can only read (viewers, guests) send
 *          nothing. Settings are made when a device signs up or its settings are opened (push.ts).
 *
 *          A few people at a time, those looked at longest ago first, up to a limit per round. The rest,
 *          also of a round that was cut off, are the first ones of the next round. When one read
 *          of "Needs you" fails, everybody with one of those apps is left out of this round, so a memory
 *          is never made from half an answer.
 *
 *          A round first takes the row (round_at) and saves the memory only if no other round took it
 *          since, so two at once can't tell the same thing twice. When no device could be reached, the
 *          batch is taken out of the memory again; it is tried once more after the usual wait.
 *          If the next round took the row in the meantime, the batch stays marked as told: better a
 *          notice missed once than told twice.
 */
import type { getServiceClient } from './db.ts'
import { AI_PART, withPlainAiNotice } from './ai-text-mark.ts'
import { noticeItems, noticeText, planNotices, type NoticeItem, type NoticeSettings } from './bug-notices.ts'
import { loadFixQueues } from './fix-queue-load.ts'
import { log as rootLog } from './logger.ts'
import { errorForLog } from './log-error.ts'
import { DEFAULT_PAGE_ROWS, readAllPages } from './paged-read.ts'
import { accessibleProjectIds, writableApps } from './project-access.ts'
import { putOffUntil } from './security-check/later.ts'
import { watchReads } from './watch-reads.ts'
import { getVapidConfig, sendWebPushToUser } from './web-push.ts'

type Db = ReturnType<typeof getServiceClient>
const log = rootLog.child('bug-notices')

export const NOTICE_SETTINGS_COLUMNS = 'user_id, serious, ready, stuck, critical_at_night, time_zone, quiet_from, quiet_to, last_sent_at, told'
type SettingsRow = NoticeSettings & { user_id: string }

/** `count` is all of Needs you, as the sidebar and Home say it; `items` are the rows that were read. */
export type AppNeeds = { items: NoticeItem[]; count: number }

/** The apps read together. A read that comes back full is cut short, and its apps are read in halves. */
const APPS_PER_READ = 20
const PEOPLE_AT_ONCE = 10
/**
 * A function may compute for 2 s. Measured on a PC with made-up data (2026-12-24, without the encryption of a
 * push): 200 people, 300 apps and 5,000 reports took 0.25 s, 0.55 s when everybody got a notice, and four
 * times the reports 1.4 s. The server is slower, so one round does about half of that.
 */
const PEOPLE_PER_ROUND = 100
export const APPS_PER_ROUND = 150
/** More devices than this are not looked at. */
const MAX_DEVICES = 50_000

export interface BugNoticesDeps {
  /** The apps this person may decide in. A failed read throws. */
  appsOf: (db: Db, userId: string) => Promise<string[]>
  send: typeof sendWebPushToUser
  configured: () => boolean
}

const liveDeps: BugNoticesDeps = {
  appsOf: async (db, userId) => writableApps(db, userId, await accessibleProjectIds(db, userId, { strict: true })),
  send: sendWebPushToUser,
  configured: () => getVapidConfig() !== null,
}

export function chunk<T>(list: readonly T[], size: number): T[][] {
  const out: T[][] = []
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size))
  return out
}

/** jsonb gives the keys back in its own order. */
export function sameMemory(a: Record<string, string> | null, b: Record<string, string>): boolean {
  if (a === null) return false
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length && keys.every((k) => a[k] === b[k])
}

/**
 * What needs somebody in each of these apps. An app is missing when one read for it failed: the page would
 * show a shorter list, but here a bug left out by mistake would be announced as new later.
 */
export async function itemsOf(db: Db, ids: readonly string[], now: Date): Promise<Map<string, AppNeeds>> {
  const out = new Map<string, AppNeeds>()
  for (const part of chunk(ids, APPS_PER_READ)) {
    const reads = watchReads(db, DEFAULT_PAGE_ROWS)
    let failed: string | null
    try {
      const [queues, { data: apps }] = await Promise.all([loadFixQueues(reads.db as never, part, { now }), reads.db.from('projects').select('id, name').in('id', part)])
      const names = new Map(((apps ?? []) as Array<{ id: string; name: string | null }>).map((a) => [a.id, a.name?.trim() || null]))
      failed = reads.failed()
      if (!failed && reads.full() && part.length > 1) {
        const half = Math.ceil(part.length / 2)
        for (const ids of [part.slice(0, half), part.slice(half)]) for (const [id, needs] of await itemsOf(db, ids, now)) out.set(id, needs)
        continue
      }
      if (!failed) for (const id of part) {
        const queue = queues.get(id)
        out.set(id, { items: noticeItems(id, names.get(id) ?? null, queue?.needs_you ?? []), count: queue?.counts.needs_you ?? 0 })
      }
    } catch (err) {
      failed = String(err)
    }
    if (failed) log.warn('Needs you could not be read; the people with these apps wait for the next round', { apps: part.length, err: failed.slice(0, 200) })
  }
  return out
}

/** Reports put off to a later day are not announced (team-card-gate.ts), nor those `leaveOut` names. When that can't be read, none of them is. */
export async function heldAmong(db: Db, ids: readonly string[], now: Date, leaveOut: (metadata: Record<string, unknown> | null) => boolean = () => false): Promise<Set<string>> {
  const held = new Set(ids)
  for (const part of chunk(ids, 100)) {
    const { data, error } = await db.from('reports').select('id, custom_metadata').in('id', part)
    if (error) continue
    for (const r of (data ?? []) as Array<{ id: string; custom_metadata: Record<string, unknown> | null }>) if (!putOffUntil(r.custom_metadata, now) && !leaveOut(r.custom_metadata)) held.delete(r.id)
  }
  return held
}

/** Everybody with a device and settings, whoever was looked at longest ago first. */
async function peopleInOrder(db: Db): Promise<string[]> {
  const [devices, rows] = await Promise.all([
    readAllPages<{ user_id: string }>((from, to, count) => db.from('user_push_subscriptions').select('user_id', { count }).order('id').range(from, to), { what: 'devices', maxRows: MAX_DEVICES }),
    readAllPages<{ user_id: string; round_at: string }>((from, to, count) => db.from('user_notice_settings').select('user_id, round_at', { count }).order('user_id').range(from, to), { what: 'settings', maxRows: MAX_DEVICES }),
  ])
  const withDevice = new Set(devices.rows.map((d) => d.user_id))
  return rows.rows
    .filter((r) => withDevice.has(r.user_id))
    .sort((a, b) => Date.parse(a.round_at) - Date.parse(b.round_at))
    .map((r) => r.user_id)
}

export async function runBugNotices(db: Db, now: Date = new Date(), deps: BugNoticesDeps = liveDeps): Promise<{ people: number; notices: number; waiting: number }> {
  const out = { people: 0, notices: 0, waiting: 0 }
  if (!deps.configured()) return out
  const everybody = await peopleInOrder(db)
  out.waiting = everybody.length
  const mine = now.toISOString()
  const needs = new Map<string, AppNeeds>()
  const asked = new Set<string>()
  for (const part of chunk(everybody.slice(0, PEOPLE_PER_ROUND), PEOPLE_AT_ONCE)) {
    if (asked.size >= APPS_PER_ROUND) break
    out.waiting -= part.length
    // Taking the rows moves these people to the end of the next round's order.
    const { data, error } = await db.from('user_notice_settings').update({ round_at: mine }).in('user_id', part).select(NOTICE_SETTINGS_COLUMNS)
    if (error) throw new Error(`settings: ${error.message}`)
    const rows = (data ?? []) as unknown as SettingsRow[]
    const appsOf = new Map<string, string[]>()
    await Promise.all(
      rows.map(async ({ user_id: userId }) => {
        try {
          appsOf.set(userId, await deps.appsOf(db, userId))
        } catch (err) {
          log.warn('apps of a person could not be read', { userId, err: errorForLog(err) })
        }
      }),
    )
    const toRead = [...new Set([...appsOf.values()].flat())].filter((id) => !asked.has(id))
    for (const id of toRead) asked.add(id)
    for (const [id, app] of await itemsOf(db, toRead, now)) needs.set(id, app)

    for (const row of rows) {
      const apps = appsOf.get(row.user_id)
      if (!apps || apps.some((id) => !needs.has(id))) continue
      out.people += 1
      try {
        if (await tellOne(db, row, mine, apps.map((id) => needs.get(id)!), now, deps)) out.notices += 1
      } catch (err) {
        log.warn('notice not sent', { userId: row.user_id, err: errorForLog(err) })
      }
    }
  }
  return out
}

/** True when a notice reached a device. */
async function tellOne(db: Db, row: SettingsRow, taken: string, apps: readonly AppNeeds[], now: Date, deps: BugNoticesDeps): Promise<boolean> {
  const items = apps.flatMap((a) => a.items)
  let plan = planNotices(row, items, now)
  if (plan.batch.length > 0) {
    const held = await heldAmong(db, plan.batch.map((i) => i.report_id), now)
    if (held.size > 0) plan = planNotices(row, items.filter((i) => !held.has(i.report_id)), now)
  }
  const { batch } = plan
  if (batch.length === 0 && sameMemory(row.told, plan.told)) return false

  const save = async (from: string, to: string, values: Record<string, unknown>): Promise<boolean> => {
    const { data, error } = await db
      .from('user_notice_settings')
      .update({ ...values, round_at: to })
      .eq('user_id', row.user_id)
      .eq('round_at', from)
      .select('user_id')
    if (error) log.warn('memory of notices not saved', { userId: row.user_id, err: errorForLog(error) })
    return !error && (data ?? []).length > 0
  }
  // One millisecond on: a round that took the row in the same millisecond finds it changed too.
  const saved = new Date(now.getTime() + 1).toISOString()
  if (!(await save(taken, saved, batch.length > 0 ? { told: plan.told, last_sent_at: taken } : { told: plan.told }))) return false
  if (batch.length === 0) return false

  const text = noticeText(batch)
  const byAi = text.quotesBug && batch[0]!.titleByAi
  const res = await deps
    .send(
      db as never,
      row.user_id,
      { title: text.title, body: byAi ? withPlainAiNotice(text.body, AI_PART.title) : text.body, url: text.url, tag: text.tag, aiGenerated: byAi, waiting: apps.reduce((sum, a) => sum + a.count, 0) },
      { urgency: batch.some((i) => i.urgent) ? 'high' : 'normal' },
    )
    .catch((err: unknown) => ({ sent: 0, failed: 0, error: String(err).slice(0, 200) }))
  if (res.sent > 0) return true
  log.warn('notice reached no device', { userId: row.user_id, err: res.error == null ? `${res.failed} refused` : errorForLog(res.error) })
  await save(saved, taken, { told: plan.known })
  return false
}
