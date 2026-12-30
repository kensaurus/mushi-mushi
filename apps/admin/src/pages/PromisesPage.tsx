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
 *
 *          2026-12-23: one panel with hairlines between its parts, one drawn sign a state in the bar and
 *          in the table (it had two sets), what the owner sets under the table, and on a phone target,
 *          window and newest data on one line. Between a phone and a wide page the table fits its columns
 *          to their words: at 1024 px its State column was off the screen.
 *
 *          2026-12-25: starts with the first promise that needs you, its number on a ruler with its target
 *          and its 30 days, and the one button that opens it in the table; every row has its ruler too.
 *
 *          2026-12-30: the state stands beside its question, before the numbers it comes from; a value is
 *          heavier than what it rests on; a number with no value has no second dash, and on a phone no line.
 */

import { useEffect, useState, type ReactNode } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { PromiseTrend, PromiseTrendWithDays } from '../components/promises/PromiseTrend'
import { anyKeptDay, trendBar, trendPoints } from '../lib/promiseTrend'
import { Btn, Card, PanelGroup, TargetMeter } from '../components/ui'
import { ProblemRows } from '../components/problems/ProblemRows'
import { StackedShareBar } from '../components/charts/StackedShareBar'
import { Sign } from '../components/signal/Sign'
import { TONE_MARK } from '../components/signal/StatusGlyph'
import { useSettingMarks } from '../lib/settingMarks'
import { NoAppState } from '../components/NoAppState'
import { PAGE_CONTENT_STACK } from '../lib/pageLayout'
import { usePageData } from '../lib/usePageData'
import { useActiveProjectId } from '../components/ProjectSwitcher'
import { PageHeaderBar } from '../components/PageHeaderBar'
import { ReadOnlyLine } from '../components/ReadOnlyLine'
import { PageState } from '../components/PageState'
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
  TILE_CHAR,
  TILE_SIGN,
  TILE_TONE,
  tileNumber,
  type TileNumber,
  type TileState,
  restsOnWords,
  debtNumber,
} from '../lib/promiseTiles'
import { HelpNote } from '../components/ui/HelpNote'
import { goalStateHelp } from '../lib/goalStateHelp'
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
  const [asked, setAsked] = useState<{ promise: string } | null>(null)
  const reload = () => {
    q.reload()
    owner.reload()
    marks.reload()
  }
  const header = (
    <PageHeaderBar
      title={copy?.title ?? 'Experience goals'}
      purpose={copy?.description ?? 'Seven questions about how your app feels to use, each with a number and a target.'}
      contextChip={null}
      helpTitle={copy?.help?.title ?? 'About Experience goals'}
      helpWhatIsIt={copy?.help?.whatIsIt ?? 'Each of the seven questions has numbers; this table shows each one for your users and for everyone.'}
      helpUseCases={copy?.help?.useCases}
      helpHowToUse={copy?.help?.howToUse}
    />
  )
  if (!projectId) {
    return (
      <div className={PAGE_CONTENT_STACK}>
        {header}
        <NoAppState purpose="see how good it feels to use" />
      </div>
    )
  }
  if (q.loading && !q.data) return <PageState><TableSkeleton rows={8} columns={8} label="Loading the goals" /></PageState>
  if (q.error && !q.data) return <PageState><PageLoadError error={q.error} resource="the goal numbers" onRetry={q.reload} /></PageState>
  return (
    <div className={PAGE_CONTENT_STACK} data-testid="mushi-page-promises">
      {header}
      <PanelGroup>
      {data ? (
        // The one that needs you, then how the seven stand.
        <Card className="grid grid-cols-1 gap-x-8 gap-y-3 lg:grid-cols-5">
          <BrokenPromise data={data} now={Date.now()} onOpen={(promise) => setAsked({ promise })} />
          <PromiseStates data={data} now={Date.now()} />
        </Card>
      ) : null}
      {data ? <PromisesTable data={data} now={Date.now()} asked={asked} /> : null}
      {/* What you set comes after what it is about: the promises start on the first screen. */}
      <ReadOnlyLine />
      {data ? (
        <div className="min-w-0 empty:hidden">
          <NorthStarLine projectId={projectId} baseline={data.baseline} editable onSaved={reload} marks={marks.marks} />
          {relabelWords(data.relabel, Date.now()) ? (
            <p className="text-sm text-fg-secondary" data-testid="promises-relabel-note">
              <span aria-hidden>ⓘ </span>
              {relabelWords(data.relabel, Date.now())}
            </p>
          ) : null}
        </div>
      ) : null}
      {data?.attention?.canSet ? <AttentionBudgetDrawer projectId={projectId} attention={data.attention} onSaved={reload} marks={marks.marks} /> : null}
      {data?.canSetTargets ? <PromiseTargetsDrawer projectId={projectId} data={data} onSaved={reload} marks={marks.marks} /> : null}
      </PanelGroup>
    </div>
  )
}

