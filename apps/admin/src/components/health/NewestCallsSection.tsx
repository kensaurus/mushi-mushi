/**
 * FILE: apps/admin/src/components/health/NewestCallsSection.tsx
 * PURPOSE: Mushi Mushi health → Recent traces: a test call to each AI provider, then the newest AI calls,
 *          grouped by what they share, each with its report and its trace.
 */

import { Link } from 'react-router-dom'
import { langfuseTraceUrl } from '../../lib/env'
import { consoleDate } from '../../lib/format'
import { taskName } from '../../lib/llmOperations'
import { HeroPulseHealth, HeroSearch } from '../illustrations/HeroIllustrations'
import { ResponsiveTable } from '../ResponsiveTable'
import { StatusGlyph, TONE_INK } from '../signal/StatusGlyph'
import { Badge, Btn, EmptyState, FilterSelect, Section } from '../ui'
import { seconds, type LlmRecent } from './llmHealth'
import { groupRecentCalls } from './recentCalls'
import { PROVIDER_NAME, PROVIDERS, type ProviderTests } from './useProviderTests'

const RECENT_FILTER_OPTIONS = ['', 'errors', 'fallbacks']

/** What a test call found, in words. */
const PROBE_WORD: Record<string, string> = { ok: 'Works', degraded: 'Slow', down: 'No answer' }

export function NewestCallsSection({ recent, recentFilter, fnFilter, onRecentFilter, probes, canTest }: {
  recent: readonly LlmRecent[]
  recentFilter: string
  fnFilter: string
  onRecentFilter: (value: string) => void
  probes: ProviderTests
  canTest: boolean
}) {
  const rows = recent.filter(
    (r) => (recentFilter !== 'errors' || r.status !== 'success') && (recentFilter !== 'fallbacks' || r.fallback_used) && (!fnFilter || r.function_name === fnFilter),
  )
  return (
    <>
      {/* Round 3: the how-it-works sentence once, not under each "not probed" row. */}
      <Section title="Test the AI providers">
        <p className="mb-1 text-sm text-fg-secondary">One tiny call to each provider, stopped after 5 seconds.</p>
        <ul className="divide-y divide-rule-subtle" data-dav-anchor="health:act" data-testid="health-probes">
          {PROVIDERS.map((kind) => {
            const r = probes.results[kind]
            const tone = r?.status === 'ok' ? 'ok' : r?.status === 'degraded' ? 'warn' : r?.status === 'down' ? 'danger' : 'off'
            return (
              <li key={kind} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 py-2">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-medium text-fg">{PROVIDER_NAME[kind]}</span>
                    <span className={`inline-flex items-center gap-1 text-sm font-semibold ${TONE_INK[tone]}`}>
                      <StatusGlyph tone={tone} />
                      {PROBE_WORD[r?.status ?? ''] ?? r?.status ?? 'Not tested yet'}
                    </span>
                  </div>
                  {r && (
                    <p className="text-sm text-fg-secondary">
                      {`${seconds(r.latencyMs)} · tested ${consoleDate(r.at, { time: true })}${r.detail ? ` · ${r.detail.slice(0, 120)}` : ''}`}
                    </p>
                  )}
                </div>
                {canTest && (
                  <Btn kind="run" size="sm" variant="ghost" onClick={() => void probes.test(kind)} loading={probes.testing === kind}>
                    Test now
                  </Btn>
                )}
              </li>
            )
          })}
        </ul>
      </Section>

      <Section
        title={fnFilter ? `Newest AI calls · ${taskName(fnFilter)}` : 'Newest AI calls'}
        action={
          <FilterSelect
            label="calls"
            value={recentFilter}
            options={RECENT_FILTER_OPTIONS}
            optionLabel={(o) => (o === 'errors' ? 'Errors only' : o === 'fallbacks' ? 'Backup model only' : o)}
            onChange={(e) => onRecentFilter(e.currentTarget.value)}
          />
        }
      >
        {rows.length === 0 ? (
          <EmptyState
            icon={recentFilter || fnFilter ? <HeroSearch accent="text-fg-faint" /> : <HeroPulseHealth />}
            title={recentFilter || fnFilter ? 'No calls match these filters' : 'No recent calls'}
            description={recentFilter || fnFilter
              ? 'Try clearing filters or widening the time window.'
              : 'Once Mushi Mushi processes a report, every model call lands here with the full trace one click away in Langfuse.'}
          />
        ) : (
          // Grouped by what the calls share, named once in full; one header row (round 3).
          <ResponsiveTable className="panel-bleed min-w-0 px-4" ariaLabel="Newest AI calls">
            <table className="w-full text-sm" data-testid="health-recent-calls">
              <caption className="sr-only">AI calls, newest first, grouped by task and model</caption>
              <thead>
                <tr className="text-left text-fg-muted">
                  <th scope="col" className="py-1 pr-3 font-medium">Time</th>
                  <th scope="col" className="py-1 pr-3 text-right font-medium">Time taken</th>
                  <th scope="col" className="py-1 pr-3 text-right font-medium">Tokens</th>
                  <th scope="col" className="py-1 font-medium">
                    <span className="sr-only">Links</span>
                  </th>
                </tr>
              </thead>
              {groupRecentCalls(rows).map((g) => (
                <tbody key={g.key} className="border-t border-edge-subtle">
                  <tr>
                    <th scope="rowgroup" colSpan={4} className="pt-2 pb-1 text-left font-normal">
                      <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                        <span className="font-semibold text-fg" title={g.fn}>{taskName(g.fn)}</span>
                        <code className="break-all text-xs text-fg-secondary">{g.model}</code>
                        {g.fallback && <Badge tone="warn">backup model</Badge>}
                        {g.status !== 'success' && <Badge tone="danger">{g.status}</Badge>}
                        {g.keySource && <Badge tone="info">{g.keySource}</Badge>}
                        <span className="text-fg-muted tabular-nums">
                          {g.rows.length} {g.rows.length === 1 ? 'call' : 'calls'}
                        </span>
                      </span>
                    </th>
                  </tr>
                  {g.rows.map((r, i) => {
                    const traceUrl = langfuseTraceUrl(r.langfuse_trace_id)
                    const tokens = (r.input_tokens ?? 0) + (r.output_tokens ?? 0)
                    return (
                      <tr key={`${r.created_at}-${i}`} className="hover:bg-surface-hover">
                        <td className="py-0.5 pr-3 text-fg-secondary tabular-nums whitespace-nowrap">{consoleDate(r.created_at, { time: true })}</td>
                        <td className="py-0.5 pr-3 text-right text-fg tabular-nums">{r.latency_ms != null ? seconds(r.latency_ms) : ''}</td>
                        <td className="py-0.5 pr-3 text-right text-fg tabular-nums">{tokens > 0 ? tokens.toLocaleString() : ''}</td>
                        <td className="py-0.5 whitespace-nowrap">
                          <span className="flex items-center gap-3">
                            {r.report_id && (
                              <Link to={`/reports/${r.report_id}`} className="text-accent-foreground hover:text-accent underline underline-offset-2 motion-safe:transition-opacity" title="Open report">
                                report
                              </Link>
                            )}
                            {traceUrl && (
                              <a
                                href={traceUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="text-accent-foreground hover:text-accent underline underline-offset-2 motion-safe:transition-opacity"
                                title="Open Langfuse trace"
                              >
                                trace ↗
                              </a>
                            )}
                          </span>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              ))}
            </table>
          </ResponsiveTable>
        )}
      </Section>
    </>
  )
}
