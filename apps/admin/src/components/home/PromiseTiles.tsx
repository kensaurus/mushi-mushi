/**
 * FILE: apps/admin/src/components/home/PromiseTiles.tsx
 * PURPOSE: Home's seven promises as one table (owner's North Star UI spec, 2026-12-14, §3.1, §3.6
 *          item 3; a table since ADR 0147): one line each, with the number that decides its state,
 *          saying whose reports, how many, over what window and how new its data is (G3). Planned numbers never
 *          count toward a state (T8); "Not measured" always says why (T6). State and numbers:
 *          lib/promiseTiles.ts. Every number, the predicted ones and Everyone beside Your users are on /promises.
 *
 *          Home asks for GET /v1/admin/projects/:id/promise-health (Your users) beside its own read,
 *          through usePromiseTileReads: asked only once Home had answered, the tiles stayed grey for
 *          both waits in a row (5.0 s on a cold start, 2026-12-17).
 */

import { Link } from 'react-router-dom'
import { InfoHint, Section, TargetMeter } from '../ui'
import { StatusGlyph, TONE_INK, type SignalTone } from '../signal/StatusGlyph'
import { usePageData, type PageDataState } from '../../lib/usePageData'
import { factAttrs, FACTS, factWords, weekReading } from '../../lib/facts'
import { waitingWords, type AttentionSummary } from '../../lib/attention'
import { PromiseTrend } from '../promises/PromiseTrend'
import { consoleDate } from '../../lib/format'
import { PROMISE_POPULATION_SENTENCE } from '../../lib/reporterVoice'
import { promiseOwnerPath, withOwner, type PromiseHealthData, type PromiseHealthMetric, type PromiseOwnerData, relabelWords } from '../../lib/promiseHealth'
import { baselineLine, BUILDERS_LINE, showBuildersLine } from '../../lib/northStar'
import { anyKeptDay, trendBar, trendPoints, type TrendPoint } from '../../lib/promiseTrend'
import { leadNumber, numberScopeBrief, numberScopeWords, promiseHealthPath, promiseTiles, TILE_STATE_TEXT, TILE_TONE, type PromiseTile, type TileState } from '../../lib/promiseTiles'
import { ResponsiveTable } from '../ResponsiveTable'

export interface PromiseTileReads {
  health: PageDataState<PromiseHealthData>
  /** The owner's side (debt, baseline) arrives on its own read: the tiles never wait on it (PR 5). */
  owner: PageDataState<PromiseOwnerData>
}

/** The tiles' two reads, started by the page so they run beside its own; null asks nothing. */
export function usePromiseTileReads(projectId: string | null): PromiseTileReads {
  const health = usePageData<PromiseHealthData>(projectId ? promiseHealthPath(projectId) : null)
  const owner = usePageData<PromiseOwnerData>(projectId ? promiseOwnerPath(projectId) : null)
  return { health, owner }
}

export function PromiseTiles({ projectId, reads: { health: q, owner } }: { projectId: string; reads: PromiseTileReads }) {
  // No answer yet is not "nothing measured": a placeholder of the tiles' own height, so nothing below moves.
  if (!q.data && !q.error) return <PromiseTilesPlaceholder />
  return <PromiseTilesView data={withOwner(q.data, owner.data)} failed={Boolean(q.error) && !q.data} now={Date.now()} projectId={projectId} />
}

/**
 * The tiles' space while Promise health is read (PR 5: the tiles arriving pushed Home down, a 0.177
 * layout shift). Same grid, same rows; marked busy, nothing to read.
 */
function PromiseTilesPlaceholder() {
  return (
    <Section title="Seven promises" id="home-promises">
      <div aria-busy="true" aria-label="Reading the promise numbers" data-testid="home-promises-placeholder" className="divide-y divide-rule-subtle border-t border-rule-subtle">
        {Array.from({ length: 7 }, (_, i) => (
          <div key={i} className="flex h-10 items-center">
            <span className="block h-3 w-48 rounded-xs bg-surface-overlay motion-safe:animate-pulse" />
          </div>
        ))}
      </div>
    </Section>
  )
}

