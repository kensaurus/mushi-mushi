/**
 * FILE: apps/admin/src/components/integrations/AnswerMarks.tsx
 * PURPOSE: A service's last answers, one mark per check, oldest on the left. A column is an answer and its
 *          height is the time it took; a cross is a check that got none, a ring one that did not run, and an
 *          answer with a problem stands over a dot. So a service that is slow, one that is down and one
 *          nobody checked differ in shape, not only in colour.
 */

import { StatusMark } from '../signal/StatusMark'
import { consoleDate } from '../../lib/format'
import { formatMs } from '../cost/aiStagesView'
import type { HealthRow } from './types'

/** More turned a card's head into a wide striped bar (2026-10-06). */
const MOST = 14
/** The tallest column, in px; the slowest answer of the row fills it. */
const TALL = 14

type Status = HealthRow['status']
const WORD: Record<Status, string> = { ok: 'answered', degraded: 'answered with a problem', down: 'no answer', unknown: 'not checked' }
const ORDER: readonly Status[] = ['down', 'degraded', 'ok', 'unknown']

/**
 * The row in words: how many answered and how long the newest took.
 * @internal Exported for tests.
 */
export function answersInWords(rows: readonly Pick<HealthRow, 'status' | 'latency_ms'>[]): string {
  const counts = ORDER.map((s) => [rows.filter((r) => r.status === s).length, s] as const).filter(([n]) => n > 0)
  const newest = rows[0]
  const took = newest && (newest.status === 'ok' || newest.status === 'degraded') && newest.latency_ms != null ? `. The newest took ${formatMs(newest.latency_ms)}` : ''
  return `Last ${rows.length === 1 ? 'check' : `${rows.length} checks`}: ${counts.map(([n, s]) => `${n} ${WORD[s]}`).join(', ')}${took}`
}

export function AnswerMarks({ rows, time = false }: { /** Newest first, as the server sends them. */ rows: readonly HealthRow[]; /** Say how long the newest answer took. */ time?: boolean }) {
  const shown = rows.slice(0, MOST)
  if (shown.length === 0) return null
  const slowest = Math.max(1, ...shown.filter((r) => r.status === 'ok' || r.status === 'degraded').map((r) => r.latency_ms ?? 0))
  const newest = shown[0]!
  return (
    <span className="inline-flex min-w-0 items-center gap-2" data-testid="answer-marks">
      <span role="img" aria-label={answersInWords(shown)} className="inline-flex h-3.5 items-end gap-0.5">
        {[...shown].reverse().map((r) => {
          const title = `${consoleDate(r.checked_at, { time: true })}: ${WORD[r.status]}${r.latency_ms != null && r.status !== 'unknown' ? `, ${formatMs(r.latency_ms)}` : ''}`
          if (r.status === 'down' || r.status === 'unknown') {
            return (
              <span key={r.id} title={title} data-answer={r.status} className="self-center">
                <StatusMark status={r.status === 'down' ? 'failed' : 'idle'} size={10} />
              </span>
            )
          }
          const height = Math.max(3, Math.round(((r.latency_ms ?? 0) / slowest) * TALL))
          return r.status === 'ok' ? (
            <span key={r.id} title={title} data-answer="ok" className="w-1 rounded-xs bg-ok" style={{ height }} />
          ) : (
            <span key={r.id} title={title} data-answer="degraded" className="flex w-1 flex-col gap-0.5">
              <span className="rounded-xs bg-warn" style={{ height: Math.max(3, height - 6) }} />
              <span className="h-1 rounded-full bg-warn" />
            </span>
          )
        })}
      </span>
      {time && (newest.status === 'ok' || newest.status === 'degraded') && newest.latency_ms != null ? (
        <span aria-hidden="true" className="whitespace-nowrap text-xs tabular-nums text-fg-secondary">{formatMs(newest.latency_ms)}</span>
      ) : null}
    </span>
  )
}
