/**
 * FILE: apps/admin/src/components/judge/PromiseHealthSection.tsx
 * PURPOSE: The Judge page's "Promise health" (owner's review 2026-12-09, P1-8; ADR 0131): one
 *          row per promise N1–N7 with its status word, then each of its numbers with its value and
 *          whether anything computes it yet. A number nothing computes says "Planned": it is listed
 *          but never counted for or against its promise (D15 rev 2, lead on the owner's delegation,
 *          2026-12-10); a computed number with no value in the last 7 days reads Not checked
 *          (statusWords.ts), so an empty week never looks like a good one. Breakdown numbers say how
 *          many are first reads and how many were checked (review r3 P0-1.3).
 *
 *          Its own read (GET /v1/admin/projects/:id/promise-health), so the Judge page's other
 *          calls stay as they are.
 *
 *          Review r7: Home's "Your users / Everyone" switch (experienceView.ts HEAT_SCOPES), Your
 *          users by default; the server sends both counts in one answer, so switching reads
 *          nothing (S2). On the Mushi Mushi app itself (isMushiSelfProject) it asks for N4's
 *          "Mushi Mushi's own displays" too (S1).
 *
 *          Review r4 P0-2 (2026-12-15): N4 read "Meets target" on Home and "Not checked" here. Each
 *          promise's state is now the one lib/promiseTiles.ts works out (promiseTile), in the same
 *          words and marks as Home and Promises (T13); this section no longer has its own three words.
 *
 *          2026-12-24 (owner: "some uiux are weird"): about 40 numbers in one block became a list of
 *          the promises, each with its state and one number, and the picked one's numbers beside it.
 *          Every number is still here: what has no value is folded under the one reason they share.
 */

import { Sign } from '../signal/Sign'
import { TONE_MARK } from '../signal/StatusGlyph'
import { Fragment, useState, type CSSProperties } from 'react'
import { Section, SegmentedControl } from '../ui'
import { InfoHint } from '../ui/fields'
import { StatusWord } from '../ui/StatusWord'
import { debtNumber, leadNumber, promiseTile, TILE_STATE_TEXT, TILE_CHAR, TILE_SIGN, TILE_TONE, tileStateWords } from '../../lib/promiseTiles'
import type { AttentionSummary } from '../../lib/attention'
import { usePageData } from '../../lib/usePageData'
import { factAttrs } from '../../lib/facts'
import { HEAT_SCOPES, type HeatScope } from '../../lib/experienceView'
import { isMushiSelfProject } from '../../lib/projectMushiEnv'
import {
  PROMISE_LINE,
  PROMISE_NAME,
  isPlanned,
  metricFact,
  metricFinding,
  compactReason,
  metricLabel,
  metricNote,
  metricShortLabel,
  metricPopulation,
  metricScope,
  metricSplit,
  metricValue,
  noUserReportsLine,
  promiseOwnerPath,
  withOwner,
  type PromiseHealthData,
  type PromiseOwnerData,
  type PromiseHealthMetric,
  type PromiseHealthRow,
} from '../../lib/promiseHealth'

export function PromiseHealthSection({ projectId }: { projectId: string | null }) {
  const path = projectId ? `/v1/admin/projects/${projectId}/promise-health${isMushiSelfProject(projectId) ? '?own_displays=1' : ''}` : null
  const q = usePageData<PromiseHealthData>(path)
  const owner = usePageData<PromiseOwnerData>(promiseOwnerPath(projectId))
  if (!projectId || (!q.data && !q.error)) return null
  return <PromiseHealthView data={withOwner(q.data, owner.data)} failed={Boolean(q.error) && !q.data} />
}

const POPULATION_SHORT = { your_users: 'Users', everyone: 'Everyone', all_activity: 'All activity' } as const

/**
 * Whose rows and how far back, as a short chip ("Users · 7 days · 3 reports"); the full words stay
 * for screen readers and in the tooltip (owner, 2026-12-15: "text walls"; review 2026-12-16: in words,
 * never codes like "7d · n3").
 */