/** The states in the bar's order, worst first. Only what needs you has a colour: the rest is one ink, told apart by its shape. */
const STATE_PARTS: readonly TileState[] = ['needs_you', 'cant_tell', 'no_target', 'partly_checked', 'meets', 'not_measured', 'planned']

/** The bar of a value on its ruler: its state's colour, or grey when it cannot be judged. */
const RULER_FILL: Partial<Record<TileState, string>> = { meets: 'bg-ok', partly_checked: 'bg-ok', needs_you: 'bg-warn' }

/** Where the number stands against its target. Nothing without both: a ruler never invents a scale. */
function Ruler({ n }: { n: TileNumber }) {
  if (!n.meter || n.meter.target == null || !n.target) return null
  return <TargetMeter value={n.meter.value} target={n.meter.target} barClass={RULER_FILL[n.state] ?? 'bg-part-grey-2'} label={`${n.value}, target ${n.target}`} />
}

/** The value and the reason, without where they count when the number's name has said it ("across your 11 apps"). */
function saidOnce(n: TileNumber | null | undefined, reason: string | null | undefined): { value: string | null; reason: string | null } {
  const value = n?.value ?? null
  const where = n?.brief && value ? value.slice(n.brief.length).trim() : ''
  if (!where || !n?.short.includes(where)) return { value, reason: reason ?? null }
  return { value: n.brief ?? value, reason: reason?.replace(`, ${where}`, '') ?? null }
}

/** The first promise that needs you: the page's answer, with its one filled button. Nothing when all are kept. */
function BrokenPromise({ data, now, onOpen }: { data: PromiseHealthData; now: number; onOpen: (promise: string) => void }) {
  const row = data.promises.find((r) => promiseTile(r, now, undefined, data.attention).state === 'needs_you')
  if (!row) return null
  const tile = promiseTile(row, now, undefined, data.attention)
  const n = leadNumber(tile)
  // When the miss is in a number this card does not show, the reason names it, and another number's
  // value and target do not belong beside it ("Target: 2.5 s" stood over missing rage taps).
  const missed = n?.state === 'needs_you' ? n : null
  const title = missed?.value ? `${missed.short}: ${saidOnce(missed, null).value}` : tile.name
  const { reason } = saidOnce(missed, tile.reason)
  const metric = row.metrics.find((m) => m.id === n?.id)
  const points = metric && data.trends && anyKeptDay(data.trends, now) ? trendPoints(data.trends[metric.id], metric.value, now) : []
  return (
    <section aria-label="The goal that needs you" className="min-w-0 lg:col-span-3">
      <ProblemRows
        testId="promises-broken"
        problems={[
          {
            id: row.promise,
            tone: 'warn',
            title,
            detail: [title === tile.name ? null : tile.name, missed?.target ? `Target: ${missed.target}.` : null, reason ? `${reason}.` : null].filter(Boolean).join(' '),
            action: () => (
              <span className="flex flex-wrap items-center gap-x-6 gap-y-3">
                <Btn kind="open" variant="primary" onClick={() => onOpen(row.promise)} data-testid="promises-open-broken">Open this goal</Btn>
                {points.length >= 2 && metric ? (
                  <span className="flex items-center gap-2">
                    <PromiseTrend points={points} unit={metric.unit} bar={trendBar(metric.id, n?.meter)} dotClass="fill-warn" size="wide" />
                    <span className="text-xs text-fg-secondary">{points.length} days</span>
                  </span>
                ) : null}
              </span>
            ),
          },
        ]}
      />
    </section>
  )
}

