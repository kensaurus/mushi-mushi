/**
 * FILE: packages/server/supabase/functions/_shared/bug-notices.ts
 * PURPOSE: What a person's phone is told, and when (ADR 0159, docs/execplans/console-on-the-phone.md
 *          items 1 to 3). Every five minutes the runner (bug-notices-run.ts) reads "Needs you" for
 *          each person with a device and asks this file what is new there. So a notice follows the
 *          bug and never a second rule: what is not in Needs you is not announced, and what was
 *          decided in the meantime drops out.
 *
 *            serious  a critical or high bug from a person, with a diagnosis
 *            ready    a pull request to review
 *            stuck    a fix that failed, a bug Mushi Mushi stopped trying to fix, or a decision only you can make
 *
 *          One notice per bug and kind, and everything new at one moment is one notice. Ordinary news waits
 *          two hours after the last notice, a critical bug ten minutes. In the person's quiet hours nothing
 *          is told, unless they let critical bugs through; the first round after them sends one notice for
 *          all that waited.
 *
 * Pure (no env, no db): vitest imports it directly.
 */
import { isSeriousUndecided, type FixQueueRow } from './fix-queue.ts'

export const NOTICE_KINDS = ['serious', 'ready', 'stuck'] as const
export type NoticeKind = (typeof NOTICE_KINDS)[number]

export interface NoticeItem {
  /** One per bug and kind; a new fix of the same bug is news again. */
  key: string
  kind: NoticeKind
  report_id: string
  project_id: string
  /** The app's name, or null when it has none. */
  app: string | null
  /** The bug in one line. */
  title: string
  /** The AI wrote that line, so the notice says so (EU AI Act Art. 50(2)). */
  titleByAi: boolean
  urgent: boolean
  /** A fix that failed; the other stuck ones ask something. */
  failed: boolean
  /** When its report or its try was made. The mail needs to know since when it waits for the person (needs-you-mail-run.ts). */
  since: string | null
  /** The fix it is about; null for a bug nobody asked a fix for. */
  attempt_id: string | null
}

export interface NoticeSettings {
  serious: boolean
  ready: boolean
  stuck: boolean
  /** Critical bugs are told in quiet hours too. */
  critical_at_night: boolean
  /** IANA name, checked when it was stored. */
  time_zone: string
  /** Local hours, 0 to 23. The same number twice: no quiet hours. */
  quiet_from: number
  quiet_to: number
  /** The last try to send, also one that reached no device. */
  last_sent_at: string | null
  /** What this person was told: key to the day it was last in Needs you. Null = the first look. */
  told: Record<string, string> | null
}

/** Ten fixes in two hours are two notices, not ten. */
const HOURS_BETWEEN_NOTICES = 2
/** Several critical bugs within minutes are one notice more, not one each. */
const MINUTES_BEFORE_A_CRITICAL = 10
/** A key is forgotten after this many days outside Needs you, so one failed read never announces old bugs again. */
const FORGET_AFTER_DAYS = 2
/** The memory's upper limit; the keys longest outside Needs you go first. What finds no room is not told: it could not be remembered. */
export const MAX_TOLD = 500

function kindOf(row: FixQueueRow): NoticeKind {
  const { state } = row.bug_state
  if (row.stopped_trying && !isSeriousUndecided(row)) return 'stuck'
  if (state === 'diagnosed') return 'serious'
  return state === 'ready_to_review' ? 'ready' : 'stuck'
}

export function noticeItems(projectId: string, app: string | null, needsYou: readonly FixQueueRow[]): NoticeItem[] {
  return needsYou.map((r) => {
    const kind = kindOf(r)
    // Repeats of one bug share its group, so another report of it is no news.
    const bug = kind === 'serious' ? (r.group_id ?? r.report_id) : (r.attempt?.id ?? r.report_id)
    return {
      key: `${kind}:${bug}`,
      kind,
      report_id: r.report_id,
      project_id: projectId,
      app,
      title: r.title?.trim() || 'Untitled bug',
      titleByAi: r.title_by_ai === true,
      urgent: kind === 'serious' && (r.severity ?? '').toLowerCase() === 'critical',
      failed: r.bug_state.state === 'fix_failed',
      since: r.at,
      attempt_id: r.attempt?.id ?? null,
    }
  })
}

function localHour(now: Date, timeZone: string): number {
  return Number(new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hourCycle: 'h23', timeZone }).format(now))
}

export function isQuietHour(settings: Pick<NoticeSettings, 'time_zone' | 'quiet_from' | 'quiet_to'>, now: Date): boolean {
  const { quiet_from: from, quiet_to: to } = settings
  if (from === to) return false
  const h = localHour(now, settings.time_zone)
  return from < to ? h >= from && h < to : h >= from || h < to
}

