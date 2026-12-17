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

import { useState } from 'react'
import { Card } from '../components/ui'
import { StackedShareBar } from '../components/charts/StackedShareBar'
import { TONE_CHAR, type SignalTone } from '../components/signal/StatusGlyph'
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
  type TileState,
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
      {data ? (
        // How the seven stand, as one bar; whose voice the numbers test sits beside it as context (ADR 0147).
        <Card className="grid grid-cols-1 gap-x-8 gap-y-3 lg:grid-cols-2">
          <PromiseStates data={data} now={Date.now()} />
          <div className="min-w-0 empty:hidden">
            <NorthStarLine projectId={projectId} baseline={data.baseline} editable onSaved={reload} marks={marks.marks} />
            {relabelWords(data.relabel, Date.now()) ? (
              <p className="text-sm text-fg-secondary" data-testid="promises-relabel-note">
                <span aria-hidden>ⓘ </span>
                {relabelWords(data.relabel, Date.now())}
              </p>
            ) : null}
          </div>
        </Card>
      ) : null}
      {data?.attention?.canSet ? <AttentionBudgetDrawer projectId={projectId} attention={data.attention} onSaved={reload} marks={marks.marks} /> : null}
      {data ? <PromisesTable data={data} now={Date.now()} /> : null}
      {data?.canSetTargets ? <PromiseTargetsDrawer projectId={projectId} data={data} onSaved={reload} marks={marks.marks} /> : null}
    </div>
  )
}

const GLYPH_INK: Record<SignalTone, string> = { danger: 'text-danger', warn: 'text-warn', ok: 'text-ok', info: 'text-info', off: 'text-fg-faint' }

/** Each state's part of the seven, worst first: the shape and colour the state has everywhere else. */
const STATE_PARTS: ReadonlyArray<{ state: TileState; tone: SignalTone; barClass: string }> = [
  { state: 'needs_you', tone: 'warn', barClass: 'bg-warn' },
  { state: 'cant_tell', tone: 'off', barClass: 'bg-part-grey-2' },
  { state: 'no_target', tone: 'info', barClass: 'bg-info' },
  { state: 'partly_checked', tone: 'ok', barClass: 'bg-part-teal-2' },
  { state: 'meets', tone: 'ok', barClass: 'bg-ok' },
  { state: 'not_measured', tone: 'off', barClass: 'bg-part-grey-3' },
  { state: 'planned', tone: 'off', barClass: 'bg-part-grey-3' },
]

