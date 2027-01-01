/**
 * FILE: packages/server/supabase/functions/_shared/needs-you-mail.ts
 * PURPOSE: Which bugs a person is mailed about, and the mail (ADR 0159, amended 2027-01-01). For people with
 *          no device for notices and no team channel: nothing else would tell them that a bug needs them.
 *          What counts as news is the rule of the phone notices (bug-notices.ts).
 *
 *            at most one mail in 24 hours, with everything that waits
 *            a bug waits about an hour first, so somebody who is at work in the console gets none
 *            a visit to the console since a bug needs them counts as seen
 *            each bug is mailed once
 *
 * Pure (no env, no db): vitest imports it directly.
 */
import { MAX_TOLD, noticeText, rememberKeys, type NoticeItem, type NoticeKind } from './bug-notices.ts'
import { oneLine } from './chat-text.ts'
import type { EmailDoc } from './email-layout.ts'

const MINUTE = 60_000
const BETWEEN_MAILS = 24 * 60 * MINUTE
/** Under an hour, so a bug of this hour is due in the next hourly round at the latest. */
const BEFORE_A_MAIL = 50 * MINUTE
/** The console stores a visit at most this late (auth.ts, last_active_at). */
const VISIT_STORED_LATE = 10 * MINUTE

export interface MailMemory {
  /** Key to the time since when it needs this person. */
  waiting: Record<string, string>
  /** Key to the day it was last in Needs you. Null = the first look. */
  told: Record<string, string> | null
  last_mail_at: string | null
}

export interface MailPlan {
  batch: NoticeItem[]
  /** nothing: no news. seen: they were in the console since. later: too soon after the bug or the last mail. */
  result: 'mail' | 'nothing' | 'seen' | 'later'
  /** The memory if no mail goes out. */
  before: Pick<MailMemory, 'waiting' | 'told'>
  /** The memory once the batch went out. */
  after: Pick<MailMemory, 'waiting' | 'told'>
}

/**
 * When the bug began to need them: when its fix ended, or when it was reported. The last round did not see it,
 * so it was not before that round. `lastRound` null = the first look, where any time in the past can be right.
 */
function needsThemSince(item: NoticeItem, lastRound: string | null, now: Date): string {
  const own = item.since ? Date.parse(item.since) : Number.NaN
  const at = Number.isFinite(own) ? own : now.getTime()
  return new Date(Math.min(now.getTime(), Math.max(at, lastRound ? Date.parse(lastRound) : at))).toISOString()
}

export function planMail(
  memory: MailMemory,
  items: readonly NoticeItem[],
  opts: { activeAt: string | null; lastRound: string | null; wants: Readonly<Record<NoticeKind, boolean>>; now: Date },
): MailPlan {
  const now = opts.now.getTime()
  const active = opts.activeAt ? Date.parse(opts.activeAt) + VISIT_STORED_LATE : Number.NEGATIVE_INFINITY
  const done: string[] = []
  const open: Array<{ item: NoticeItem; since: string }> = []
  let seen = false
  for (const item of items) {
    // A kind that is switched off counts as told, so switching it on brings no old news.
    if (memory.told?.[item.key] !== undefined || !opts.wants[item.kind]) {
      done.push(item.key)
      continue
    }
    const since = memory.waiting[item.key] ?? needsThemSince(item, opts.lastRound, opts.now)
    if (active >= Date.parse(since)) {
      seen = true
      done.push(item.key)
    } else open.push({ item, since })
  }
  // What finds no room in the memory is not mailed: it could not be remembered.
  const fits = open.slice(0, Math.max(0, MAX_TOLD - done.length))
  const before = { told: rememberKeys(done, memory.told, opts.now), waiting: Object.fromEntries(fits.map((o) => [o.item.key, o.since])) }
  const due = memory.last_mail_at === null || now - Date.parse(memory.last_mail_at) >= BETWEEN_MAILS
  if (!due || !fits.some((o) => now - Date.parse(o.since) >= BEFORE_A_MAIL)) {
    return { batch: [], result: fits.length > 0 ? 'later' : seen ? 'seen' : 'nothing', before, after: before }
  }
  const batch = [...fits.filter((o) => o.item.urgent), ...fits.filter((o) => !o.item.urgent)].map((o) => o.item)
  return { batch, result: 'mail', before, after: { told: rememberKeys([...done, ...batch.map((i) => i.key)], memory.told, opts.now), waiting: {} } }
}

const TITLE_CHARS = 140

/** A title may quote what a stranger typed: no address in it becomes a link in the mail. */
function plainTitle(title: string): string {
  const line = oneLine(title).replace(/(?:\b[a-z][a-z0-9+.-]*:\/\/|\bwww\.)\S+/gi, '(link)').replace(/\b[\w-]+(?:\.[\w-]+)*\.[a-z]{2,}\/\S*/gi, '(link)')
  return line.length > TITLE_CHARS ? `${line.slice(0, TITLE_CHARS - 1).trimEnd()}…` : line
}

export interface NeedsYouMail {
  subject: string
  doc: EmailDoc
  /** The mail quotes a line the AI wrote. */
  byAi: boolean
}

/** One bug: its title, when the AI wrote it. A title in the reporter's own words is not put in a mail. */
export function needsYouMail(batch: readonly NoticeItem[], links: { page: (path: string) => string; stop: string }): NeedsYouMail {
  const text = noticeText(batch)
  const byAi = text.quotesBug && batch[0]!.titleByAi
  const what = !text.quotesBug ? `${text.body}.` : byAi ? plainTitle(text.body) : 'Open the bug to read what was reported.'
  return {
    subject: oneLine(text.title),
    byAi,
    doc: {
      preheader: 'It waits for your decision in Mushi Mushi.',
      heading: oneLine(text.title),
      blocks: [
        { kind: 'p', text: what },
        { kind: 'button', label: batch.length === 1 ? 'Open the bug' : 'See what needs you', url: links.page(text.url) },
      ],
      footer: [
        'You get this mail because your apps have no phone notices and no team channel. It comes at most once a day.',
        { label: 'Stop these mails', url: links.stop },
      ],
    },
  }
}
