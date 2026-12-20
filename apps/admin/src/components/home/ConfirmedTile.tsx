/**
 * FILE: apps/admin/src/components/home/ConfirmedTile.tsx
 * PURPOSE: Home's fourth tile (ADR 0147): of the fixes that shipped, how many are confirmed to work
 *          (ADR 0139: live is not fixed), and what is known about the rest. The same number N4 shows on
 *          Promises, from the same read (Promise health, confirmed_after_ship).
 */

import { KpiTile, KpiTilePlaceholder } from '../ui'
import { StackedShareBar } from '../charts/StackedShareBar'
import { StatusGlyph } from '../signal/StatusGlyph'
import { metricFact, type PromiseHealthData } from '../../lib/promiseHealth'
import { factAttrs, STATE_WORDS, stateWord } from '../../lib/facts'
import type { PageDataState } from '../../lib/usePageData'

const LABEL = 'Confirmed fixed'
const PROMISE_LINK = '/promises'

export function ConfirmedTile({ read }: { read: Pick<PageDataState<PromiseHealthData>, 'data' | 'error'> }) {
  if (!read.data) {
    return read.error ? <KpiTile mark={<StatusGlyph tone="off" />} label={LABEL} value={null} unread="Could not be read just now." data-testid="home-confirmed" /> : <KpiTilePlaceholder label={LABEL} />
  }
  const metric = read.data.promises.flatMap((p) => p.metrics).find((m) => m.id === 'confirmed_after_ship')
  const of = metric?.of ?? 0
  if (!metric || of === 0) {
    return <KpiTile mark={<StatusGlyph tone="off" />} label={LABEL} value={null} unread="No fix has shipped yet." to={PROMISE_LINK} linkLabel="See" data-testid="home-confirmed" />
  }
  const n = (key: string) => metric.detail?.[key] ?? 0
  const confirmed = n('confirmed')
  const back = n('came_back')
  const fact = metricFact(metric)
  return (
    <KpiTile
      mark={<StatusGlyph tone={back > 0 ? 'warn' : confirmed > 0 ? 'ok' : 'off'} />}
      label={LABEL}
      help={`Live is not fixed: a fix counts once a person, a test or your monitoring shows it works. ${STATE_WORDS.not_seen}: something looked again and did not see the problem, which is not proof. ${STATE_WORDS.no_chance}: nothing has looked since it shipped.`}
      value={confirmed.toLocaleString('en-US')}
      unit={`of ${of.toLocaleString('en-US')} shipped${metric.windowDays ? `, ${metric.windowDays} days` : ''}`}
      to={PROMISE_LINK}
      linkLabel="See"
      data-testid="home-confirmed"
      fact={fact ? factAttrs(fact.id, fact.value) : undefined}
    >
      {/* Red never touches green: a colour-blind reader cannot tell that pair apart (dataviz check, 2026-12-18). */}
      <StackedShareBar
        ariaLabel="Shipped fixes"
        segments={[
          { key: 'confirmed', label: 'confirmed', value: confirmed, barClass: 'bg-ok', textClass: 'text-ok', glyph: '●' },
          { key: 'not_seen', label: stateWord('not_seen'), value: n('not_seen'), barClass: 'bg-part-grey-2', textClass: 'text-part-grey-2', glyph: '◆' },
          { key: 'no_chance', label: stateWord('no_chance'), value: n('no_chance'), barClass: 'bg-part-grey-3', textClass: 'text-part-grey-3', glyph: '○' },
          { key: 'came_back', label: 'came back', value: back, barClass: 'bg-danger', textClass: 'text-danger', glyph: '▲' },
        ]}
      />
    </KpiTile>
  )
}