function compactScope(m: PromiseHealthMetric): string {
  if (!m.computed) return ''
  const parts: string[] = [POPULATION_SHORT[metricPopulation(m)]]
  if (typeof m.windowDays === 'number') parts.push(`${m.windowDays} ${m.windowDays === 1 ? 'day' : 'days'}`)
  if (m.audience && typeof m.reports === 'number' && m.reports > 0) parts.push(`${m.reports} ${m.reports === 1 ? 'report' : 'reports'}`)
  return parts.join(' · ')
}

/** The attributes the unread-value guard, the facts check and the tests read off a number. */
function metricAttrs(m: PromiseHealthMetric) {
  const planned = isPlanned(m)
  const fact = planned ? null : metricFact(m)
  return {
    'data-testid': 'promise-health-metric',
    'data-metric': m.id,
    'data-computed': m.computed ? 'yes' : 'no',
    'data-planned': planned ? 'yes' : 'no',
    'data-population': metricPopulation(m),
    'data-stale': m.stale ? 'yes' : undefined,
    ...(fact ? factAttrs(fact.id, fact.value) : {}),
  }
}

/** The short name is what everyone reads (screen readers too); the full name is its tooltip. */
function MetricName({ m }: { m: PromiseHealthMetric }) {
  const full = metricLabel(m.id)
  const short = metricShortLabel(m.id)
  return short === full ? <span>{full}</span> : <span title={full} data-testid="promise-health-name" data-full={full}>{short}</span>
}

const NUMBER_ROW = 'grid gap-x-4 gap-y-0.5 py-2 text-sm @lg/numbers:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]'

/** A number with a value: its name, the value with what it leaves out, and whose rows it counts. */
function MetricLine({ m, noUserReportsSaid, sharedScope }: { m: PromiseHealthMetric; noUserReportsSaid: boolean; sharedScope: string | null }) {
  const scope = metricScope(m)
  const split = metricSplit(m)
  const note = metricNote(m)
  const finding = metricFinding(m)
  return (
    // mushi-mushi-allowlist: name column / value column, so the values of a promise start at one x
    <li className={NUMBER_ROW} {...metricAttrs(m)}>
      <span className="text-fg-secondary">
        <MetricName m={m} />
      </span>
      <span className="flex min-w-0 flex-wrap items-baseline gap-x-2">
        {/* The value keeps its reason on screen ("Not measured: …", #1495 T6): a compact chip, full words on hover. */}
        <ReasonText text={metricValue(m, undefined, { noUserReportsSaid })} className={`font-semibold tabular-nums ${m.state === 'needs_you' ? 'text-danger' : 'text-fg'}`} />
        {split ? <span className="tabular-nums text-fg-secondary" data-testid="promise-health-split">{split}</span> : null}
        {note ? <ReasonText text={note} className="text-fg-secondary" data-testid="promise-health-note" /> : null}
        {finding ? <FindingChip m={m} finding={finding} /> : null}
        {/* Full words for screen readers (and the tests); a short line on screen, once per promise when shared. */}
        {scope ? <span className="sr-only" data-testid="promise-health-scope">({scope})</span> : null}
        {scope && compactScope(m) !== sharedScope ? (
          <span aria-hidden className="text-xs tabular-nums text-fg-secondary" title={scope}>{compactScope(m)}</span>
        ) : null}
      </span>
    </li>
  )
}

/** Numbers with no value, under the one reason they share: said once, not once per number. */
function UnmeasuredGroup({ reason, metrics, noUserReportsSaid }: { reason: string; metrics: PromiseHealthMetric[]; noUserReportsSaid: boolean }) {
  const scopes = [...new Set(metrics.map(compactScope))]
  const shared = metrics.length > 1 && scopes.length === 1 ? scopes[0] : null
  return (
    <li className={NUMBER_ROW} data-testid="promise-health-unmeasured">
      <span className="flex items-baseline gap-1.5 text-fg-secondary">
        <Sign char="○" textless />
        <span className="min-w-0">
          {reason}
          {shared ? <span aria-hidden className="block text-xs">{shared}</span> : null}
        </span>
      </span>
      <ul className="flex flex-col gap-0.5">
        {metrics.map((m) => (
          <li key={m.id} className="text-fg" {...metricAttrs(m)}>
            <MetricName m={m} />
            {isPlanned(m) ? null : (
              <>
                <span className="sr-only">: {metricValue(m, undefined, { noUserReportsSaid })}</span>
                <span className="sr-only" data-testid="promise-health-scope">({metricScope(m)})</span>
                {shared ? null : <span aria-hidden className="ml-2 text-xs text-fg-secondary" title={metricScope(m)}>{compactScope(m)}</span>}
              </>
            )}
          </li>
        ))}
      </ul>
    </li>
  )
}

