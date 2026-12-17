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
 */

import { useState } from 'react'
import { Section, SegmentedControl } from '../ui'
import { InfoHint } from '../ui/fields'
import { StatusWord } from '../ui/StatusWord'
import { debtNumber, promiseTile, TILE_STATE_TEXT, TILE_TONE, tileStateWords } from '../../lib/promiseTiles'
import type { AttentionSummary } from '../../lib/attention'
import { usePageData } from '../../lib/usePageData'
import { factAttrs } from '../../lib/facts'
import { HEAT_SCOPES, type HeatScope } from '../../lib/experienceView'
import { isMushiSelfProject } from '../../lib/projectMushiEnv'
import {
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

function MetricLine({ m, noUserReportsSaid, sharedScope }: { m: PromiseHealthMetric; noUserReportsSaid: boolean; sharedScope: string | null }) {
  const scope = metricScope(m)
  const split = metricSplit(m)
  const note = metricNote(m)
  const finding = metricFinding(m)
  const planned = isPlanned(m)
  const fact = planned ? null : metricFact(m)
  return (
    <li
      className="flex flex-wrap items-baseline gap-x-2 text-xs"
      data-testid="promise-health-metric"
      data-metric={m.id}
      data-computed={m.computed ? 'yes' : 'no'}
      data-planned={planned ? 'yes' : 'no'}
      data-population={metricPopulation(m)}
      data-stale={m.stale ? 'yes' : undefined}
      {...(fact ? factAttrs(fact.id, fact.value) : {})}
    >
      {/* A short name on screen; the full name in the tooltip and for screen readers (text walls round 3). */}
      {metricShortLabel(m.id) === metricLabel(m.id) ? (
        <span className="text-fg-secondary">{metricLabel(m.id)}</span>
      ) : (
        // The short name is what everyone reads (screen readers too); the full name is its tooltip.
        <span className="text-fg-secondary" title={metricLabel(m.id)} data-testid="promise-health-name" data-full={metricLabel(m.id)}>
          {metricShortLabel(m.id)}
        </span>
      )}
      {planned ? (
        <span className="text-fg-muted" data-testid="promise-health-planned">Planned</span>
      ) : (
        <>
          {/* The value keeps its reason on screen ("Not measured: …", #1495 T6): a compact chip, full words on hover. */}
          <ReasonText
            text={metricValue(m, undefined, { noUserReportsSaid })}
            className={`font-medium tabular-nums ${m.state === 'needs_you' ? 'text-danger' : 'text-fg'}`}
          />
          {split ? <span className="tabular-nums text-fg-secondary" data-testid="promise-health-split">{split}</span> : null}
          {note ? <ReasonText text={note} className="text-fg-secondary" data-testid="promise-health-note" /> : null}
          {finding ? <FindingChip m={m} finding={finding} /> : null}
          {/* Full words for screen readers (and the tests); a short chip on screen, once per promise when shared. */}
          {scope ? <span className="sr-only" data-testid="promise-health-scope">({scope})</span> : null}
          {scope && compactScope(m) !== sharedScope ? (
            <span aria-hidden className="text-2xs tabular-nums text-fg-muted" title={scope}>{compactScope(m)}</span>
          ) : null}
        </>
      )}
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

/** One promise: its state in the tiles' words and mark (r4 P0-2), then its numbers. */
function PromiseRow({ p, noUserReportsSaid, now, attention }: { p: PromiseHealthRow; noUserReportsSaid: boolean; now: number; attention: AttentionSummary | null }) {
  // The same state as Home and Promises, N6's supervision debt included (owner's console audit, 2026-12-16).
  const tile = promiseTile(p, now, undefined, attention)
  const debt = p.promise === 'N6' && attention ? debtNumber(attention) : null
  const tone = TILE_TONE[tile.state]
  // The same "Users · 7d" under every number is said once, beside the promise (group repeats).
  const chips = [...new Set(p.metrics.filter((m) => m.computed && !isPlanned(m)).map(compactScope))]
  const sharedScope = chips.length === 1 && p.metrics.filter((m) => m.computed && !isPlanned(m)).length > 1 ? chips[0]! : null
  return (
    <li className="py-2" data-testid="promise-health-row" data-promise={p.promise} data-state={tile.state}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className={`text-xs font-medium ${tone.ink}`} data-testid="promise-health-state">
          <span aria-hidden>{tone.mark} </span>
          {/* The section says "no reports from your users" once (r8 #28): the row then says only its state. */}
          {noUserReportsSaid && tile.state === 'not_measured' ? TILE_STATE_TEXT.not_measured : tileStateWords(tile)}
        </span>
        <span className="text-sm font-medium text-fg">{p.promise} {PROMISE_NAME[p.promise]}</span>
        {sharedScope ? <span aria-hidden className="text-2xs tabular-nums text-fg-muted">{sharedScope}</span> : null}
      </div>
      <ul className="mt-1 space-y-0.5 pl-1">
        {debt ? (
          <li className="flex flex-wrap items-baseline gap-x-2 text-xs" data-testid="promise-health-metric" data-metric={debt.id} {...(debt.fact ? factAttrs(debt.fact.id, debt.fact.value) : {})}>
            <span className="text-fg-secondary" title={debt.label}>{debt.short}</span>
            <span className={`font-medium tabular-nums ${debt.state === 'needs_you' ? 'text-danger' : 'text-fg'}`}>{debt.value ?? '—'}</span>
            <span className="text-fg-secondary">{debt.target}{debt.reason ? ` · ${debt.reason}` : ''}</span>
          </li>
        ) : null}
        {p.metrics.map((m) => (
          <MetricLine key={m.id} m={m} noUserReportsSaid={noUserReportsSaid} sharedScope={sharedScope} />
        ))}
      </ul>
    </li>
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
      title="Promise health"
      action={
        canSwitch ? (
          <SegmentedControl<HeatScope> size="sm" value={scope} options={HEAT_SCOPES} onChange={setScope} ariaLabel="Whose reports to count" />
        ) : undefined
      }
    >
      {/* The how-to-read sits in a tooltip: a 76-word paragraph led this section (owner, 2026-12-15). */}
      <p className="mb-1 flex items-center gap-1 text-2xs text-fg-muted" data-testid="promise-health-legend">
        <span>Last {data?.freshDays ?? 7} days · Users / Everyone / All activity</span>
        <InfoHint
          content={`Each promise, the numbers that check it, and whether each produced a value in the last ${data?.freshDays ?? 7} days. A planned number is listed but not counted. A first read is Mushi Mushi's quick sort of a report that nobody has checked yet. Each number says whose rows it counts. Numbers are counted when you open this page; the grader's and the nightly ones say when they last ran.${canSwitch ? (scope === 'users' ? " Numbers from reports count your app's users only." : " Numbers from reports count everyone's: your team's, agents' and machines' too.") : ''}`}
        />
      </p>
      {failed || !data ? (
        <div className="flex items-center gap-2 text-sm" data-testid="promise-health-failed">
          <StatusWord state="not_checked" />
          <span className="text-fg-secondary">Promise health could not be read. Refresh the page to try again.</span>
        </div>
      ) : (
        <>
          {noUserReports ? (
            <p className="mb-2 flex items-center gap-2 text-xs text-fg-secondary" data-testid="promise-health-no-user-reports">
              <StatusWord state="not_checked" />
              <span>{noUserReports}</span>
            </p>
          ) : null}
          <ul className="divide-y divide-edge-subtle" data-testid="promise-health" data-audience={canSwitch ? scope : 'everyone'}>
            {promises.map((p) => (
              <PromiseRow key={p.promise} p={p} noUserReportsSaid={noUserReports != null} now={now} attention={data?.attention ?? null} />
            ))}
          </ul>
        </>
      )}
    </Section>
  )
}