/** Is it all right? The seven promises by state, as one bar with its key. */
function PromiseStates({ data, now }: { data: PromiseHealthData; now: number }) {
  const states = data.promises.map((row) => promiseTile(row, now, undefined, data.attention).state)
  const segments = STATE_PARTS.map(({ state, tone, barClass }) => ({
    key: state,
    label: TILE_STATE_TEXT[state],
    value: states.filter((s) => s === state).length,
    barClass,
    textClass: GLYPH_INK[tone],
    glyph: TONE_CHAR[tone],
  })).filter((s) => s.value > 0)
  return (
    <div className="min-w-0 space-y-2" data-testid="promises-states">
      <h2 className="text-sm font-semibold text-fg">{`${states.length} promises by state`}</h2>
      <StackedShareBar segments={segments} ariaLabel="Promises by state" />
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
const META = 'text-2xs leading-5 text-fg-secondary'

const CELL = 'py-2 pr-3 max-sm:block max-sm:py-0.5 max-sm:empty:hidden max-sm:before:text-fg-secondary max-sm:before:content-[attr(data-label)]'

/** @internal Exported for tests: the table for a given answer at a given time. */
export function PromisesTable({ data, now }: { data: PromiseHealthData; now: number }) {
  const everyoneById = new Map<string, PromiseHealthMetric>()
  for (const row of data.everyone ?? []) for (const m of row.metrics) everyoneById.set(`${row.promise}:${m.id}`, m)
  return (
    <section aria-label="Promise numbers" className="layout-section">
      <HelpNote className="mb-2" label="How these numbers are counted" lead={<h2 className="text-sm font-semibold text-fg">Every number</h2>}>
        Counted {consoleDate(data.generatedAt, { time: true })}. {populationWords('your_users')} counts the reports your app’s users sent; {populationWords('everyone')} adds your team, agents and checks. A number not counted from reports spans both columns: it counts {populationWords('all_activity').toLowerCase()}.
      </HelpNote>
      <div className="panel-bleed overflow-x-auto">
        {/* Review 2026-12-16: no 896px minimum on a phone; under 640px each row stacks, each cell named. */}
        <table className="w-full text-left text-sm max-sm:block max-sm:px-4 sm:min-w-4xl sm:table-fixed" data-testid="promises-table">
          <caption className="sr-only">Each promise’s numbers for your users and for everyone, with target, window, newest data and state</caption>
          <thead className="text-2xs text-fg-secondary max-sm:sr-only">
            <tr className="border-y border-rule-subtle bg-surface-root">
              <th scope="col" className="w-[21%] py-1.5 pr-3 pl-4 font-semibold">Number</th>
              <th scope="col" className="w-[14%] py-1.5 pr-3 font-semibold">{REPORTER_GROUP.end_user}</th>
              <th scope="col" className="w-[12%] py-1.5 pr-3 font-semibold">Everyone</th>
              <th scope="col" className="w-[11%] py-1.5 pr-3 font-semibold">Target</th>
              <th scope="col" className="w-[16%] py-1.5 pr-3 font-semibold">Window</th>
              <th scope="col" className="w-[8%] py-1.5 pr-3 font-semibold">Newest data</th>
              <th scope="col" className="py-1.5 pr-4 font-semibold">State</th>
            </tr>
          </thead>
          {data.promises.map((row) => (
            <PromiseGroup key={row.promise} row={row} data={data} now={now} everyoneById={everyoneById} />
          ))}
        </table>
      </div>
      <PredictedList data={data} />
    </section>
  )
}

/** One promise: its name and state on a line, then one line per number; the ones with nothing to show are counted. */
function PromiseGroup({ row, data, now, everyoneById }: { row: PromiseHealthData['promises'][number]; data: PromiseHealthData; now: number; everyoneById: Map<string, PromiseHealthMetric> }) {
  const [showEmpty, setShowEmpty] = useState(false)
  const tile = promiseTile(row, now, undefined, data.attention)
  const tone = TILE_TONE[tile.state]
  // N6 leads with what waits for the owner to read (owner's console audit, 2026-12-16).
  const debt = row.promise === 'N6' && data.attention ? debtNumber(data.attention) : null
  const numbers = row.metrics.map((m) => {
    const users = tileNumber(m, now)
    const other = everyoneById.get(`${row.promise}:${m.id}`)
    const everyone = m.audience && other ? tileNumber(other, now) : null
    return { m, users, everyone, finding: metricFinding(m), empty: users.value == null && everyone?.value == null && users.state !== 'needs_you' }
  })
  const empty = numbers.filter((n) => n.empty)
  return (
    <tbody className="border-b border-rule-subtle max-sm:block" data-testid="promises-group" data-promise={row.promise} data-state={tile.state}>
      <tr className="max-sm:block">
        <th scope="rowgroup" colSpan={7} className="pt-3 pr-4 pb-1 pl-4 font-normal max-sm:block max-sm:px-0">
          <span className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
            <span className="text-sm font-semibold text-fg">
              <span className="mr-2 text-2xs tabular-nums text-fg-faint">{row.promise}</span>
              {tile.name}
            </span>
            <span className={`text-sm font-medium ${tone.ink}`}>
              <span aria-hidden>{tone.mark} </span>
              {tileStateWords(tile)}
            </span>
          </span>
        </th>
      </tr>
      {debt ? (
        <tr className="align-top max-sm:block max-sm:py-1.5" data-testid="promises-row" data-metric={debt.id} data-number-state={debt.state}>
          <td className={`${CELL} text-fg sm:pl-4`} data-meta>{debt.short}</td>
          <td colSpan={2} className={`${CELL} tabular-nums text-fg`} data-testid="promises-all-activity" {...(debt.fact ? factAttrs(debt.fact.id, debt.fact.value) : {})}>
            {debt.value ?? '—'}
            <span className="text-2xs text-fg-faint" data-meta> · {debt.scope?.short ?? debt.population}</span>
          </td>
          <td className={`${CELL} ${META}`} data-meta data-label="Target: ">{debt.target}</td>
          <td className={`${CELL} ${META}`} data-meta data-label="Window: ">held fixes 30 days, open held pull requests 60 days</td>
          <td className={`${CELL} ${META}`} data-meta data-label="Newest data: ">read now</td>
          <td className={`${CELL} font-medium ${TILE_TONE[debt.state].ink}`} data-label="State: ">
            {TILE_STATE_TEXT[debt.state]}
            {debt.reason ? <span className="block text-xs font-normal text-fg-secondary">{debt.reason}</span> : null}
          </td>
        </tr>
      ) : null}
      {numbers.filter((n) => !n.empty || showEmpty).map(({ m, users, everyone, finding }) => {
        const fromReports = countsReports(users.populationKind)
        return (
          <tr key={m.id} className="align-top hover:bg-surface-hover max-sm:block max-sm:py-1.5" data-testid="promises-row" data-metric={m.id} data-number-state={users.state}>
            <td className={`${CELL} text-fg sm:pl-4`}>
              {/* The number's name is the row's label; a finding about it is a sentence to read. */}
              <span className="inline-flex items-center gap-1" data-meta>
                {users.short}
                {/* The definition behind the (i), not in the column (owner's review r5, 2026-12-17). */}
                {users.label !== users.short ? <InfoHint content={users.label} /> : null}
              </span>
              {finding ? <span className="block text-xs text-fg-secondary" data-testid="promises-finding">{finding}</span> : null}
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
                {/* Both columns in one cell already says "all activity in this app"; any other scope is drawn. */}
                {users.state !== 'planned' ? (
                  <span className={users.population === populationWords('all_activity') ? 'sr-only' : 'text-2xs text-fg-faint'} data-meta> · {users.population}</span>
                ) : null}
              </td>
            )}
            <td className={`${CELL} ${META}`} data-meta data-label="Target: ">{users.target ?? <NoTarget />}</td>
            <td className={`${CELL} ${META}`} data-meta data-label="Window: ">{users.state === 'planned' ? '' : windowWords(users.windowDays, users.windowFrom)}</td>
            <td className={`${CELL} ${META}`} data-meta data-label="Newest data: ">{users.newestAt ? consoleDate(users.newestAt) : users.state === 'planned' ? '' : 'none yet'}</td>
            <td className={`${CELL} font-medium ${TILE_TONE[users.state].ink}`} data-label="State: ">
              {TILE_STATE_TEXT[users.state]}
              {users.reason && (users.stale || users.state === 'not_measured' || users.state === 'cant_tell' || users.state === 'needs_you') ? (
                // Why it needs you, or why it cannot be judged, in full; why nothing was measured, on one line.
                <span className={`block font-normal text-fg-secondary ${users.state === 'not_measured' ? 'truncate text-2xs' : 'text-xs'}`} title={users.reason}>{users.reason}</span>
              ) : null}
            </td>
          </tr>
        )
      })}
      {empty.length > 0 ? (
        <tr className="max-sm:block">
          <td colSpan={7} className="pt-0.5 pr-4 pb-2 pl-4 max-sm:block max-sm:px-0">
            <button
              type="button"
              aria-expanded={showEmpty}
              onClick={() => setShowEmpty((o) => !o)}
              className="inline-flex min-h-6 items-center text-xs font-medium text-link underline-offset-2 hover:underline max-sm:min-h-10"
              data-testid="promises-show-empty"
            >
              {showEmpty ? `Hide ${empty.length} with no data yet` : `${empty.length} ${empty.length === numbers.length ? (empty.length === 1 ? 'number' : 'numbers') : 'more'} with no data yet`}
              <span className="sr-only">{`: ${row.promise} ${tile.name}`}</span>
            </button>
          </td>
        </tr>
      ) : null}
    </tbody>
  )
}

/** The State column already says "no target": a dash here, with the words for a screen reader. */
function NoTarget() {
  return (
    <>
      <span aria-hidden title="No target yet">—</span>
      <span className="sr-only">No target yet</span>
    </>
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