/**
 * A value or note. A state line ("Not measured: nothing to count in the last 7 days") draws as an
 * outlined chip with the state and a short reason; the full sentence is the chip's tooltip and is
 * read by screen readers. Anything else is plain text.
 */
function ReasonText({ text, className, 'data-testid': testId }: { text: string; className: string; 'data-testid'?: string }) {
  const short = compactReason(text)
  if (!short) return <span className={className} data-testid={testId}>{text}</span>
  const needs = short.state === 'Needs you'
  // The glyph is drawn by CSS, so the chip's text stays the state line itself.
  const chip = `inline-flex items-center rounded-sm border px-1 text-2xs before:mr-1 ${needs ? "border-danger/50 text-danger before:content-['▲']" : "border-edge-subtle text-fg-secondary before:content-['○']"}`
  const compact = `${short.state}: ${short.reason}`
  if (compact === text) return <span className={chip} title={text} data-testid={testId}>{text}</span>
  return (
    // The compact line is what everyone reads, screen readers and the unread-value guard too; the full
    // sentence is its tooltip.
    <span className={chip} title={text} data-testid={testId} data-full={text}>
      {compact}
    </span>
  )
}

/** The unclear-vs-clear finding as two numbers; the finding sentence is its tooltip and screen-reader text. */
function FindingChip({ m, finding }: { m: PromiseHealthMetric; finding: string }) {
  const clear = m.detail?.confident_rate
  const pct = (v: number) => `${Math.round(v * 100)}%`
  const visible = m.value != null && clear != null ? `unclear ${pct(m.value)} · clear ${pct(clear)}` : finding
  return (
    <span className="inline-flex items-center gap-1 rounded-sm border border-edge-subtle px-1 text-2xs text-fg" title={finding} data-testid="promise-health-finding">
      Finding: {visible}
    </span>
  )
}

type Tile = ReturnType<typeof promiseTile>

/** The picked promise: its state in the tiles' words, then every number it has. */
function PromiseDetail({ p, tile, noUserReportsSaid, attention }: { p: PromiseHealthRow; tile: Tile; noUserReportsSaid: boolean; attention: AttentionSummary | null }) {
  const debt = p.promise === 'N6' && attention ? debtNumber(attention) : null
  const computed = p.metrics.filter((m) => m.computed && !isPlanned(m))
  const reasonOf = (m: PromiseHealthMetric) => (m.value == null ? compactReason(metricValue(m, undefined, { noUserReportsSaid })) : null)
  const valued = computed.filter((m) => !reasonOf(m))
  // The same "Users · 7 days" under every number is said once, beside the promise (group repeats).
  const chips = [...new Set(valued.map(compactScope))]
  const sharedScope = chips.length === 1 && valued.length > 1 ? chips[0]! : null
  const groups = new Map<string, PromiseHealthMetric[]>()
  for (const m of computed) {
    const r = reasonOf(m)
    if (r) groups.set(`${r.state}: ${r.reason}`, [...(groups.get(`${r.state}: ${r.reason}`) ?? []), m])
  }
  const planned = p.metrics.filter((m) => isPlanned(m) || !m.computed)
  return (
    <div className="@container/numbers flex min-w-0 flex-col gap-2">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5">
        {/* The question itself stands in the row this opens from. */}
        <h3 className="text-base font-semibold text-pretty text-fg">Its numbers</h3>
        {sharedScope ? <span className="text-xs text-fg-secondary">{sharedScope}</span> : null}
      </div>
      <p className={`flex items-baseline gap-1.5 text-sm font-medium ${TILE_TONE[tile.state].ink}`} data-testid="promise-health-state">
        <Sign char={TILE_CHAR[tile.state]} textless className={TONE_MARK[TILE_SIGN[tile.state]]} />
        {/* The section says "no reports from your users" once (r8 #28): the promise then says only its state. */}
        {noUserReportsSaid && tile.state === 'not_measured' ? TILE_STATE_TEXT.not_measured : tileStateWords(tile)}
      </p>
      <ul className="divide-y divide-rule-subtle border-t border-rule-subtle">
        {debt ? (
          <li className={NUMBER_ROW} data-testid="promise-health-metric" data-metric={debt.id} {...(debt.fact ? factAttrs(debt.fact.id, debt.fact.value) : {})}>
            <span className="text-fg-secondary" title={debt.label}>{debt.short}</span>
            <span className="flex min-w-0 flex-wrap items-baseline gap-x-2">
              <span className={`font-semibold tabular-nums ${debt.state === 'needs_you' ? 'text-danger' : 'text-fg'}`}>{debt.value ?? '—'}</span>
              <span className="text-fg-secondary">{debt.target}{debt.reason ? ` · ${debt.reason}` : ''}</span>
            </span>
          </li>
        ) : null}
        {valued.map((m) => (
          <MetricLine key={m.id} m={m} noUserReportsSaid={noUserReportsSaid} sharedScope={sharedScope} />
        ))}
        {[...groups].map(([reason, metrics]) => (
          <UnmeasuredGroup key={reason} reason={reason} metrics={metrics} noUserReportsSaid={noUserReportsSaid} />
        ))}
        {planned.length > 0 ? <UnmeasuredGroup reason="Planned: nothing counts these yet" metrics={planned} noUserReportsSaid={noUserReportsSaid} /> : null}
      </ul>
    </div>
  )
}