export interface NoticePlan {
  /** The one notice to send now; empty = none. */
  batch: NoticeItem[]
  /** The memory with everything known by now, without the batch. */
  known: Record<string, string>
  /** The memory once the batch went out. */
  told: Record<string, string>
}

/** The memory with these keys as of today, and the ones that left Needs you not long ago. */
export function rememberKeys(keys: readonly string[], before: Record<string, string> | null, now: Date): Record<string, string> {
  const today = now.toISOString().slice(0, 10)
  const oldest = new Date(now.getTime() - FORGET_AFTER_DAYS * 86_400_000).toISOString().slice(0, 10)
  const inList = new Set(keys)
  const past = Object.entries(before ?? {})
    .filter(([key, day]) => day >= oldest && !inList.has(key))
    .sort((a, b) => b[1].localeCompare(a[1]))
  return Object.fromEntries([...keys.map((key): [string, string] => [key, today]), ...past].slice(0, MAX_TOLD))
}

export function planNotices(settings: NoticeSettings, items: readonly NoticeItem[], now: Date): NoticePlan {
  const before = settings.told
  const current: string[] = []
  const fresh: NoticeItem[] = []
  for (const item of items) {
    // The first look learns what is there. A kind that is switched off counts as told, so switching it on brings no old news.
    if (before === null || item.key in before || !settings[item.kind]) current.push(item.key)
    else fresh.push(item)
  }
  const known = rememberKeys(current, before, now)
  const quiet = isQuietHour(settings, now)
  const minutes = settings.last_sent_at ? (now.getTime() - Date.parse(settings.last_sent_at)) / 60_000 : Number.POSITIVE_INFINITY
  const urgent = fresh.filter((i) => i.urgent)
  const criticalNow = urgent.length > 0 && minutes >= MINUTES_BEFORE_A_CRITICAL
  let batch: NoticeItem[] = []
  if (quiet) batch = settings.critical_at_night && criticalNow ? urgent : []
  // A critical bug takes the rest along: the person looks at the phone once.
  else if (criticalNow || minutes >= HOURS_BETWEEN_NOTICES * 60) batch = [...urgent, ...fresh.filter((i) => !i.urgent)]
  batch = batch.slice(0, Math.max(0, MAX_TOLD - new Set(current).size))
  return { batch, known, told: batch.length > 0 ? rememberKeys([...current, ...batch.map((i) => i.key)], before, now) : known }
}

function count(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`
}

export interface NoticeText {
  title: string
  body: string
  /** A console path. */
  url: string
  /** A later notice with the same tag takes its place on the device. */
  tag: string
  /** The body is the bug's own line, not our count. */
  quotesBug: boolean
}

/** One bug: its line, and a tap opens it. Several: what they are, and a tap opens the list that holds them. */
export function noticeText(batch: readonly NoticeItem[]): NoticeText {
  const first = batch[0]!
  const project = (id: string) => `project=${encodeURIComponent(id)}`
  if (batch.length === 1) {
    const what =
      first.urgent ? 'Critical bug' : first.kind === 'serious' ? 'Serious bug' : first.kind === 'ready' ? 'A fix is ready' : first.failed ? 'A fix failed' : 'A bug needs your decision'
    return {
      title: first.app ? `${what} in ${first.app}` : what,
      body: first.title,
      url: `/reports/${encodeURIComponent(first.report_id)}?${project(first.project_id)}`,
      tag: `bug-${first.report_id}`,
      quotesBug: true,
    }
  }
  const of = (kind: NoticeKind) => batch.filter((i) => i.kind === kind && !i.urgent).length
  const critical = batch.filter((i) => i.urgent).length
  const parts = [
    critical ? count(critical, 'critical bug', 'critical bugs') : null,
    of('serious') ? count(of('serious'), 'serious bug', 'serious bugs') : null,
    of('ready') ? count(of('ready'), 'fix ready', 'fixes ready') : null,
    of('stuck') ? count(of('stuck'), 'fix stuck', 'fixes stuck') : null,
  ].filter(Boolean)
  const apps = new Map<string, { name: string; n: number }>()
  for (const i of batch) {
    const a = apps.get(i.project_id) ?? { name: i.app ?? 'An app', n: 0 }
    apps.set(i.project_id, { ...a, n: a.n + 1 })
  }
  const one = apps.size === 1
  return {
    title: one && first.app ? `${batch.length} things need you in ${first.app}` : `${batch.length} things need you`,
    body: one ? parts.join(', ') : `${parts.join(', ')}. ${[...apps.values()].sort((a, b) => b.n - a.n).map((a) => `${a.name} ${a.n}`).join(', ')}`,
    // One app: its Needs you. Several: Apps, which leads to each of them.
    url: one ? `/fixes?${project(first.project_id)}` : '/portfolio',
    tag: 'needs-you',
    quotesBug: false,
  }
}