/** Is it all right? The seven promises by state, as one bar with its key. */
function PromiseStates({ data, now }: { data: PromiseHealthData; now: number }) {
  const states = data.promises.map((row) => promiseTile(row, now, undefined, data.attention).state)
  // "2 Needs you" goes to the first of them: the promises keep their own order below.
  const first = data.promises.find((_, i) => states[i] === 'needs_you')?.promise
  const { search } = useLocation()
  const segments = STATE_PARTS.map((state) => ({
    key: state,
    label: TILE_STATE_TEXT[state],
    value: states.filter((s) => s === state).length,
    to: state === 'needs_you' && first ? `/promises${search}#promise-${first}` : undefined,
    barClass: state === 'needs_you' ? 'bg-warn' : 'bg-part-grey-2',
    textClass: state === 'needs_you' ? 'text-warn' : 'text-fg-secondary',
    glyph: TILE_CHAR[state],
  })).filter((s) => s.value > 0)
  return (
    <div className="min-w-0 space-y-2 lg:col-span-2" data-testid="promises-states">
      <h2 className="section-title">{`How the ${states.length} goals stand`}</h2>
      <StackedShareBar segments={segments} ariaLabel="Goals by state" />
    </div>
  )
}

/**
 * One cell's value and what it rests on ("79% · 14 reports"). No value: Your users' State column says
 * why; the Everyone cell says its own why.
 */
function valueCell(n: TileNumber): string {
  if (n.state === 'planned') return 'Planned'
  if (n.value == null) return '—'
  const parts = [n.value]
  // A registered fact's words already say what it is out of (lib/facts.ts): nothing beside it.
  const rests = n.fact ? null : restsOnWords(n)
  // "3 of 4" has said its total: only the unit is new ("3 of 4 reports", never "3 of 4 · 4 reports").
  const total = / of ([\d,]+)$/.exec(n.value)?.[1]
  if (rests && total && rests === `based on ${total}`) return n.value
  if (rests && total && rests.startsWith(`${total} `)) return `${n.value} ${rests.slice(total.length + 1)}`
  if (rests) parts.push(rests)
  return parts.join(' · ')
}

/** The value, then what it rests on in a lighter ink. */
function ValueWords({ words }: { words: string }) {
  const at = words.indexOf(' · ')
  if (words === '—') return <span className="text-fg-secondary">—</span>
  return at < 0 ? <span className="font-semibold">{words}</span> : (
    <>
      <span className="font-semibold">{words.slice(0, at)}</span>
      <span className="text-xs text-fg-secondary">{words.slice(at)}</span>
    </>
  )
}

/** On a phone a number without a value has no line: its state, just above, says that and why. Everyone keeps its line while Your users has a value: the state speaks for Your users only. */
const NO_LINE = 'max-sm:hidden'

/**
 * One cell. Under 640px the table stacks: each cell is its own line, named by its column (`data-label`)
 * so a phone reads "Target: at least 80%" without the header row.
 */
/** A scope cell (target, window, newest data): metadata at 13 px (ADR 0078), declared with data-meta. */
const NAMED = 'py-2 pr-3 max-sm:py-0.5 max-sm:empty:hidden max-sm:before:text-fg-secondary max-sm:before:content-[attr(data-label)]'
const CELL = `${NAMED} max-sm:block`
/** On a phone the three share a line, and wrap when they must. */
const META_INK = `${NAMED} text-2xs leading-5 text-fg-secondary`
const META = `${META_INK} max-sm:mr-3 max-sm:inline-block`