/** @internal Exported for tests: the tiles for a given answer at a given time. */
export function PromiseTilesView({ data, failed = false, now, projectId = null }: { data: PromiseHealthData | null; failed?: boolean; now: number; projectId?: string | null }) {
  const tiles = data ? promiseTiles(data.promises, now, data.predicted, data.attention) : []
  const metrics = new Map((data?.promises ?? []).flatMap((p) => p.metrics).map((m) => [m.id, m]))
  const showTrend = anyKeptDay(data?.trends, now)
  // Whose voice the numbers test, and a relabelling: notes, in the (i) beside the title rather than
  // five lines under the table (console review 2026-12-18 U6). Promises keeps them in full.
  const notes = data
    ? [projectId && showBuildersLine(projectId) ? BUILDERS_LINE : null, baselineLine(data.baseline), relabelWords(data.relabel, now)].filter(Boolean).join(' ')
    : ''
  return (
    <Section
      title="Seven promises"
      id="home-promises"
      action={
        <span className="flex items-center gap-2">
          {notes ? <InfoHint content={notes} /> : null}
          <Link to="/promises" className="text-xs text-link hover:underline max-sm:leading-10">
            Open Promises
          </Link>
        </span>
      }
    >
      <div data-testid="home-promises">
        {failed || !data ? (
          <p className="text-sm text-fg-secondary">Could not read the promise numbers just now. Home tries again on its next refresh.</p>
        ) : (
          <>
            {/* Whose rows each number counts sits on the number; Whose voice says it once (text walls round 2). */}
            <p className="sr-only">
              {PROMISE_POPULATION_SENTENCE} Counted {consoleDate(data.generatedAt, { time: true })}; each number says how new its data is.
            </p>
            <ResponsiveTable className="panel-bleed" ariaLabel="Promises">
              <table className="w-full text-sm lg:table-fixed">
                <thead>
                  <tr className="border-y border-rule-subtle bg-surface-root text-left text-2xs text-fg-secondary">
                    <th scope="col" className="lg:w-1/4 py-1.5 pr-3 pl-4 font-semibold">Promise</th>
                    <th scope="col" className="lg:w-1/4 py-1.5 pr-3 font-semibold max-md:hidden">Measured by</th>
                    <th scope="col" className="lg:w-1/10 py-1.5 pr-4 text-right font-semibold">Now</th>
                    {showTrend ? <th scope="col" className="lg:w-1/12 py-1.5 pr-3 font-semibold max-lg:hidden">30 days</th> : null}
                    <th scope="col" className="lg:w-4/25 py-1.5 pr-3 font-semibold max-lg:hidden">Against target</th>
                    <th scope="col" className="lg:w-3/20 py-1.5 pr-4 font-semibold">State</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-rule-subtle">
                  {tiles.map((t) => (
                    <PromiseRow key={t.promise} tile={t} attention={t.promise === 'N6' ? (data.attention ?? null) : null} trends={showTrend ? data.trends : null} metrics={metrics} now={now} />
                  ))}
                </tbody>
              </table>
            </ResponsiveTable>
          </>
        )}
      </div>
    </Section>
  )
}

/** The state's shape and colour; Promises uses the same words (lib/promiseTiles.ts). */
const STATE_GLYPH: Record<TileState, SignalTone> = {
  meets: 'ok',
  partly_checked: 'ok',
  needs_you: 'warn',
  no_target: 'info',
  cant_tell: 'off',
  not_measured: 'off',
  planned: 'off',
  predicted: 'off',
}
const METER_FILL: Partial<Record<TileState, string>> = { meets: 'bg-ok', partly_checked: 'bg-ok', needs_you: 'bg-warn' }

