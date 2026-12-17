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
 *
 *          Review r4 (2026-12-15): a number not counted from reports (fixes, decisions, visits) is one
 *          value for all activity in the app, so its two columns merge into one cell and it never
 *          stands in the Your users column (P0-3); the window says what it counts back from; the
 *          owner sets N6's verified-person targets here (P1-6); a finding is said beside its number
 *          (P1-9). The state of each promise is the tiles' (promiseTile), as on Home and Judge (P0-2).
 */

import { useSettingMarks } from '../lib/settingMarks'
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
import { countsReports, populationWords, windowWords } from '../lib/population'
import { metricFinding, promiseOwnerPath, withOwner, type PromiseHealthData, type PromiseHealthMetric, type PromiseOwnerData, relabelWords } from '../lib/promiseHealth'
import { PromiseTargetsDrawer } from '../components/promises/PromiseTargetsDrawer'
import { AttentionBudgetDrawer } from '../components/promises/AttentionBudgetDrawer'
import { NorthStarLine } from '../components/promises/NorthStarLine'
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
  restsOnWords,
  debtNumber,
} from '../lib/promiseTiles'
import { HelpNote } from '../components/ui/HelpNote'
import { InfoHint } from '../components/ui/fields'
import { factAttrs } from '../lib/facts'

export function PromisesPage() {
  const projectId = useActiveProjectId()
  const copy = usePageCopy('/promises')
  const q = usePageData<PromiseHealthData>(promiseHealthPath(projectId))
  const owner = usePageData<PromiseOwnerData>(promiseOwnerPath(projectId))
  const data = withOwner(q.data, owner.data)
  // Who set each setting that binds agents, and whether that was verified (ADR 0144).
  const marks = useSettingMarks(projectId)
  const reload = () => {
    q.reload()
    owner.reload()
    marks.reload()
  }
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
      {data ? <NorthStarLine projectId={projectId} baseline={data.baseline} editable onSaved={reload} marks={marks.marks} /> : null}
      {relabelWords(data?.relabel, Date.now()) ? (
        <p className="text-sm text-fg-secondary" data-testid="promises-relabel-note">
          <span aria-hidden>ⓘ </span>
          {relabelWords(data?.relabel, Date.now())}
        </p>
      ) : null}
      {data ? <PromisesTable data={data} now={Date.now()} /> : null}
      {data?.attention?.canSet ? <AttentionBudgetDrawer projectId={projectId} attention={data.attention} onSaved={reload} marks={marks.marks} /> : null}
      {data?.canSetTargets ? <PromiseTargetsDrawer projectId={projectId} data={data} onSaved={reload} marks={marks.marks} /> : null}
    </div>
  )
}

/**
 * One cell's value and what it rests on ("79% · 14 reports"). No value: Your users' State column says
 * why; the Everyone cell says its own why (`sayWhy`).
 */
function valueCell(n: TileNumber, opts: { sayWhy?: boolean } = {}): string {
  if (n.state === 'planned') return 'Planned'
  if (n.value == null) return opts.sayWhy && n.reason ? `Not measured: ${n.reason}` : '—'
  const parts = [n.value]
  // A registered fact's words already say what it is out of (lib/facts.ts): nothing beside it.
  const rests = n.fact ? null : restsOnWords(n)
  if (rests) parts.push(rests)
  return parts.join(' · ')
}

/**
 * One cell. Under 640px the table stacks: each cell is its own line, named by its column (`data-label`)
 * so a phone reads "Target: at least 80%" without the header row.
 */
/** A scope cell (target, window, newest data): metadata at 13 px (ADR 0078), declared with data-meta. */
const META = 'text-xs text-fg-secondary'

const CELL = 'py-1.5 pr-3 max-sm:block max-sm:py-0.5 max-sm:empty:hidden max-sm:before:text-fg-secondary max-sm:before:content-[attr(data-label)]'

