/**
 * FILE: packages/server/supabase/functions/_shared/report-limits.ts
 * PURPOSE: How much of each text a report's sender gives is stored. A longer
 *          text is cut, never a reason to refuse the report.
 *
 * The numbers are what the SDKs send at most, with room: 500 characters of a
 * console message, 8 KB of a stack, 200 characters of a request's path, 16,000
 * characters of an app's own diagnostics (packages/core/src/diagnostics.ts).
 * The longest text any app sent in 60 days (2026-12-23): message 1,001, stack
 * 7,503, address 256, request error 146, metadata 7,172.
 */
import { scrubCode } from './pii-scrubber.ts'
import { cutLabel } from './schemas.ts'

export const REPORT_LIMITS = {
  message: 2_000,
  stack: 8_192,
  /** A page or request address. */
  address: 2_048,
  requestError: 2_000,
  /** A report from Sentry; the SDKs' own description is refused past 5,000. */
  description: 10_000,
  intent: 2_000,
  /** One text in `environment`, the picked element, a timeline or breadcrumb entry, or the Sentry context. */
  field: 2_048,
  /** One text in the host's own metadata. */
  metadata: 16_000,
} as const

/** What a report says when a person sent a picture and wrote nothing. Two of them have nothing in common. */
export const PICTURE_ONLY = 'A picture, sent without any words.'
const PICTURE_ONLY_IN: Record<string, string> = {
  ja: '画像のみ（文章なし）',
  th: 'รูปภาพ ส่งมาโดยไม่มีข้อความ',
  es: 'Una imagen, enviada sin texto.',
  zh: '一张图片，没有附文字。',
}

/**
 * A report's text as its reporter reads it: without the note an older server
 * put behind a short one, and our own words in the language of their device.
 */
export function wordsForReporter(description: string | null | undefined, environment?: unknown): string {
  const text = (description ?? '').replace(/ — SDK自動記録\s*$/, '')
  if (text !== PICTURE_ONLY) return text
  const language = (environment as { language?: unknown } | null | undefined)?.language
  return (typeof language === 'string' && PICTURE_ONLY_IN[language.slice(0, 2).toLowerCase()]) || PICTURE_ONLY
}

/** Deeper than any real report; a value past it is left out. */
const MAX_DEPTH = 8

/**
 * The start of `text`, at most `max` characters. Keys, tokens and email
 * addresses are taken out of a longer text first: half of one would no longer
 * be recognised.
 */
export function cutText(text: string, max: number): string {
  return text.length <= max ? text : cutLabel(scrubCode(text), max)
}

/** `value` with every text in it kept to `max` characters. */
export function cutTexts<T>(value: T, max: number): T {
  const walk = (v: unknown, depth: number): unknown => {
    if (typeof v === 'string') return cutText(v, max)
    if (v === null || typeof v !== 'object') return v
    if (depth >= MAX_DEPTH) return undefined
    if (Array.isArray(v)) return v.map((x) => walk(x, depth + 1))
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x, depth + 1)]))
  }
  return walk(value, 0) as T
}
