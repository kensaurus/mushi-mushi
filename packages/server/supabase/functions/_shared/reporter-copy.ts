/**
 * FILE: _shared/reporter-copy.ts
 * PURPOSE: What a reporter is shown about their own report, rendered on the
 *          server from fixed templates (Plan 018 §2.2, §2.3, §3 copy rule).
 *
 * OVERVIEW:
 * - Pipeline events render from the template for their kind, never from the
 *   stored `payload.message`: the 18 historic `classified` rows still say
 *   "classified as bug/high" in their payload, and old SDKs show it verbatim.
 * - The English strings here mirror `@mushi-mushi/core/reporter-ui` (the SDKs
 *   localise from `kind`); packages/server/src/__tests__/reporter-copy.test.ts
 *   pins them to core's `en` table so the two can not drift.
 * - Only the developer's own words (replies, questions) pass through verbatim.
 * - Pure module: no Deno globals, no I/O, safe to import from deno test.
 */

import { wordsForReporter } from './report-limits.ts'

export type ReporterTimelineKind =
  | 'received'
  | 'reviewing'
  | 'duplicate_linked'
  | 'info_requested'
  | 'comment'
  | 'reporter_comment'
  | 'fix_started'
  | 'merged'
  | 'fixed'
  | 'released'
  | 'verified'
  | 'reopened'
  | 'closed'

/** English copy; pinned to core's `en` table by a test. */
export const REPORTER_COPY_EN = {
  timeline: {
    received: 'You reported this',
    reviewing: 'The developer is looking into it',
    duplicate_linked: "Same as an existing report — we'll update you there",
    info_requested: 'The developer asked: {text}',
    reporter_comment: 'You',
    fix_started: 'A fix is in progress',
    // ADR 0131 N4: `merged` is the merge; `fixed` comes once it is in the app (fixed_live), 7 days
    // on (fixed_unproven), or when a person marked it done (fixed). Never "Fixed": only the
    // reporter's "it works" confirms it (ADR 0139, D14). The notices send the same words.
    merged: "Fix merged — we'll tell you once it's in the app",
    fixed: 'The developer made a fix for your report. Does it work for you now?',
    fixed_live: 'A fix is now in the app — does it work for you?',
    fixed_unproven: 'A fix for your report was merged 7 days ago. Tap to tell us if it works for you.',
    released: 'Shipped in v{version} — update to get it',
    verified: "You confirmed it's fixed",
    reopened: 'Reopened',
  },
  closedReason: {
    duplicate: "Same as an earlier report — we'll update you there.",
    not_reproducible: "We couldn't reproduce it. Reply if it happens again.",
    wont_fix: 'We decided not to change this.',
    working_as_intended: 'This is expected behaviour.',
    // The 30-day expiry (stuck-causes.ts); told since 2026-12-09 (close-notice.ts).
    expired_no_progress: "We couldn't get to it for now and closed it. Reply if it still happens.",
    none: 'Closed.',
  },
  ui: {
    developerReplied: 'Developer replied: “{text}”',
  },
} as const

const PREVIEW_MAX = 140

function fill(template: string, params: Record<string, string | null | undefined>): string {
  return template.replace(/\{(\w+)\}/g, (_, k: string) => params[k] ?? '')
}

function clip(text: string, max = PREVIEW_MAX): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat
}

/** Closed-reason copy; spam and unknown reasons read as plain "Closed." */
export function closedReasonText(reason: string | null | undefined): string {
  const table = REPORTER_COPY_EN.closedReason as Record<string, string>
  return reason && reason !== 'spam' && table[reason] ? table[reason] : table.none
}

/**
 * The timeline kind a stored notification type renders as, or null when the
 * type is not part of the reporter's thread (points, reply rows — the reply
 * itself comes from report_comments).
 */