/** @internal Exported for tests: the table for a given answer at a given time. */
export function PromisesTable({ data, now, asked = null }: { data: PromiseHealthData; now: number; /** The promise the page was just asked to open. */ asked?: { promise: string } | null }) {
  const everyoneById = new Map<string, PromiseHealthMetric>()
  for (const row of data.everyone ?? []) for (const m of row.metrics) everyoneById.set(`${row.promise}:${m.id}`, m)
  return (
    <section aria-label="Goal numbers" className="layout-section @container min-w-0">
      <HelpNote className="mb-2" label="How these numbers are counted" lead={<h2 className="section-title">The number that answers each question</h2>}>
        Counted {consoleDate(data.generatedAt, { time: true })}. {populationWords('your_users')} counts the reports your app’s users sent; {populationWords('everyone')} adds your team, agents and checks. A number not counted from reports spans both columns: it counts {populationWords('all_activity').toLowerCase()}.
      </HelpNote>
      <div className="panel-bleed relative overflow-x-auto">
        {/* Review 2026-12-16: no 896px minimum on a phone; under 640px each row stacks, each cell named. */}
        <table className="w-full text-left text-sm max-sm:block max-sm:px-4 sm:min-w-2xl @4xl:table-fixed" data-testid="promises-table">
          <caption className="sr-only">Each goal’s numbers for your users and for everyone, with target, days counted, newest data and state</caption>
          <thead className="text-2xs text-fg-secondary max-sm:sr-only">
            <tr className="border-y border-rule-subtle bg-surface-root">
              <th scope="col" className="min-w-40 @4xl:w-23/100 py-1.5 pr-3 pl-4 font-semibold">Question and its number</th>
              <th scope="col" className="min-w-28 @4xl:w-17/100 py-1.5 pr-3 font-semibold">State</th>
              <th scope="col" className="@4xl:w-13/100 py-1.5 pr-3 font-semibold">{REPORTER_GROUP.end_user}</th>
              <th scope="col" className="@4xl:w-1/10 py-1.5 pr-3 font-semibold">Everyone</th>
              <th scope="col" className="@4xl:w-11/100 py-1.5 pr-3 font-semibold">Target</th>
              <th scope="col" className="@4xl:w-1/10 py-1.5 pr-3 font-semibold">Counted over</th>
              <th scope="col" className="@4xl:w-7/100 py-1.5 pr-3 font-semibold">Newest data</th>
              <th scope="col" className="py-1.5 pr-4 text-right font-semibold">Other numbers</th>
            </tr>
          </thead>
          {data.promises.map((row) => (
            <PromiseGroup key={row.promise} row={row} data={data} now={now} everyoneById={everyoneById} asked={asked?.promise === row.promise ? asked : null} />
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
function PromiseGroup({ row, data, now, everyoneById, asked }: { asked: object | null; row: PromiseHealthData['promises'][number]; data: PromiseHealthData; now: number; everyoneById: Map<string, PromiseHealthMetric> }) {
  const { hash } = useLocation()
  const [open, setOpen] = useState(hash === `#promise-${row.promise}`)
  useEffect(() => {
    if (!asked) return
    setOpen(true)
    document.getElementById(`promise-${row.promise}`)?.scrollIntoView?.({ block: 'start' })
  }, [asked, row.promise])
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
    if (!m || !data.trends || !anyKeptDay(data.trends, now) || r.users.state === 'planned' || (m.value == null && trendPoints(data.trends[r.id], m.value, now).length === 0)) return null
    return <PromiseTrendWithDays points={trendPoints(data.trends[r.id], m.value, now)} unit={m.unit} bar={trendBar(r.id, r.users.meter)} />
  }
  const leadId = leadNumber(tile)?.id
  const lead = numbers.find((n) => n.id === leadId) ?? numbers[0] ?? null
  const rest = numbers.filter((n) => n !== lead)
  const alsoNeedYou = rest.filter((n) => n.users.state === 'needs_you').length
  const why = saidOnce(lead?.users, tile.reason ?? lead?.users.reason).reason
  // Beside "Can't tell yet" and "Measured, no target": what is missing, and what to do. Nothing for the rest.
  const leadHelp = lead && lead.users.state === tile.state ? goalStateHelp(lead.users) : null
  return (
    <tbody className="scroll-mt-4 border-b border-rule-subtle max-sm:block" id={`promise-${row.promise}`} data-testid="promises-group" data-promise={row.promise} data-state={tile.state}>
      <tr className="align-top max-sm:block max-sm:py-2" data-testid="promises-row" data-metric={lead?.id} data-number-state={lead?.users.state}>
        <th scope="row" className={`${CELL} text-left font-normal sm:pl-4`}>
          <span className="flex items-baseline gap-2">
            <span className="min-w-0">
              <span className="block text-sm font-semibold text-fg">{tile.name}</span>
              {lead ? <NumberName n={lead} className="text-xs text-fg-secondary" /> : null}
            </span>
          </span>
        </th>
        <td className={`${CELL} font-medium ${tone.ink}`} data-label="State: ">
          <StateSign state={tile.state} />
          {why ? <span className="block text-xs font-normal text-pretty text-fg-secondary"><Why reason={why} /></span> : null}
          {leadHelp ? <HelpNote label="What is missing" className="font-normal" data-testid="goal-state-help">{leadHelp.missing} {leadHelp.next}</HelpNote> : null}
        </td>
        {lead ? <NumberCells n={lead} trend={trendOf(lead)} /> : <td colSpan={5} className={CELL}>—</td>}
        <td className={`${CELL} text-right sm:pr-4`}>
          {rest.length > 0 ? (
            <button
              type="button"
              aria-expanded={open}
              onClick={() => setOpen((o) => !o)}
              className="inline-flex min-h-8 items-center gap-1 rounded-sm border border-edge-subtle bg-surface-raised px-2 text-xs font-medium whitespace-nowrap text-fg-secondary hover:bg-surface-overlay hover:text-fg focus-visible:ring-2 focus-visible:ring-focus focus-visible:outline-none max-sm:min-h-10"
              data-testid="promises-show-more"
            >
              {alsoNeedYou > 0 ? <span className="inline-flex" title={`${alsoNeedYou} of them ${alsoNeedYou === 1 ? 'needs' : 'need'} you`} data-testid="promises-also-need-you"><Sign char={TILE_CHAR.needs_you} textless className="text-warn" /></span> : null}
              {rest.length} more<span className="sm:sr-only"> {rest.length === 1 ? 'number' : 'numbers'}</span>
              <span className="sr-only">{`${alsoNeedYou > 0 ? `, ${alsoNeedYou} of them ${alsoNeedYou === 1 ? 'needs' : 'need'} you` : ''}: ${tile.name}`}</span>
              <span aria-hidden className={`inline-flex motion-safe:transition-transform ${open ? 'rotate-90' : ''}`}><IconChevronRight size={14} /></span>
            </button>
          ) : null}
        </td>
      </tr>
      {open
        ? rest.map((n) => ({ n, help: goalStateHelp(n.users) })).map(({ n, help }) => (
            <tr key={n.id} className="align-top hover:bg-surface-hover max-sm:block max-sm:py-1.5" data-testid="promises-row" data-metric={n.id} data-number-state={n.users.state}>
              <td className={`${CELL} text-fg sm:pl-11`}><NumberName n={n} className="text-sm text-fg" /></td>
              <td className={`${CELL} font-medium ${TILE_TONE[n.users.state].ink}`} data-label="State: ">
                <StateSign state={n.users.state} />
                {n.users.reason && (n.users.stale || n.users.state === 'not_measured' || n.users.state === 'cant_tell' || n.users.state === 'needs_you') ? (
                  // Why it needs you, why it cannot be judged, or why nothing was measured: in full.
                  <span className="block text-xs font-normal text-pretty text-fg-secondary"><Why reason={n.users.reason} /></span>
                ) : null}
                {help ? <HelpNote label="What is missing" className="font-normal" data-testid="goal-state-help">{help.missing} {help.next}</HelpNote> : null}
              </td>
              <NumberCells n={n} trend={trendOf(n)} />
              <td className="max-sm:hidden" />
            </tr>
          ))
        : null}
    </tbody>
  )
}

/** A state as it is drawn everywhere: its sign, then its word. */
function StateSign({ state }: { state: TileState }) {
  return (
    <span className="inline-flex items-start gap-1.5">
      <Sign char={TILE_CHAR[state]} textless className={`mt-1 size-3! ${TONE_MARK[TILE_SIGN[state]]}`} />
      {TILE_STATE_TEXT[state]}
    </span>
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
  // A reason the State column gives already is not said twice on a phone.
  const everyoneSaysWhy = !everyone || (everyone.state !== 'planned' && !!everyone.reason && !(users.value == null && everyone.reason === users.reason))
  // "9 of 21": what the others are. Home draws only the confirmed ones, so this is the one place that says it.
  const rest = users.rest ? <span className="block text-xs text-fg-secondary">{users.rest}</span> : null
  return (
    <>
      {!isDebt && countsReports(users.populationKind) ? (
        <>
          <td className={`${CELL} tabular-nums text-fg ${users.value == null ? NO_LINE : ''}`} data-label={`${REPORTER_GROUP.end_user}: `} data-testid="promises-users" {...fact}>
            <ValueWords words={valueCell(users)} />
            {rest}
            {trend}
          </td>
          <td className={`${CELL} tabular-nums text-fg ${everyone?.value == null && !everyoneSaysWhy ? NO_LINE : ''}`} data-label="Everyone: " data-testid="promises-everyone">
            {everyone?.value != null || everyone?.state === 'planned' ? (
              <ValueWords words={valueCell(everyone)} />
            ) : (
              <span className="block text-xs text-pretty text-fg-secondary">
                {everyone ? <><span className="sr-only">Not measured: </span>{everyone.reason ?? '—'}</> : <>Counts {populationWords(users.populationKind).toLowerCase()} only</>}
              </span>
            )}
          </td>
        </>
      ) : (
        <td colSpan={2} className={`${CELL} tabular-nums text-fg ${users.value == null ? NO_LINE : ''}`} data-label="Number: " data-testid="promises-all-activity" {...fact}>
          <ValueWords words={isDebt ? (saidOnce(users, null).value ?? '—') : valueCell(users)} />
          {/* Both columns in one cell already says "all activity in this app"; any other scope is drawn. */}
          {users.state !== 'planned' ? (
            <span className={!isDebt && users.population === populationWords('all_activity') ? 'sr-only' : 'text-2xs text-fg-faint'} data-meta> · {users.scope?.short ?? users.population}</span>
          ) : null}
          {rest}
          {trend}
        </td>
      )}
      <td className={`${META}`} data-meta data-label="Target: ">
        {users.target ?? <NoTarget />}
        <span className="mt-1.5 block max-w-36 empty:hidden"><Ruler n={users} /></span>
      </td>
      <td className={`${META}`} data-meta data-label="Counted over: ">{isDebt ? 'held fixes 30 days, open held pull requests 60 days' : users.state === 'planned' ? '' : windowWords(users.windowDays, users.windowFrom)}</td>
      <td className={!isDebt && !users.newestAt ? `${META_INK} ${NO_LINE}` : META} data-meta data-label="Newest data: ">{isDebt ? 'read now' : users.newestAt ? consoleDate(users.newestAt) : users.state === 'planned' ? '' : 'none yet'}</td>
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
