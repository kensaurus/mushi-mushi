/**
 * FILE: packages/server/supabase/functions/_shared/log-error.ts
 * PURPOSE: One short line of text for an unknown thrown value in a log.
 *
 * The kind is the error name, plus code or status when the value has one,
 * then the message. Newlines become spaces and the line is cut at 300
 * characters. Cleaning uses cleanText, the same path logger.ts uses, so a
 * key, a bearer token, an e-mail address or a signed query string is taken
 * out. Use this only in log lines, never in text shown to a person or stored.
 */

import { cleanText } from './clean-text.ts'

const MAX = 300

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' ? value as Record<string, unknown> : null
}

function textOf(value: unknown): string {
  if (typeof value === 'string') return value
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return ''
}

function kindOf(err: unknown): string {
  const rec = asRecord(err)
  const name = err instanceof Error
    ? err.name
    : rec && typeof rec.name === 'string' ? rec.name : ''
  const code = rec ? textOf(rec.code) : ''
  const status = rec && !code ? textOf(rec.status) : ''
  const mark = code || status
  if (name && mark) return `${name} ${mark}`
  return name || mark
}

function messageOf(err: unknown): string {
  if (typeof err === 'string') return err
  if (err instanceof Error) return err.message
  const rec = asRecord(err)
  if (rec && typeof rec.message === 'string') return rec.message
  try {
    return String(err)
  } catch {
    return 'unknown error'
  }
}

/** Short cleaned text of `err` for a log line. */
export function errorForLog(err: unknown): string {
  const kind = kindOf(err)
  const message = messageOf(err).replace(/\s+/g, ' ').trim()
  const raw = kind && message ? `${kind}: ${message}` : kind || message || 'unknown error'
  const cleaned = cleanText(raw).replace(/\s+/g, ' ').trim()
  return (cleaned || kind || 'unknown error').slice(0, MAX)
}
