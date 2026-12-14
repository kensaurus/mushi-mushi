/**
 * FILE: apps/admin/src/pages/PromisesPage.tsx
 * PURPOSE: Promises (owner's North Star UI spec, 2026-12-14, §3.2): one table of every promise's
 *          numbers with Your users and Everyone side by side (T2: two values of one number for
 *          different populations never stand unlabelled), its target, window, how new its data is
 *          (the newest row behind it, never the page's load time: M2) and its state, in the six
 *          states of the tiles (lib/promiseTiles.ts). A status page: it sets nothing up.
 *
 *          Reads GET /v1/admin/projects/:id/promise-health, which answers both populations in one
 *          call (`promises` = Your users, `everyone`). The Judge page's Promise health section
 *          (operator only) reads the same answer. Numbers estimated from code (`predicted`, §1.5)
 *          are listed apart under the table, in purple, and never count toward a state.
 */

import { NoAppState } from '../components/NoAppState'
import { PAGE_CONTENT_STACK } from '../lib/pageLayout'
import { usePageData } from '../lib/usePageData'
import { useActiveProjectId } from '../components/ProjectSwitcher'
import { PageHeaderBar } from '../components/PageHeaderBar'
import { PageLoadError } from '../components/PageLoadError'
import { TableSkeleton } from '../components/skeletons/TableSkeleton'
import { usePageCopy } from '../lib/copy'
import { REPORTER_GROUP } from '../lib/reporterLabel'
import { consoleDate } from '../lib/format'
import type { PromiseHealthData, PromiseHealthMetric } from '../lib/promiseHealth'
import {
  predictedNumbers,
  predictedWords,
  promiseHealthPath,
  promiseTile,
  TILE_STATE_TEXT,
  TILE_TONE,
  tileNumber,
  tileStateWords,
  type TileNumber,
} from '../lib/promiseTiles'

export function PromisesPage() {
  const projectId = useActiveProjectId()
  const copy = usePageCopy('/promises')
  const q = usePageData<PromiseHealthData>(promiseHealthPath(projectId))
  const header = (
    <PageHeaderBar
      title={copy?.title ?? 'Promises'}
      purpose={copy?.description ?? 'Each promise’s numbers, for your users and for everyone, against their targets.'}
      contextChip={null}
      helpTitle={copy?.help?.title ?? 'About Promises'}
      helpWhatIsIt={copy?.help?.whatIsIt ?? 'Each of the seven promises has numbers; this table shows each one for your users and for everyone.'}
      helpUseCases={copy?.help?.useCases}
      helpHowToUse={copy?.help?.howToUse}
    />
  )
  if (!projectId) {
    return (
      <div className={PAGE_CONTENT_STACK}>
        {header}
        <NoAppState purpose="see how its promises are kept" />
      </div>
    )
  }
  if (q.loading && !q.data) return <TableSkeleton rows={8} columns={8} label="Loading promises" />
  if (q.error && !q.data) return <PageLoadError error={q.error} resource="the promise numbers" onRetry={q.reload} />
  return (
    <div className={PAGE_CONTENT_STACK} data-testid="mushi-page-promises">
      {header}
      {q.data ? <PromisesTable data={q.data} now={Date.now()} /> : null}
    </div>
  )
}

/**
 * One cell's value and what it rests on ("79% · n 14"); a number not counted from reports also
 * names whose it is ("this app", "all apps"). No value: Your users' State column says why; the
 * Everyone cell says its own why (`sayWhy`).
 */
function valueCell(n: TileNumber, opts: { sayWhy?: boolean } = {}): string {
  if (n.state === 'planned') return 'Planned'
  if (n.value == null) return opts.sayWhy && n.reason ? `Not measured: ${n.reason}` : '—'
  const parts = [n.value]
  if (n.n != null) parts.push(`n ${n.n.toLocaleString('en-US')}`)
  if (n.population !== 'your users' && n.population !== 'everyone') parts.push(n.population)
  return parts.join(' · ')
}

