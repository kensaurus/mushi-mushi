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
 *
 *          2026-12-18 (ADR 0147): one line a promise with the number that decides its state, the same
 *          one Home shows; its other numbers open under it, and the line says when one of them needs you.
 */

import { useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { PromiseTrendWithDays } from '../components/promises/PromiseTrend'
import { anyKeptDay, trendBar, trendPoints } from '../lib/promiseTrend'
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
import { metricFinding, VISITS_OFF, promiseOwnerPath, withOwner, type PromiseHealthData, type PromiseHealthMetric, type PromiseOwnerData, relabelWords } from '../lib/promiseHealth'
import { PromiseTargetsDrawer } from '../components/promises/PromiseTargetsDrawer'
import { AttentionBudgetDrawer } from '../components/promises/AttentionBudgetDrawer'
import { NorthStarLine } from '../components/promises/NorthStarLine'
import {
  predictedNumbers,
  predictedWords,
  promiseHealthPath,
  leadNumber,
  promiseTile,
  TILE_STATE_TEXT,
  TILE_TONE,
  tileNumber,
  type TileNumber,
  type TileState,
  restsOnWords,
  debtNumber,
} from '../lib/promiseTiles'
import { HelpNote } from '../components/ui/HelpNote'
import { InfoHint } from '../components/ui/fields'
import { IconChevronRight } from '../components/icons'
import { factAttrs } from '../lib/facts'
import { countVisitsHref } from '../lib/countVisits'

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
      <HelpNote className="mb-2" label="How these numbers are counted" lead={<h2 className="text-sm font-semibold text-fg">The number that decides each promise</h2>}>
        Counted {consoleDate(data.generatedAt, { time: true })}. {populationWords('your_users')} counts the reports your app’s users sent; {populationWords('everyone')} adds your team, agents and checks. A number not counted from reports spans both columns: it counts {populationWords('all_activity').toLowerCase()}.
      </HelpNote>
      <div className="panel-bleed overflow-x-auto">
        {/* Review 2026-12-16: no 896px minimum on a phone; under 640px each row stacks, each cell named. */}
        <table className="w-full text-left text-sm max-sm:block max-sm:px-4 sm:min-w-4xl sm:table-fixed" data-testid="promises-table">
          <caption className="sr-only">Each promise’s numbers for your users and for everyone, with target, window, newest data and state</caption>
          <thead className="text-2xs text-fg-secondary max-sm:sr-only">
            <tr className="border-y border-rule-subtle bg-surface-root">
              <th scope="col" className="w-11/50 py-1.5 pr-3 pl-4 font-semibold">Promise and its deciding number</th>
              <th scope="col" className="w-13/100 py-1.5 pr-3 font-semibold">{REPORTER_GROUP.end_user}</th>
              <th scope="col" className="w-11/100 py-1.5 pr-3 font-semibold">Everyone</th>
              <th scope="col" className="w-1/10 py-1.5 pr-3 font-semibold">Target</th>
              <th scope="col" className="w-3/25 py-1.5 pr-3 font-semibold">Window</th>
              <th scope="col" className="w-2/25 py-1.5 pr-3 font-semibold">Newest data</th>
              <th scope="col" className="py-1.5 pr-3 font-semibold">State</th>
              <th scope="col" className="w-2/25 py-1.5 pr-4"><span className="sr-only">Its other numbers</span></th>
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

interface NumberRow {
  id: string
  users: TileNumber
  everyone: TileNumber | null
  finding: string | null
}

/**
 * One promise on one line: its name, the number that decides its state (the one Home shows,
 * `leadNumber`) and that state. Its other numbers open under it (the lead, 2026-12-18).
 */
function PromiseGroup({ row, data, now, everyoneById }: { row: PromiseHealthData['promises'][number]; data: PromiseHealthData; now: number; everyoneById: Map<string, PromiseHealthMetric> }) {
  const [open, setOpen] = useState(false)
  const tile = promiseTile(row, now, undefined, data.attention)
  const tone = TILE_TONE[tile.state]
  // N6 also counts what waits for the owner to read (owner's console audit, 2026-12-16).
  const debt = row.promise === 'N6' && data.attention ? debtNumber(data.attention) : null
  const numbers: NumberRow[] = [
    ...(debt ? [{ id: debt.id, users: debt, everyone: null, finding: null }] : []),
    ...row.metrics.map((m) => {
      const other = everyoneById.get(`${row.promise}:${m.id}`)
      return { id: m.id, users: tileNumber(m, now), everyone: m.audience && other ? tileNumber(other, now) : null, finding: metricFinding(m) }
    }),
  ]
  // The kept days (console review 2026-12-18 G1), "your users" only; nothing when they could not be read
  // or no day is kept yet (live walk 2026-12-19: "from today" on every row before the first snapshot).
  const trendOf = (r: NumberRow): ReactNode => {
    const m = row.metrics.find((x) => x.id === r.id)
    if (!m || !data.trends || !anyKeptDay(data.trends, now) || r.users.state === 'planned') return null
    return <PromiseTrendWithDays points={trendPoints(data.trends[r.id], m.value, now)} unit={m.unit} bar={trendBar(r.id, r.users.meter)} />
  }
  const leadId = leadNumber(tile)?.id
  const lead = numbers.find((n) => n.id === leadId) ?? numbers[0] ?? null
  const rest = numbers.filter((n) => n !== lead)
  const alsoNeedYou = rest.filter((n) => n.users.state === 'needs_you').length
  const why = tile.reason ?? lead?.users.reason ?? null
  return (
    <tbody className="border-b border-rule-subtle max-sm:block" data-testid="promises-group" data-promise={row.promise} data-state={tile.state}>
      <tr className="align-top max-sm:block max-sm:py-2" data-testid="promises-row" data-metric={lead?.id} data-number-state={lead?.users.state}>
        <th scope="row" className={`${CELL} text-left font-normal sm:pl-4`}>
          <span className="flex items-baseline gap-2">
            <span className="w-5 shrink-0 text-2xs tabular-nums text-fg-faint">{row.promise}</span>
            <span className="min-w-0">
              <span className="block text-sm font-semibold text-fg">{tile.name}</span>
              {lead ? <NumberName n={lead} className="text-xs text-fg-secondary" /> : null}
            </span>
          </span>
        </th>
        {lead ? <NumberCells n={lead} trend={trendOf(lead)} /> : <td colSpan={5} className={CELL}>—</td>}
        <td className={`${CELL} font-medium ${tone.ink}`} data-label="State: ">
          <span aria-hidden>{tone.mark} </span>
          {TILE_STATE_TEXT[tile.state]}
          {why ? <span className={`block font-normal text-fg-secondary ${tile.state === 'not_measured' ? 'truncate text-2xs' : 'text-xs'}`} title={why}><Why reason={why} /></span> : null}
          {alsoNeedYou > 0 ? (
            <span className={`block text-xs font-normal ${TILE_TONE.needs_you.ink}`} data-testid="promises-also-need-you">
              {alsoNeedYou} more {alsoNeedYou === 1 ? 'number needs' : 'numbers need'} you
            </span>
          ) : null}
        </td>
        <td className={`${CELL} text-right sm:pr-4`}>
          {rest.length > 0 ? (
            <button
              type="button"
              aria-expanded={open}
              onClick={() => setOpen((o) => !o)}
              className="inline-flex min-h-8 items-center gap-1 rounded-sm border border-edge-subtle bg-surface-raised px-2 text-xs font-medium whitespace-nowrap text-fg-secondary hover:bg-surface-overlay hover:text-fg focus-visible:ring-2 focus-visible:ring-focus focus-visible:outline-none max-sm:min-h-10"
              data-testid="promises-show-more"
            >
              {rest.length} more
              <span className="sr-only">{` ${rest.length === 1 ? 'number' : 'numbers'}: ${row.promise} ${tile.name}`}</span>
              <span aria-hidden className={`inline-flex motion-safe:transition-transform ${open ? 'rotate-90' : ''}`}><IconChevronRight size={14} /></span>
            </button>
          ) : null}
        </td>
      </tr>
      {open
        ? rest.map((n) => (
            <tr key={n.id} className="align-top hover:bg-surface-hover max-sm:block max-sm:py-1.5" data-testid="promises-row" data-metric={n.id} data-number-state={n.users.state}>
              <td className={`${CELL} text-fg sm:pl-11`}><NumberName n={n} className="text-sm text-fg" /></td>
              <NumberCells n={n} trend={trendOf(n)} />
              <td colSpan={2} className={`${CELL} font-medium ${TILE_TONE[n.users.state].ink} sm:pr-4`} data-label="State: ">
                {TILE_STATE_TEXT[n.users.state]}
                {n.users.reason && (n.users.stale || n.users.state === 'not_measured' || n.users.state === 'cant_tell' || n.users.state === 'needs_you') ? (
                  // Why it needs you, or why it cannot be judged, in full; why nothing was measured, on one line.
                  <span className={`block font-normal text-fg-secondary ${n.users.state === 'not_measured' ? 'truncate text-2xs' : 'text-xs'}`} title={n.users.reason}><Why reason={n.users.reason} /></span>
                ) : null}
              </td>
            </tr>
          ))
        : null}
    </tbody>
  )
}

/** A reason in its words; "Count visits is switched off" goes to the switch. */
function Why({ reason }: { reason: string }) {
  const projectId = useActiveProjectId()
  if (reason !== VISITS_OFF || !projectId) return <>{reason}</>
  return <Link to={countVisitsHref(projectId)} className="text-link hover:underline">{reason}</Link>
}

/** The number's own name, its definition behind the (i), and a finding about it in a sentence. */
function NumberName({ n, className }: { n: NumberRow; className: string }) {
  const { users, finding } = n
  return (
    <>
      <span className={`inline-flex items-center gap-1 ${className}`} data-meta>
        {users.short}
        {/* The definition behind the (i), not in the column (owner's review r5, 2026-12-17). */}
        {users.label !== users.short ? <InfoHint content={users.label} /> : null}
      </span>
      {finding ? <span className="block text-xs text-fg-secondary" data-testid="promises-finding">{finding}</span> : null}
    </>
  )
}

/** Your users, Everyone, Target, Window, Newest data: the same five cells for every number. */
function NumberCells({ n, trend = null }: { n: NumberRow; trend?: ReactNode }) {
  const { users, everyone } = n
  const isDebt = users.scope != null
  const fact = users.fact ? factAttrs(users.fact.id, users.fact.value) : {}
  return (
    <>
      {!isDebt && countsReports(users.populationKind) ? (
        <>
          <td className={`${CELL} tabular-nums text-fg`} data-label={`${REPORTER_GROUP.end_user}: `} data-testid="promises-users" {...fact}>
            {valueCell(users)}
            {trend}
          </td>
          <td className={`${CELL} tabular-nums text-fg`} data-label="Everyone: " data-testid="promises-everyone">
            {everyone ? valueCell(everyone, { sayWhy: true }) : <span className="text-fg-secondary">Counts {populationWords(users.populationKind).toLowerCase()} only</span>}
          </td>
        </>
      ) : (
        <td colSpan={2} className={`${CELL} tabular-nums text-fg`} data-testid="promises-all-activity" {...fact}>
          {isDebt ? (users.value ?? '—') : valueCell(users)}
          {/* Both columns in one cell already says "all activity in this app"; any other scope is drawn. */}
          {users.state !== 'planned' ? (
            <span className={!isDebt && users.population === populationWords('all_activity') ? 'sr-only' : 'text-2xs text-fg-faint'} data-meta> · {users.scope?.short ?? users.population}</span>
          ) : null}
          {trend}
        </td>
      )}
      <td className={`${CELL} ${META}`} data-meta data-label="Target: ">{users.target ?? <NoTarget />}</td>
      <td className={`${CELL} ${META}`} data-meta data-label="Window: ">{isDebt ? 'held fixes 30 days, open held pull requests 60 days' : users.state === 'planned' ? '' : windowWords(users.windowDays, users.windowFrom)}</td>
      <td className={`${CELL} ${META}`} data-meta data-label="Newest data: ">{isDebt ? 'read now' : users.newestAt ? consoleDate(users.newestAt) : users.state === 'planned' ? '' : 'none yet'}</td>
    </>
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