/** One promise on one line: what it is, the number that decides it, its target and its state. */
function PromiseRow({ tile, attention, trends, metrics, now }: { tile: PromiseTile; attention: AttentionSummary | null; trends?: Record<string, TrendPoint[]> | null; metrics: ReadonlyMap<string, PromiseHealthMetric>; now: number }) {
  const tone = STATE_GLYPH[tile.state]
  const n = leadNumber(tile)
  const m = n ? metrics.get(n.id) : undefined
  const scope = n && n.state !== 'planned' ? numberScopeWords(n) : undefined
  // Why there is no bar, or why the state is what it is: the tile's own reason, then the number's.
  const why = tile.reason ?? n?.reason ?? null
  return (
    <tr className="align-top hover:bg-surface-hover" data-testid="promise-tile" data-promise={tile.promise} data-state={tile.state}>
      <th scope="row" className="py-2.5 pr-3 pl-4 text-left font-medium text-fg">
        <span className="flex items-baseline gap-2.5">
          <span className="w-5 shrink-0 text-2xs font-semibold tabular-nums text-fg-faint">{tile.promise}</span>
          <span className="min-w-0">
            {tile.name}
            {n ? <span className="block text-2xs font-normal text-fg-faint md:hidden" data-meta>{n.short}</span> : null}
            {tile.predictsTrouble ? (
              <span className={`line-clamp-1 text-sm font-normal ${TILE_TONE.predicted.ink}`} title={tile.predictsTrouble} data-testid="promise-tile-trouble">
                <span aria-hidden>{TILE_TONE.predicted.mark} </span>
                {tile.predictsTrouble}
              </span>
            ) : null}
            {attention ? <AttentionLines a={attention} /> : null}
          </span>
        </span>
      </th>
      <td className="py-2.5 pr-3 text-fg-secondary max-md:hidden">
        {n ? (
          <span className="flex min-w-0 flex-wrap items-baseline gap-x-2" data-testid="promise-tile-number" data-metric={n.id} data-number-state={n.state}>
            <span title={n.short === n.label ? undefined : n.label}>{n.short}</span>
            {scope ? (
              <>
                <span aria-hidden className="text-2xs tabular-nums text-fg-faint" title={scope} data-testid="promise-tile-scope" data-meta>
                  {numberScopeBrief(n)}
                </span>
                <span className="sr-only">{scope}</span>
              </>
            ) : null}
          </span>
        ) : null}
      </td>
      <td className="max-w-40 py-2.5 pr-4 text-right font-semibold text-balance tabular-nums text-fg" title={n?.brief ? (n.value ?? undefined) : undefined} {...(n?.fact ? factAttrs(n.fact.id, n.fact.value) : {})}>
        {n ? (n.brief ?? n.value ?? '—') : '—'}
      </td>
      {/* Null trends: not read, or no day kept yet (the column is hidden then), so no line rather than a flat one. */}
      {trends ? (
        <td className="py-2.5 pr-3 max-lg:hidden" data-testid="promise-tile-trend">
          {n && m ? (
            <PromiseTrend points={trendPoints(trends[n.id], m.value, now)} unit={m.unit} bar={trendBar(n.id, n.meter)} dotClass={`fill-current ${TONE_INK[tone]}`} />
          ) : null}
        </td>
      ) : null}
      <td className="py-2.5 pr-3 max-lg:hidden">
        {n?.meter && n.meter.target != null ? (
          <span className="flex min-h-5 items-center gap-2">
            <span className="w-20 shrink-0">
              <TargetMeter value={n.meter.value} target={n.meter.target} barClass={METER_FILL[n.state] ?? 'bg-part-grey-2'} label={`${n.value}, target ${n.target}`} />
            </span>
            <span className="text-2xs text-fg-faint">{n.target}</span>
          </span>
        ) : n?.value == null ? null : (
          <span className="line-clamp-2 text-sm text-fg-faint" title={why ?? undefined} data-testid="promise-tile-reason">
            {why ?? (n?.targeted ? n.target : 'no target set')}
          </span>
        )}
      </td>
      <td className="py-2.5 pr-4" data-testid="promise-tile-state">
        <span className={`inline-flex items-center gap-1.5 font-medium whitespace-nowrap ${TONE_INK[tone]}`} title={why ?? undefined}>
          <StatusGlyph tone={tone} />
          {TILE_STATE_TEXT[tile.state]}
        </span>
        {why ? <span className="sr-only">: {why}</span> : null}
      </td>
    </tr>
  )
}

/**
 * Under N6 (owner's console audit, 2026-12-16): the automatic fixes that waited for the owner's time,
 * and, while the weekly reading time is not set, the one step to set it (Promises holds the control).
 */
function AttentionLines({ a }: { a: AttentionSummary }) {
  const waiting = waitingWords(a)
  const ask = a.budgetMinutes == null && a.canSet
  const week = weekReading(a)
  if (!waiting && !ask && !week) return null
  return (
    <span className="block text-sm font-normal" data-testid="promise-tile-attention">
      {week ? (
        <span className="block text-fg-secondary max-sm:hidden" data-testid="promise-tile-week">
          {FACTS['supervision.week_minutes'].name}: <span {...factAttrs('supervision.week_minutes', week)}>{factWords('supervision.week_minutes', week)}</span>
        </span>
      ) : null}
      {waiting ? (
        <span className="block text-warn-foreground" data-testid="promise-tile-waiting">
          <span aria-hidden>◷ </span>
          {waiting}
        </span>
      ) : null}
      {ask ? (
        <Link to="/promises#attention" className="text-link hover:underline max-sm:leading-10" data-testid="promise-tile-set-budget">
          Set your weekly reading time
        </Link>
      ) : null}
    </span>
  )
}
