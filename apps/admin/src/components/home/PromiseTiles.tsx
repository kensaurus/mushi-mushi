/**
 * FILE: apps/admin/src/components/home/PromiseTiles.tsx
 * PURPOSE: Home's seven promise tiles (owner's North Star UI spec, 2026-12-14, §3.1, §3.6 item 3):
 *          one per promise, in one of six states, with at most two numbers, each saying whose
 *          reports, how many, over what window and how new its data is (G3). Planned numbers never
 *          count toward a state (T8); "Not measured" always says why (T6). State and numbers:
 *          lib/promiseTiles.ts. The full table, with Everyone beside Your users, is /promises.
 *
 *          Numbers estimated from code (§1.5, N4) sit apart in purple and never count toward a
 *          state (Predicted).
 *
 *          Home asks for GET /v1/admin/projects/:id/promise-health (Your users) beside its own read,
 *          through usePromiseTileReads: asked only once Home had answered, the tiles stayed grey for
 *          both waits in a row (5.0 s on a cold start, 2026-12-17).
 */

import { Link } from 'react-router-dom'
import { Section } from '../ui'
import { usePageData, type PageDataState } from '../../lib/usePageData'
import { factAttrs, FACTS, factWords, weekReading } from '../../lib/facts'
import { waitingWords, type AttentionSummary } from '../../lib/attention'
import { NorthStarLine } from '../promises/NorthStarLine'
import { consoleDate } from '../../lib/format'
import { PROMISE_POPULATION_SENTENCE } from '../../lib/reporterVoice'
import { promiseOwnerPath, withOwner, type PromiseHealthData, type PromiseOwnerData, relabelWords } from '../../lib/promiseHealth'
import { numberScopeShort, numberScopeWords, predictedWords, promiseHealthPath, promiseTiles, TILE_TONE, tileStateWords, type PromiseTile } from '../../lib/promiseTiles'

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
      <div aria-busy="true" aria-label="Reading the promise numbers" data-testid="home-promises-placeholder">
        <ul className="grid gap-x-6 gap-y-4 sm:grid-cols-2 lg:grid-cols-4">
          {Array.from({ length: 7 }, (_, i) => (
            <li key={i} className="h-36 border-t-2 border-edge pt-2">
              <span className="block h-3 w-24 rounded-xs bg-surface-overlay motion-safe:animate-pulse" />
            </li>
          ))}
        </ul>
      </div>
    </Section>
  )
}

/** @internal Exported for tests: the tiles for a given answer at a given time. */
export function PromiseTilesView({ data, failed = false, now, projectId = null }: { data: PromiseHealthData | null; failed?: boolean; now: number; projectId?: string | null }) {
  const tiles = data ? promiseTiles(data.promises, now, data.predicted, data.attention) : []
  return (
    <Section
      title="Seven promises"
      id="home-promises"
      action={
        <Link to="/promises" className="text-xs text-link hover:underline max-sm:leading-10">
          Open Promises
        </Link>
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
            {/* Whose voice these numbers test, above them (owner's console audit, 2026-12-16). */}
            {projectId ? <NorthStarLine projectId={projectId} baseline={data.baseline} /> : null}
            {relabelWords(data.relabel, Date.now()) ? (
              <p className="text-sm text-fg-secondary" data-testid="promises-relabel-note">
                <span aria-hidden>ⓘ </span>
                {relabelWords(data.relabel, Date.now())}
              </p>
            ) : null}
            <ul className="grid gap-x-6 gap-y-4 sm:grid-cols-2 lg:grid-cols-4">
              {tiles.map((t) => (
                <PromiseTileView key={t.promise} tile={t} attention={t.promise === 'N6' ? (data.attention ?? null) : null} />
              ))}
            </ul>
          </>
        )}
      </div>
    </Section>
  )
}

