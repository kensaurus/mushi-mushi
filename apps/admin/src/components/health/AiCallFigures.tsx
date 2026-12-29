/**
 * FILE: apps/admin/src/components/health/AiCallFigures.tsx
 * PURPOSE: The AI calls of the window: how many, in the heading (it is no news); then in one line, each
 *          number before its words, how many failed, how many the backup model answered, how long they took.
 */

import { TONE_INK } from '../signal/StatusGlyph'
import type { HealthStats } from './HealthStatsTypes'
import { BACKUP_LIMIT_PCT, backupModelOverLimit, ERROR_LIMIT_PCT } from './healthProblems'
import { seconds, type LlmHealth } from './llmHealth'

/** Strong colour only over the limit: under it nobody has to do anything. */
const ink = (pct: number, limit: number) => (pct > limit ? TONE_INK.danger : 'text-fg')

export function aiCallsTitle(totalCalls: number, window: string): string {
  return totalCalls === 0 ? `AI calls, last ${window}` : `${totalCalls.toLocaleString('en-US')} AI ${totalCalls === 1 ? 'call' : 'calls'} in the last ${window}`
}

export function AiCallFigures({ stats, llm }: { stats: Pick<HealthStats, 'totalCalls' | 'errorRatePct' | 'fallbackRatePct'>; llm: LlmHealth }) {
  if (stats.totalCalls === 0) return null
  const figures = [
    { key: 'failed', value: `${stats.errorRatePct}%`, words: `failed, limit ${ERROR_LIMIT_PCT}%`, ink: ink(stats.errorRatePct, ERROR_LIMIT_PCT) },
    { key: 'backup', value: `${stats.fallbackRatePct}%`, words: `by the backup model, limit ${BACKUP_LIMIT_PCT}%`, ink: backupModelOverLimit(stats) ? TONE_INK.danger : 'text-fg' },
    { key: 'time', value: seconds(llm.avgLatencyMs), words: `average, slowest 5% ${seconds(llm.p95LatencyMs ?? 0)}${llm.latencyExact === false ? ', newest calls only' : ''}`, ink: 'text-fg' },
  ]
  return (
    <ul className="flex flex-wrap items-baseline gap-x-5 gap-y-1 pb-3 text-sm text-fg-secondary" data-dav-anchor="health:decide" data-testid="health-llm-figures">
      {figures.map((f) => (
        <li key={f.key} data-figure={f.key} className="sm:whitespace-nowrap">
          <span className={`text-lg font-semibold tabular-nums ${f.ink}`}>{f.value}</span> {f.words}
        </li>
      ))}
    </ul>
  )
}