/** @internal Exported for tests: the table for a given answer at a given time. */
export function PromisesTable({ data, now }: { data: PromiseHealthData; now: number }) {
  const everyoneById = new Map<string, PromiseHealthMetric>()
  for (const row of data.everyone ?? []) for (const m of row.metrics) everyoneById.set(`${row.promise}:${m.id}`, m)
  return (
    <section aria-label="Promise numbers" className="layout-section">
      <HelpNote className="mb-2">
        Counted {consoleDate(data.generatedAt, { time: true })}. {populationWords('your_users')} counts the reports your app’s users sent; {populationWords('everyone')} adds your team, agents and checks. A number not counted from reports spans both columns: it counts {populationWords('all_activity').toLowerCase()}.
      </HelpNote>
      <div className="overflow-x-auto">
        {/* Review 2026-12-16: no 896px minimum on a phone; under 640px each row stacks, each cell named. */}
        <table className="w-full text-left text-sm max-sm:block sm:min-w-4xl" data-testid="promises-table">
          <caption className="sr-only">Each promise’s numbers for your users and for everyone, with target, window, newest data and state</caption>
          <thead className="text-2xs text-fg-secondary max-sm:sr-only">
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
            const tile = promiseTile(row, now, undefined, data.attention)
            const tone = TILE_TONE[tile.state]
            // N6 leads with what waits for the owner to read (owner's console audit, 2026-12-16).
            const debt = row.promise === 'N6' && data.attention ? debtNumber(data.attention) : null
            const head = (
              <th scope="rowgroup" rowSpan={row.metrics.length + (debt ? 1 : 0)} className="py-1.5 pr-3 font-normal max-sm:block">
                <span className="block text-sm font-medium text-fg">
                  {row.promise} {tile.name}
                </span>
                <span className={`block text-sm font-medium ${tone.ink}`}>
                  <span aria-hidden>{tone.mark} </span>
                  {tileStateWords(tile)}
                </span>
              </th>
            )
            return (
              <tbody key={row.promise} className="border-b border-rule-subtle max-sm:block" data-testid="promises-group" data-promise={row.promise} data-state={tile.state}>
                {debt ? (
                  <tr className="align-top max-sm:block max-sm:py-1.5" data-testid="promises-row" data-metric={debt.id} data-number-state={debt.state}>
                    {head}
                    <td className={`${CELL} text-xs text-fg`} data-meta>{debt.short}</td>
                    <td colSpan={2} className={`${CELL} tabular-nums text-fg`} data-testid="promises-all-activity" {...(debt.fact ? factAttrs(debt.fact.id, debt.fact.value) : {})}>
                      {debt.value ?? '—'}
                      <span className="text-xs text-fg-secondary" data-meta> · {debt.scope?.short ?? debt.population}</span>
                    </td>
                    <td className={`${CELL} ${META}`} data-meta data-label="Target: ">{debt.target}</td>
                    <td className={`${CELL} ${META}`} data-meta data-label="Window: ">held fixes 30 days, open held pull requests 60 days</td>
                    <td className={`${CELL} ${META}`} data-meta data-label="Newest data: ">read now</td>
                    <td className={`${CELL} font-medium ${TILE_TONE[debt.state].ink}`} data-label="State: ">
                      {TILE_STATE_TEXT[debt.state]}
                      {debt.reason ? <span className="block font-normal text-fg-secondary">{debt.reason}</span> : null}
                    </td>
                  </tr>
                ) : null}
                {row.metrics.map((m, i) => {
                  const users = tileNumber(m, now)
                  const other = everyoneById.get(`${row.promise}:${m.id}`)
                  const everyone = m.audience && other ? tileNumber(other, now) : null
                  const fromReports = countsReports(users.populationKind)
                  const finding = metricFinding(m)
                  return (
                    <tr key={m.id} className="align-top max-sm:block max-sm:py-1.5" data-testid="promises-row" data-metric={m.id} data-number-state={users.state}>
                      {i === 0 && !debt ? head : null}
                      <td className={`${CELL} text-fg`}>
                        {/* The number's name is the row's label (13 px); a finding about it is a sentence to read (14 px). */}
                        <span className="inline-flex items-center gap-1 text-xs" data-meta>
                          {users.short}
                          {/* The definition behind the (i), not in the column (owner's review r5, 2026-12-17). */}
                          {users.label !== users.short ? <InfoHint content={users.label} /> : null}
                        </span>
                        {finding ? <span className="block text-fg-secondary" data-testid="promises-finding">{finding}</span> : null}
                      </td>
                      {fromReports ? (
                        <>
                          <td className={`${CELL} tabular-nums text-fg`} data-label={`${REPORTER_GROUP.end_user}: `} data-testid="promises-users" {...(users.fact ? factAttrs(users.fact.id, users.fact.value) : {})}>{valueCell(users)}</td>
                          <td className={`${CELL} tabular-nums text-fg`} data-label="Everyone: " data-testid="promises-everyone">
                            {everyone ? valueCell(everyone, { sayWhy: true }) : <span className="text-fg-secondary">Counts {populationWords(users.populationKind).toLowerCase()} only</span>}
                          </td>
                        </>
                      ) : (
                        <td colSpan={2} className={`${CELL} tabular-nums text-fg`} data-testid="promises-all-activity" {...(users.fact ? factAttrs(users.fact.id, users.fact.value) : {})}>
                          {valueCell(users)}
                          {users.state !== 'planned' ? <span className="text-xs text-fg-secondary" data-meta> · {users.population}</span> : null}
                        </td>
                      )}
                      <td className={`${CELL} ${META}`} data-meta data-label="Target: ">{users.target ?? 'No target yet'}</td>
                      <td className={`${CELL} ${META}`} data-meta data-label="Window: ">{users.state === 'planned' ? '' : windowWords(users.windowDays, users.windowFrom)}</td>
                      <td className={`${CELL} ${META}`} data-meta data-label="Newest data: ">{users.newestAt ? consoleDate(users.newestAt) : users.state === 'planned' ? '' : 'none yet'}</td>
                      <td className={`${CELL} font-medium ${TILE_TONE[users.state].ink}`} data-label="State: ">
                        {TILE_STATE_TEXT[users.state]}
                        {users.reason && (users.stale || users.state === 'not_measured' || users.state === 'cant_tell' || users.state === 'needs_you') ? (
                          <span className="block font-normal text-fg-secondary">{users.reason}</span>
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
          <p className={`text-xs font-medium ${tone.ink}`} data-meta>
            <span aria-hidden>{tone.mark} </span>
            {g.promise}: {predictedWords(g.numbers)}
          </p>
          <ul className="mt-1 grid gap-x-6 text-xs sm:grid-cols-2 lg:grid-cols-3" data-meta>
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
