/**
 * FILE: apps/admin/src/components/home/VoiceBar.tsx
 * PURPOSE: Home's "whose voice" bar (owner's North Star UI spec, 2026-12-14, §3.6 item 2, §1.4):
 *          the last 30 days' reports split by who wrote them (your users, your team, paid testers,
 *          agents, machines and checks), each part a link to the Bugs list it counts, and one line when
 *          your users wrote under 10% of them. Counts and words: lib/reporterVoice.ts.
 *
 *          Six reads of the Bugs list's own total (one row each): one per writer and the
 *          unfiltered one, so a part and its list never disagree.
 */

import { Link } from 'react-router-dom'
import { Section } from '../ui'
import { InfoHint } from '../ui/fields'
import { usePageData } from '../../lib/usePageData'
import { consoleDate } from '../../lib/format'
import { VOICE_WINDOW_DAYS, voiceListQuery, voiceModel, type VoiceKind, type VoiceModel } from '../../lib/reporterVoice'

type ListTotal = { total?: number }

/**
 * One part's fill and legend mark, from the design tokens. Each mark has its own shape so the split
 * reads without colour (components/charts/StackedShareBar's rule).
 */
const PART_STYLE: Record<VoiceKind, { fill: string; ink: string; glyph: string }> = {
  end_user: { fill: 'bg-brand', ink: 'text-brand', glyph: '●' },
  operator: { fill: 'bg-info', ink: 'text-info', glyph: '■' },
  // Paid testers (owner's console audit, 2026-12-16): magenta, the one hue no other part or status uses.
  tester: { fill: 'bg-act-run', ink: 'text-act-run', glyph: '★' },
  agent: { fill: 'bg-st-waiting', ink: 'text-st-waiting', glyph: '▲' },
  machine: { fill: 'bg-st-idle', ink: 'text-st-idle', glyph: '◆' },
}

const listPath = (kind: VoiceKind | null) => `/v1/admin/reports?${voiceListQuery(kind)}&limit=1`

function useListTotal(kind: VoiceKind | null): { total: number | null; failed: boolean; at: string | null } {
  const q = usePageData<ListTotal>(listPath(kind))
  const total = typeof q.data?.total === 'number' ? q.data.total : null
  // An answer without a total is no count: never drawn as 0.
  return { total, failed: Boolean(q.error) || (q.data != null && total == null), at: q.lastFetchedAt }
}

export function VoiceBar() {
  // One read per writer, in VOICE_KINDS order, then the unfiltered total.
  const users = useListTotal('end_user')
  const team = useListTotal('operator')
  const testers = useListTotal('tester')
  const agents = useListTotal('agent')
  const machines = useListTotal('machine')
  const all = useListTotal(null)
  const reads = [users, team, testers, agents, machines, all]
  if (reads.some((r) => r.failed)) return <VoiceBarView model={null} failed />
  const model = voiceModel({ end_user: users.total, operator: team.total, tester: testers.total, agent: agents.total, machine: machines.total, all: all.total })
  // Not answered yet: nothing, rather than a bar that grows part by part.
  if (!model) return null
  // When the counts were read (G3): the oldest of the six, so the line never claims a newer count.
  const countedAt = reads.map((r) => r.at).filter((t): t is string => !!t).sort()[0] ?? null
  return <VoiceBarView model={model} countedAt={countedAt} />
}

/** @internal Exported for tests: the bar for a given model. */
export function VoiceBarView({ model, failed = false, countedAt = null }: { model: VoiceModel | null; failed?: boolean; countedAt?: string | null }) {
  return (
    <Section title={`Whose voice, last ${VOICE_WINDOW_DAYS} days`} id="home-voice">
      <div data-testid="home-voice">
        {failed || !model ? (
          <p className="text-sm text-fg-secondary">Could not count who wrote the reports just now. Home tries again on its next refresh.</p>
        ) : model.total === 0 ? (
          <p className="text-sm text-fg-secondary" data-testid="home-voice-empty">
            No reports from anyone in the last {VOICE_WINDOW_DAYS} days.
          </p>
        ) : (
          <>
            {/* Round 2 of the text walls (owner, 2026-12-15): a count and a time, the rest in the (i). */}
            <p className="mb-1.5 flex items-center gap-1 text-2xs tabular-nums text-fg-secondary" data-testid="home-voice-caption">
              {model.total.toLocaleString('en-US')} reports{countedAt ? ` · ${consoleDate(countedAt, { time: true })}` : ''}
              <InfoHint content="Counted as the Bugs list counts them, test reports left out. Numbers counted from reports count your users only; the rest count all activity in this app." />
            </p>
            <div
              role="img"
              aria-label={`Reports by who wrote them: ${model.parts.map((p) => `${p.label} ${p.count}`).join(', ')}`}
              className="flex h-2.5 w-full overflow-hidden rounded-sm bg-surface-raised"
              data-testid="home-voice-bar"
            >
              {model.parts
                .filter((p) => p.count > 0)
                .map((p) => (
                  <span key={p.kind} className={`h-full min-w-1 ${PART_STYLE[p.kind].fill}`} style={{ width: `${(p.share * 100).toFixed(2)}%` }} data-segment={p.kind} />
                ))}
            </div>
            <ul className="mt-1.5 flex flex-wrap gap-x-5 gap-y-1 text-xs" data-testid="home-voice-legend">
              {model.parts.map((p) => (
                <li key={p.kind} className="flex items-center gap-1.5" data-kind={p.kind}>
                  <span aria-hidden className={`leading-none ${PART_STYLE[p.kind].ink}`}>
                    {PART_STYLE[p.kind].glyph}
                  </span>
                  <Link to={p.href} className="inline-flex min-h-6 items-center gap-1 text-sm text-fg hover:underline max-sm:min-h-10">
                    {p.label} <span className="font-semibold tabular-nums">{p.count.toLocaleString('en-US')}</span>
                  </Link>
                  <span className="text-2xs text-fg-secondary">{p.how}</span>
                </li>
              ))}
            </ul>
            {model.unknown > 0 ? (
              <p className="mt-1 text-sm text-fg-secondary" data-testid="home-voice-unknown">
                {model.unknown} more with no writer recorded.
              </p>
            ) : null}
            {model.note ? (
              // The bar and its legend already show it; the sentence is read to screen readers only.
              <p className="sr-only" data-testid="home-voice-note">
                {model.note}
              </p>
            ) : null}
          </>
        )}
      </div>
    </Section>
  )
}