export function timelineKindForNotification(type: string): ReporterTimelineKind | null {
  switch (type) {
    case 'classified':
    case 'reviewing':
      return 'reviewing'
    case 'confirmed':
    case 'fix_started':
      return 'fix_started'
    case 'merged':
      return 'merged'
    case 'fixed':
      return 'fixed'
    case 'released':
      return 'released'
    case 'verified':
      return 'verified'
    case 'reopened':
      return 'reopened'
    case 'dismissed':
    case 'closed':
      return 'closed'
    case 'duplicate_linked':
      return 'duplicate_linked'
    default:
      return null
  }
}

/**
 * Sent by itself right after a report: "we are looking at it", points, "linked to a known report".
 * They stay in the report's history but never count as unread. The widget shows one notice a day,
 * and these used it up before a person's answer came (seen live 2026-12-29).
 */
const NOT_NEWS = new Set(['classified', 'reviewing', 'points_awarded', 'duplicate_linked'])

/** `byReporter`: they did it themselves ("it works", "not yet"). Someone else reopening their report is news. */
export function isReporterNews(row: { notification_type: string; payload?: Record<string, unknown> | null }): boolean {
  return !NOT_NEWS.has(row.notification_type) && row.payload?.byReporter !== true
}

const WORKS = { en: 'Yes, it works.', ja: 'はい、直りました。', th: 'ใช่ ใช้ได้แล้ว', es: 'Sí, ya funciona.', zh: '是的，已经好了。' }
const OTHER_PROBLEM = { en: 'I meant a different problem.', ja: '別の問題のことです。', th: 'ฉันหมายถึงปัญหาอื่น', es: 'Me refería a otro problema.', zh: '我说的是另一个问题。' }
/** An answer given with one press is stored as "[confirms]"; people read a sentence. */
const ANSWER_WORDS: Record<string, Record<string, string>> = {
  confirms: WORKS,
  already_fixed: WORKS,
  not_fixed: { en: 'Not yet.', ja: 'まだ直っていません。', th: 'ยังไม่หาย', es: 'Todavía no.', zh: '还没有好。' },
  wrong_target: OTHER_PROBLEM,
  agent_fixed_wrong_thing: OTHER_PROBLEM,
  noise: { en: 'This is not a bug.', ja: '不具合ではありません。', th: 'นี่ไม่ใช่ข้อผิดพลาด', es: 'Esto no es un error.', zh: '这不是问题。' },
}

/** A comment's text as a person reads it, a one-press answer in the language of the reporter's device. */
export function commentWords(body: string, environment?: unknown): string {
  const code = /^\[(\w+)\]$/.exec(body)?.[1] ?? ''
  if (!Object.hasOwn(ANSWER_WORDS, code)) return body
  const words = ANSWER_WORDS[code]
  const language = (environment as { language?: unknown } | null | undefined)?.language
  return (typeof language === 'string' && words[language.slice(0, 2).toLowerCase()]) || words.en
}

/** Render one event. `text` is the developer's verbatim words where the kind carries them. */
export function renderReporterEventText(
  kind: ReporterTimelineKind,
  params: { text?: string | null; version?: string | null; closedReason?: string | null; fixReason?: string | null } = {},
): string {
  if (kind === 'fixed' && params.fixReason === 'live') return REPORTER_COPY_EN.timeline.fixed_live
  if (kind === 'fixed' && params.fixReason === 'unproven') return REPORTER_COPY_EN.timeline.fixed_unproven
  if (kind === 'comment') return params.text ?? ''
  if (kind === 'reporter_comment') return params.text ?? REPORTER_COPY_EN.timeline.reporter_comment
  if (kind === 'closed') return closedReasonText(params.closedReason)
  if (kind === 'released' && !params.version) return 'Shipped — update to get it'
  return fill(REPORTER_COPY_EN.timeline[kind], { text: params.text ?? '', version: params.version ?? '' })
}