/** The list and the picked promise beside it; on a narrow screen the same element opens under its row. */
function PromiseList({ promises, noUserReportsSaid, now, attention, audience }: { promises: readonly PromiseHealthRow[]; noUserReportsSaid: boolean; now: number; attention: AttentionSummary | null; audience: string }) {
  const [picked, setPicked] = useState<string | null>(null)
  const rows = promises.map((p) => ({ p, tile: promiseTile(p, now, undefined, attention) }))
  const order = (t: Tile) => (t.state === 'needs_you' ? 0 : t.state === 'planned' ? 2 : t.state === 'not_measured' ? 3 : 1)
  const sorted = [...rows].sort((a, b) => order(a.tile) - order(b.tile))
  const current = picked ?? sorted[0]?.p.promise
  const unmeasured = sorted.filter((r) => r.tile.state === 'not_measured')
  return (
    <div className="@container/promises">
      <ul
        data-testid="promise-health"
        data-audience={audience}
        style={{ '--promise-rows': `repeat(${sorted.length + (unmeasured.length > 0 ? 1 : 0)}, max-content) minmax(0, 1fr)` } as CSSProperties}
        // mushi-mushi-allowlist: the list column fits a promise's name on two lines, and the open part spans every row
        className="flex flex-col divide-y divide-rule-subtle @3xl/promises:grid @3xl/promises:grid-cols-[20rem_minmax(0,1fr)] @3xl/promises:grid-rows-(--promise-rows) @3xl/promises:divide-y-0"
      >
        {sorted.map(({ p, tile }) => {
          const on = p.promise === current
          const open = on && picked != null
          const lead = leadNumber(tile)
          return (
            <Fragment key={p.promise}>
              {p === unmeasured[0]?.p ? (
                <li className="pt-4 pb-1.5 text-xs font-semibold text-fg-secondary @3xl/promises:col-start-1 @3xl/promises:pr-4" data-testid="promise-health-unmeasured-heading">
                  Not measured
                </li>
              ) : null}
              <li className="min-w-0 @3xl/promises:contents" data-testid="promise-health-row" data-promise={p.promise} data-state={tile.state}>
                <div className="min-w-0 @3xl/promises:col-start-1 @3xl/promises:border-b @3xl/promises:border-rule-subtle">
                  <button
                    type="button"
                    onClick={() => setPicked(open ? null : p.promise)}
                    aria-current={on || undefined}
                    className={`flex min-h-14 w-full min-w-0 items-center gap-3 border-l-2 px-3 py-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand/50 ${
                      on ? 'border-l-accent bg-accent-muted' : 'border-l-transparent hover:bg-surface-overlay/60 forced-colors:border-l-[Canvas]'
                    } ${on && !open ? '@max-3xl/promises:border-l-transparent @max-3xl/promises:bg-transparent' : ''}`}
                    data-testid="promise-health-pick"
                  >
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="text-sm font-semibold text-pretty text-fg">{PROMISE_NAME[p.promise]}</span>
                      <span className="text-sm text-pretty text-fg-secondary" data-testid="promise-health-line">{PROMISE_LINE[p.promise]}</span>
                      {tile.state === 'not_measured' ? null : (
                        <span className="flex flex-wrap items-baseline gap-x-2 text-sm">
                          <span className={`font-medium ${TILE_TONE[tile.state].ink}`}>
                            <Sign char={TILE_CHAR[tile.state]} textless className={`mr-1.5 ${TONE_MARK[TILE_SIGN[tile.state]]}`} />
                            {TILE_STATE_TEXT[tile.state]}
                          </span>
                          {lead?.value ? (
                            <span className="text-fg-secondary" data-testid="promise-health-lead">
                              {lead.short} <span className="font-semibold text-fg tabular-nums">{lead.brief ?? lead.value}</span>
                            </span>
                          ) : null}
                        </span>
                      )}
                    </span>
                    <span aria-hidden="true" className={`shrink-0 text-fg-muted @3xl/promises:hidden ${open ? 'rotate-90' : ''}`}>
                      ›
                    </span>
                  </button>
                </div>
                <div
                  hidden={!on}
                  className={`min-w-0 py-4 @3xl/promises:col-start-2 @3xl/promises:row-span-full @3xl/promises:row-start-1 @3xl/promises:border-l @3xl/promises:border-rule-subtle @3xl/promises:py-2 @3xl/promises:pl-6 ${on && !open ? '@max-3xl/promises:hidden' : ''}`}
                >
                  <PromiseDetail p={p} tile={tile} noUserReportsSaid={noUserReportsSaid} attention={attention} />
                </div>
              </li>
            </Fragment>
          )
        })}
      </ul>
    </div>
  )
}