function PromiseTileView({ tile, attention }: { tile: PromiseTile; attention: AttentionSummary | null }) {
  const tone = TILE_TONE[tile.state]
  return (
    <li className={`min-w-0 border-t-2 pt-2 ${tone.rule}`} data-testid="promise-tile" data-promise={tile.promise} data-state={tile.state}>
      <div className="flex items-baseline gap-2">
        <span className="text-2xs font-semibold tabular-nums text-fg-secondary">{tile.promise}</span>
        <h3 className="min-w-0 text-sm font-medium text-fg">{tile.name}</h3>
      </div>
      <p className={`mt-0.5 flex items-baseline gap-1 text-sm font-medium ${tone.ink}`} data-testid="promise-tile-state">
        <span aria-hidden>{tone.mark}</span>
        <span>{tileStateWords(tile)}</span>
      </p>
      {tile.numbers.length > 0 ? (
        <dl className="mt-1 space-y-1">
          {tile.numbers.map((n) => (
            <div key={n.id} data-testid="promise-tile-number" data-metric={n.id} data-number-state={n.state}>
              {/* The short name, as on Triage grading; the full name is its tooltip (text walls round 3: Home at 390). */}
              <dt className="text-2xs text-fg-secondary" title={n.short === n.label ? undefined : n.label}>{n.short}</dt>
              <dd>
                <span className="text-sm font-semibold tabular-nums text-fg" {...(n.fact ? factAttrs(n.fact.id, n.fact.value) : {})}>{n.state === 'planned' ? 'Planned' : (n.value ?? '—')}</span>
                {n.rest ? <span className="block text-sm tabular-nums text-fg-secondary" data-testid="promise-tile-rest">{n.rest}</span> : null}
                {n.state !== 'planned' ? (
                  <>
                    <span aria-hidden className="block text-2xs tabular-nums text-fg-secondary" title={numberScopeWords(n)} data-testid="promise-tile-scope" data-meta>
                      {numberScopeShort(n)}
                    </span>
                    <span className="sr-only">{numberScopeWords(n)}</span>
                  </>
                ) : null}
              </dd>
            </div>
          ))}
        </dl>
      ) : null}
      {tile.predictsTrouble ? (
        <p className={`mt-1 text-sm font-medium ${TILE_TONE.predicted.ink}`} data-testid="promise-tile-trouble">
          <span aria-hidden>{TILE_TONE.predicted.mark} </span>
          {tile.predictsTrouble}
        </p>
      ) : null}
      {tile.predicted.length > 0 ? <PredictedBlock tile={tile} /> : null}
      {attention ? <AttentionLines a={attention} /> : null}
      {tile.reason && tile.state !== 'not_measured' && tile.state !== 'partly_checked' && tile.state !== 'cant_tell' ? (
        <p className="mt-1 text-sm text-fg-secondary" data-testid="promise-tile-reason">
          {tile.reason}
        </p>
      ) : null}
    </li>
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
    <div className="mt-1 space-y-0.5 text-2xs" data-testid="promise-tile-attention">
      {week ? (
        <p className="text-sm text-fg" data-testid="promise-tile-week">
          {FACTS['supervision.week_minutes'].name}: <span {...factAttrs('supervision.week_minutes', week)}>{factWords('supervision.week_minutes', week)}</span>
        </p>
      ) : null}
      {waiting ? (
        <p className="text-sm font-medium text-warn-foreground" data-testid="promise-tile-waiting">
          <span aria-hidden>◷ </span>
          {waiting}
        </p>
      ) : null}
      {ask ? (
        <Link to="/promises#attention" className="text-link hover:underline max-sm:leading-10" data-testid="promise-tile-set-budget">
          Set your weekly reading time
        </Link>
      ) : null}
    </div>
  )
}

/** What the code predicts for the promise: purple, apart from the numbers, never in the state (§3.1). */
function PredictedBlock({ tile }: { tile: PromiseTile }) {
  const tone = TILE_TONE.predicted
  return (
    <div className={`mt-2 border-l-2 pl-2 ${tone.rule}`} data-testid="promise-tile-predicted">
      {/* Where the prediction comes from and when: a scope line, not an answer (ADR 0078 metadata). */}
      <p className={`flex items-baseline gap-1 text-2xs font-medium ${tone.ink}`} data-meta>
        <span aria-hidden>{tone.mark}</span>
        <span>{predictedWords(tile.predicted)}</span>
      </p>
      <dl
        // mushi-mushi-allowlist: the label track shrinks, the value track keeps its content width
        className="mt-0.5 grid grid-cols-[minmax(0,1fr)_auto] gap-x-2 text-2xs text-fg-secondary">
        {tile.predicted.map((p) => (
          <div key={p.key} className="contents" data-testid="promise-tile-predicted-number" data-key={p.key}>
            <dt className="truncate">{p.label}</dt>
            <dd className="text-right tabular-nums text-fg">{p.value.toLocaleString('en-US')}</dd>
          </div>
        ))}
      </dl>
      <Link to="/health?view=code" className="inline-flex min-h-6 items-center text-sm text-link hover:underline max-sm:min-h-10">
        Open Code size
      </Link>
    </div>
  )
}