/** Notification row as the reporter routes read it. */
export interface ReporterNotificationRow {
  id: string
  report_id?: string | null
  notification_type: string
  payload: Record<string, unknown> | null
  read_at?: string | null
  created_at: string
  body_override?: string | null
}

/**
 * The payload an SDK may show for a notification: internal labels dropped,
 * pipeline text re-rendered from the template, developer words verbatim.
 * Applied on every read, so rows written before Plan 018 are covered too.
 */
export function reporterSafePayload(row: ReporterNotificationRow): Record<string, unknown> {
  const p = row.payload ?? {}
  const reportId = typeof p.reportId === 'string' ? p.reportId : (row.report_id ?? null)
  const version = typeof p.version === 'string' ? p.version : null
  const closedReason = typeof p.closedReason === 'string' ? p.closedReason : null
  // Why a `fixed` notice went (reporter-fix-notice.ts): picks the words, never "fixed".
  const fixReason = p.fixReason === 'live' || p.fixReason === 'unproven' ? p.fixReason : null
  const verbatim = typeof p.message === 'string' ? p.message : ''
  const kind = timelineKindForNotification(row.notification_type)
  let message: string
  if (row.body_override) message = row.body_override
  // The project's own wording (reporter_templates), resolved when the row was
  // written. Only rows the server flagged pass through; legacy payloads still
  // re-render from the fixed template.
  else if (p.templated === true && verbatim) message = verbatim
  else if (row.notification_type === 'comment_reply' || row.notification_type === 'info_requested') message = verbatim
  else if (row.notification_type === 'points_awarded') message = verbatim
  else if (kind) message = renderReporterEventText(kind, { version, closedReason, fixReason })
  else message = 'Your report has been updated'
  const safe: Record<string, unknown> = { reportId, message }
  if (version) safe.version = version
  if (closedReason) safe.closedReason = closedReason
  if (fixReason) safe.fixReason = fixReason
  if (typeof p.points === 'number') safe.points = p.points
  if (typeof p.commentId === 'number' || typeof p.commentId === 'string') safe.commentId = p.commentId
  if (row.body_override || (p.templated === true && verbatim)) safe.custom = true
  return safe
}

/** One-line list preview of the latest event ("Developer replied: “…”", "Fixed in v1.4"). */
export function reporterEventPreview(row: ReporterNotificationRow): string {
  const safe = reporterSafePayload(row)
  const message = typeof safe.message === 'string' ? safe.message : ''
  if (row.notification_type === 'comment_reply') {
    return fill(REPORTER_COPY_EN.ui.developerReplied, { text: clip(message, 80) })
  }
  return clip(message)
}

/** Bucketed duplicate count: never a raw number (Plan 018 §2.1). */
export function groupBucket(reportCount: number | null | undefined): 'none' | 'few' | 'many' {
  const n = typeof reportCount === 'number' ? reportCount : 0
  if (n >= 10) return 'many'
  if (n >= 2) return 'few'
  return 'none'
}

type TitleSource = { title?: string | null; summary?: string | null; description?: string | null; environment?: unknown }