/** @internal Exported for tests: the section for a given answer. */
export function PromiseHealthView({ data, failed = false, now = Date.now() }: { data: PromiseHealthData | null; failed?: boolean; now?: number }) {
  const [scope, setScope] = useState<HeatScope>('users')
  // An older server sends one count over every report and no switch.
  const canSwitch = Boolean(data?.everyone)
  const promises = data ? (scope === 'everyone' && data.everyone ? data.everyone : data.promises) : []
  // Said once for the whole section, not under each number (review r8 #28).
  const noUserReports = noUserReportsLine(promises, { canSwitch })
  return (
    <Section
      title="Experience goals"
      action={
        canSwitch ? (
          <SegmentedControl<HeatScope> size="sm" value={scope} options={HEAT_SCOPES} onChange={setScope} ariaLabel="Whose reports to count" />
        ) : undefined
      }
    >
      {/* The how-to-read sits in a tooltip: a 76-word paragraph led this section (owner, 2026-12-15). */}
      <p className="mb-1 flex items-center gap-1 text-sm text-fg-secondary" data-testid="promise-health-legend">
        <span>Last {data?.freshDays ?? 7} days, unless a number says otherwise</span>
        <InfoHint
          content={`Each goal, the numbers that check it, and whether each produced a value in the last ${data?.freshDays ?? 7} days. A planned number is listed but not counted. A first read is Mushi Mushi's quick sort of a report that nobody has checked yet. Each number says whose rows it counts. Numbers are counted when you open this page; the grader's and the nightly ones say when they last ran.${canSwitch ? (scope === 'users' ? " Numbers from reports count your app's users only." : " Numbers from reports count everyone's: your team's, agents' and machines' too.") : ''}`}
        />
      </p>
      {failed || !data ? (
        <div className="flex items-center gap-2 text-sm" data-testid="promise-health-failed">
          <StatusWord state="not_checked" />
          <span className="text-fg-secondary">The experience goals could not be read. Refresh the page to try again.</span>
        </div>
      ) : (
        <>
          {noUserReports ? (
            <p className="mb-3 max-w-prose text-sm text-fg-secondary" data-testid="promise-health-no-user-reports">
              <span>{noUserReports}</span>
            </p>
          ) : null}
          <PromiseList promises={promises} noUserReportsSaid={noUserReports != null} now={now} attention={data?.attention ?? null} audience={canSwitch ? scope : 'everyone'} />
        </>
      )}
    </Section>
  )
}