/** @internal Exported for tests: the table for a given answer at a given time. */
export function PromisesTable({ data, now }: { data: PromiseHealthData; now: number }) {
  const everyoneById = new Map<string, PromiseHealthMetric>()
  for (const row of data.everyone ?? []) for (const m of row.metrics) everyoneById.set(`${row.promise}:${m.id}`, m)
  return (
    <section aria-label="Promise numbers" className="layout-section">
      <p className="mb-2 text-2xs text-fg-secondary">
        Counted {consoleDate(data.generatedAt, { time: true })}. Your users counts the reports your app’s users sent; Everyone adds your team, agents and checks. A number not counted from reports is the same in both.
      </p>
      <div className="overflow-x-auto">
        <table className="w-full min-w-4xl text-left text-xs" data-testid="promises-table">
          <caption className="sr-only">Each promise’s numbers for your users and for everyone, with target, window, newest data and state</caption>
          <thead className="text-2xs text-fg-secondary">
            <tr className="border-b border-rule">
              <th scope="col" className="py-1.5 pr-3 font-medium">Promise</th>
              <th scope="col" className="py-1.5 pr-3 font-medium">Number</th>
              <th scope="col" className="py-1.5 pr-3 font-medium">{REPORTER_GROUP.end_user}</th>
              <th scope="col" className="py-1.5 pr-3 font-medium">Everyone</th>
              <th scope="col" className="py-1.5 pr-3 font-medium">Target</th>
              <th scope="col" className="py-1.5 pr-3 font-medium">Window</th>
              <th scope="col" className="py-1.5 pr-3 font-medium">Newest data</th>
              <th scope="col" className="py-1.5 font-medium">State</th>
            </tr>
          </thead>
          {data.promises.map((row) => {
            const tile = promiseTile(row, now)
            const tone = TILE_TONE[tile.state]
            return (
              <tbody key={row.promise} className="border-b border-rule-subtle" data-testid="promises-group" data-promise={row.promise} data-state={tile.state}>
                {row.metrics.map((m, i) => {
                  const users = tileNumber(m, now)
                  const other = everyoneById.get(`${row.promise}:${m.id}`)
                  const everyone = m.audience && other ? tileNumber(other, now) : null
                  return (
                    <tr key={m.id} className="align-top" data-testid="promises-row" data-metric={m.id} data-number-state={users.state}>
                      {i === 0 ? (
                        <th scope="rowgroup" rowSpan={row.metrics.length} className="py-1.5 pr-3 font-normal">
                          <span className="block text-sm font-medium text-fg">
                            {row.promise} {tile.name}
                          </span>
                          <span className={`block text-xs font-medium ${tone.ink}`}>
                            <span aria-hidden>{tone.mark} </span>
                            {tileStateWords(tile)}
                          </span>
                        </th>
                      ) : null}
                      <td className="py-1.5 pr-3 text-fg">{users.label}</td>
                      <td className="py-1.5 pr-3 tabular-nums text-fg" data-testid="promises-users">{valueCell(users)}</td>
                      <td className="py-1.5 pr-3 tabular-nums text-fg" data-testid="promises-everyone">
                        {everyone ? valueCell(everyone, { sayWhy: true }) : <span className="text-fg-secondary">Same: not counted from reports</span>}
                      </td>
                      <td className="py-1.5 pr-3 text-fg-secondary">{users.target ?? 'No target yet'}</td>
                      <td className="py-1.5 pr-3 text-fg-secondary">{users.state === 'planned' ? '' : users.windowDays ? `${users.windowDays} days` : 'nightly'}</td>
                      <td className="py-1.5 pr-3 text-fg-secondary">{users.newestAt ? consoleDate(users.newestAt) : users.state === 'planned' ? '' : 'none yet'}</td>
                      <td className={`py-1.5 font-medium ${TILE_TONE[users.state].ink}`}>
                        {TILE_STATE_TEXT[users.state]}
                        {users.reason && (users.stale || users.state === 'not_measured') ? (
                          <span className="block text-2xs font-normal text-fg-secondary">{users.reason}</span>
                        ) : null}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            )
          })}
        </table>
      </div>
      <PredictedList data={data} />
    </section>
  )
}

/** Each promise's numbers estimated from code (spec §1.5, §3.1): apart from the table, never in a state. */
function PredictedList({ data }: { data: PromiseHealthData }) {
  const groups = data.promises
    .map((row) => ({ promise: row.promise, numbers: predictedNumbers(row.promise, data.predicted) }))
    .filter((g) => g.numbers.length > 0)
  if (groups.length === 0) return null
  const tone = TILE_TONE.predicted
  return (
    <div className="mt-4 space-y-3" data-testid="promises-predicted">
      {groups.map((g) => (
        <div key={g.promise} className={`border-l-2 pl-3 ${tone.rule}`}>
          <p className={`text-xs font-medium ${tone.ink}`}>
            <span aria-hidden>{tone.mark} </span>
            {g.promise}: {predictedWords(g.numbers)}
          </p>
          <ul className="mt-1 grid gap-x-6 text-xs sm:grid-cols-2 lg:grid-cols-3">
            {g.numbers.map((n) => (
              <li key={n.key} className="flex justify-between gap-2" data-testid="promises-predicted-number" data-key={n.key}>
                <span className="text-fg-secondary">{n.label}</span>
                <span className="tabular-nums text-fg">{n.value.toLocaleString('en-US')}</span>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  )
}
