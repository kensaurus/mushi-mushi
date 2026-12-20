/**
 * FILE: apps/admin/src/components/home/VoiceBar.tsx
 * PURPOSE: Home's third tile, "whose voice" (owner's North Star UI spec, 2026-12-14, §3.6 item 2, §1.4):
 *          the last 30 days' reports split by who wrote them (your users, your team, paid testers,
 *          agents, machines and checks), each part a link to the Bugs list it counts, and one line when
 *          your users wrote under 10% of them. Counts and words: lib/reporterVoice.ts.
 *
 *          Six reads of the Bugs list's own total (one row each): one per writer and the
 *          unfiltered one, so a part and its list never disagree.
 */

import { KpiTile, KpiTilePlaceholder } from '../ui'
import { StackedShareBar } from '../charts/StackedShareBar'
import { StatusGlyph } from '../signal/StatusGlyph'
import { usePageData } from '../../lib/usePageData'
import { consoleDate } from '../../lib/format'
import { VOICE_WINDOW_DAYS, voiceListQuery, voiceModel, type VoiceKind, type VoiceModel } from '../../lib/reporterVoice'

type ListTotal = { total?: number }

/**
 * One part's fill and legend mark, from the design tokens. Each mark has its own shape so the split
 * reads without colour (components/charts/StackedShareBar's rule).
 */
const PART_STYLE: Record<VoiceKind, { barClass: string; textClass: string; glyph: string }> = {
  end_user: { barClass: 'bg-brand', textClass: 'text-brand', glyph: '●' },
  operator: { barClass: 'bg-info', textClass: 'text-info', glyph: '■' },
  // Paid testers (owner's console audit, 2026-12-16): magenta, the one hue no other part or status uses.
  tester: { barClass: 'bg-act-run', textClass: 'text-act-run', glyph: '★' },
  // Not a person's voice: two greys, so the people stand out.
  agent: { barClass: 'bg-part-grey-2', textClass: 'text-part-grey-2', glyph: '▲' },
  machine: { barClass: 'bg-part-grey-3', textClass: 'text-part-grey-3', glyph: '◆' },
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
  // Not answered yet: the tile's space, rather than a bar that grows part by part.
  if (!model) return <KpiTilePlaceholder label={LABEL} />
  // When the counts were read (G3): the oldest of the six, so the line never claims a newer count.
  const countedAt = reads.map((r) => r.at).filter((t): t is string => !!t).sort()[0] ?? null
  return <VoiceBarView model={model} countedAt={countedAt} />
}

const LABEL = 'Heard from your users'

/** @internal Exported for tests: the tile for a given model. */
export function VoiceBarView({ model, failed = false, countedAt = null }: { model: VoiceModel | null; failed?: boolean; countedAt?: string | null }) {
  if (failed || !model) return <KpiTile mark={<StatusGlyph tone="off" />} label={LABEL} value={null} unread="Could not be counted just now." data-testid="home-voice" />
  const users = model.parts.find((p) => p.kind === 'end_user')
  const heard = users?.count ?? 0
  return (
    <KpiTile
      mark={<StatusGlyph tone={heard > 0 ? 'ok' : 'off'} />}
      label={LABEL}
      help={`Counted as the Bugs list counts them, test reports left out${countedAt ? `, ${consoleDate(countedAt, { time: true })}` : ''}. Numbers counted from reports count your users only; the rest count all activity in this app.`}
      value={heard.toLocaleString('en-US')}
      unit={model.total === 0 ? `No reports from anyone in ${VOICE_WINDOW_DAYS} days` : `of ${model.total.toLocaleString('en-US')} reports, ${VOICE_WINDOW_DAYS} days`}
      to={users?.href}
      linkLabel="See"
      data-testid="home-voice"
    >
      {model.total === 0 ? null : (
        <StackedShareBar
          ariaLabel="Reports by who wrote them"
          // The big number already says a 0 for your users: no empty part repeats it.
          segments={model.parts.filter((p) => p.count > 0).map((p) => ({ key: p.kind, label: p.label, value: p.count, to: p.href, ...PART_STYLE[p.kind] }))}
        />
      )}
      {model.unknown > 0 ? (
        <p className="text-2xs text-fg-secondary" data-testid="home-voice-unknown">
          {model.unknown} more with no writer recorded.
        </p>
      ) : null}
      {/* The bar and its key already show it; the sentence is read to screen readers only. */}
      {model.note ? (
        <p className="sr-only" data-testid="home-voice-note">
          {model.note}
        </p>
      ) : null}
    </KpiTile>
  )
}