/** Text an app filed by itself ("TypeError: …", "[feedback-pulse] vote: …"), not a person's sentence. */
const FILED_BY_CODE = /^\[|^[\w. ]*(?:Error|Exception|failure)\b/

/** The first line of what the reporter wrote, or '' when there is none or code wrote it. */
function ownWords(report: TitleSource): string {
  const line = wordsForReporter(report.description, report.environment).trim().split('\n')[0].trim()
  return FILED_BY_CODE.test(line) ? '' : line
}

/**
 * The title a reporter sees: their own words, so they recognise the report and
 * read it in their own language. The classifier's summary is technical and in
 * English; it stands in only for text that code filed.
 */
export function reporterTitle(report: TitleSource): string {
  return clip(ownWords(report) || report.summary?.trim() || report.title?.trim() || report.description?.trim().split('\n')[0] || '', 120)
}

/**
 * True when reporterTitle picked a model-written field (the classifier's
 * summary or title) rather than the reporter's own words. A reporter who
 * sees it is told an AI wrote it (EU AI Act Art. 50(2)).
 */
export function reporterTitleByAi(report: TitleSource): boolean {
  return !ownWords(report) && Boolean(report.summary?.trim() || report.title?.trim())
}

/** Page path from the captured environment (no query string, no host). */
export function reporterPagePath(environment: unknown): string | null {
  const env = (environment ?? {}) as Record<string, unknown>
  const raw = typeof env.url === 'string' ? env.url : typeof env.pageUrl === 'string' ? env.pageUrl : null
  if (!raw) return null
  try {
    return new URL(raw).pathname || '/'
  } catch {
    return raw.startsWith('/') ? raw.split('?')[0] : null
  }
}

export interface ReporterCommentRow {
  id: number | string
  author_kind: 'admin' | 'reporter' | string
  body: string
  created_at: string
}

export interface ReporterTimelineItem {
  kind: ReporterTimelineKind
  at: string
  /** Rendered English text; SDKs re-render pipeline kinds in the reporter's locale. */
  text: string
  /** Verbatim words for comment / info_requested / reporter_comment. */
  body?: string
  version?: string
  closed_reason?: string
  /** For `fixed`: 'live' or 'unproven'; SDKs pick the matching words. */
  fix_reason?: string
  comment_id?: number | string
  /** `text` was written by the developer (Outbox edit) or the project (template): show it as is. */
  custom?: boolean
}

/**
 * Merge the reporter-visible notifications (status 'sent') and comments into
 * one chronological thread. Reply notifications are dropped in favour of the
 * comment itself; a comment that was posted as a question renders as
 * `info_requested`.
 */
export function buildReporterTimeline(input: {
  reportCreatedAt: string
  notifications: ReporterNotificationRow[]
  comments: ReporterCommentRow[]
}): ReporterTimelineItem[] {
  const questionCommentIds = new Set<string>()
  for (const n of input.notifications) {
    const cid = n.payload?.commentId
    if (n.notification_type === 'info_requested' && (typeof cid === 'number' || typeof cid === 'string')) {
      questionCommentIds.add(String(cid))
    }
  }

  const items: ReporterTimelineItem[] = [
    { kind: 'received', at: input.reportCreatedAt, text: renderReporterEventText('received') },
  ]
  for (const n of input.notifications) {
    const kind = timelineKindForNotification(n.notification_type)
    if (!kind) continue
    const safe = reporterSafePayload(n)
    const version = typeof safe.version === 'string' ? safe.version : undefined
    const closed = typeof safe.closedReason === 'string' ? safe.closedReason : undefined
    const fixReason = typeof safe.fixReason === 'string' ? safe.fixReason : undefined
    items.push({
      kind,
      at: n.created_at,
      text: safe.custom ? (safe.message as string) : renderReporterEventText(kind, { version, closedReason: closed, fixReason }),
      // Developer- or project-written text: SDKs show `text` as is instead of
      // re-rendering the kind in the reporter's locale.
      ...(safe.custom ? { custom: true } : {}),
      ...(version ? { version } : {}),
      ...(closed ? { closed_reason: closed } : {}),
      ...(fixReason ? { fix_reason: fixReason } : {}),
    })
  }
  for (const c of input.comments) {
    if (c.author_kind === 'reporter') {
      items.push({ kind: 'reporter_comment', at: c.created_at, text: c.body, body: c.body, comment_id: c.id })
    } else if (questionCommentIds.has(String(c.id))) {
      items.push({
        kind: 'info_requested',
        at: c.created_at,
        text: renderReporterEventText('info_requested', { text: c.body }),
        body: c.body,
        comment_id: c.id,
      })
    } else {
      items.push({ kind: 'comment', at: c.created_at, text: c.body, body: c.body, comment_id: c.id })
    }
  }
  return items.sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
}
