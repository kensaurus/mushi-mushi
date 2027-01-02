/**
 * FILE: apps/admin/src/pages/GrowthPage.tsx
 * PURPOSE: Operator-only company funnel — activated external projects per
 *          week, stage-by-stage drop-off, and a split by signup source.
 *
 * Data: GET /v1/admin/growth/funnel?weeks=8&source=all|<signup_source>
 *       (operator-only; 403 otherwise). Shape: { weeks[], by_source[], generated_at }.
 *       The daily scorecard above it (cookieless page views, signups and
 *       activated organizations per day and by ?src=) reads
 *       GET /v1/admin/growth/daily (components/growth/DailyScorecard.tsx).
 * Auth: jwtAuth + entitlements `operator` flag (useEntitlements().isOperator).
 * Nav: navRegistry 'nav:growth', sectionId 'check', operatorOnly.
 *
 * Stage order mirrors packages/core/src/analytics-taxonomy.ts:
 *   visits → signups → projects → keys → sdk_installed → activated
 *   (first_report_received) → fix_pulled → habit → paid.
 */

import { Fragment, useEffect, useState } from 'react'
import { usePageData } from '../lib/usePageData'
import { usePageCopy } from '../lib/copy'
import { useEntitlements } from '../lib/useEntitlements'
import { PAGE_CONTENT_STACK, TOP_LINE_CLASS } from '../lib/pageLayout'
import {
  Btn,
  Card,
  EmptyState,
  FreshnessPill,
  Loading,
  PanelGroup,
  Section,
  SelectField,
  StatCard,
  StatGrid,
} from '../components/ui'
import { PageHeaderBar } from '../components/PageHeaderBar'
import { PagePosture, POSTURE_PRIORITY } from '../components/PagePosture'
import { PageLoadError } from '../components/PageLoadError'
import { LineSparkline } from '../components/charts'
import { DailyScorecard } from '../components/growth/DailyScorecard'
import { headlineAllZero, isAllZero, orderWeeksAscending, shortDateTime, splitEmptyWeeks, stagesWithData } from '../lib/growthView'
import { consoleDate } from '../lib/format'

// ─── Types ────────────────────────────────────────────────────────────────────

const STAGES = [
  'visits',
  'signups',
  'projects',
  'keys',
  'sdk_installed',
  'activated',
  'fix_pulled',
  'habit',
  'paid',
] as const

type StageKey = (typeof STAGES)[number]

const STAGE_LABEL: Record<StageKey, string> = {
  // Cookieless page views without referrer spam since 20261114090000, not
  // people (the counter keeps no visitor id). The consented measure is
  // visits_consented in the RPC.
  visits: 'Page views',
  signups: 'Signups',
  projects: 'Projects',
  keys: 'Keys',
  sdk_installed: 'SDK installed',
  activated: 'Activated',
  fix_pulled: 'Fix pulled',
  habit: 'Habit',
  paid: 'Paid',
}

// Stages that count views rather than people: the next stage's share of
// them is no drop-off (47 views and 1 signup is not 98% of visitors lost).
const COUNTS_VIEWS: ReadonlySet<StageKey> = new Set(['visits'])

interface FunnelWeek extends Record<StageKey, number> {
  /** ISO week start (YYYY-MM-DD), as company_funnel_weekly returns it. */
  week_start: string
}

interface FunnelSource {
  source: string
  signups: number
  activated: number
}

/** Sign-up to A1 (your own report diagnosed) for accounts created in the window (ADR 0075 §10). */
interface FunnelActivation {
  window_days: number
  accounts: number
  reached_a1: number
  median_minutes_to_a1: number | null
  /** ADR 0128: the same measure per starting point ('none' = not picked). Absent on older servers. */
  by_goal?: Array<{ goal: string; accounts: number; reached_a1: number; median_minutes_to_a1: number | null }>
}

/** Starting points as the first-run question words them (ADR 0128), short. */
const GOAL_LABEL: Record<string, string> = {
  web: 'Web app',
  pr_check: 'Pull request checks',
  mobile: 'Mobile',
  agent: 'Coding agent',
  self_host: 'Own server',
  explore: 'Just looking',
  none: 'Not picked',
}

interface GrowthFunnel {
  weeks: FunnelWeek[]
  by_source: FunnelSource[]
  /** Absent on older servers; null when the read failed. */
  activation?: FunnelActivation | null
  generated_at: string
}

const WEEKS = 8
const ALL_SOURCES = 'all'

// ─── Page ────────────────────────────────────────────────────────────────────

export function GrowthPage() {
  const copy = usePageCopy('/growth')
  const ent = useEntitlements()
  const [source, setSource] = useState<string>(ALL_SOURCES)
  // Sources seen so far — keeps the select stable while a filtered response
  // only echoes the selected source back.
  const [knownSources, setKnownSources] = useState<string[]>([])
  const [showEmptyWeeks, setShowEmptyWeeks] = useState(false)

  const path = ent.isOperator
    ? `/v1/admin/growth/funnel?weeks=${WEEKS}&source=${encodeURIComponent(source)}`
    : null
  const {
    data,
    loading,
    error,
    errorCode,
    requestId,
    errorEndpoint,
    isValidating,
    lastFetchedAt,
    reload,
  } = usePageData<GrowthFunnel>(path, { scope: 'none' })

  const bySource = data?.by_source
  useEffect(() => {
    if (!bySource || bySource.length === 0) return
    setKnownSources((prev) => {
      const merged = Array.from(new Set([...prev, ...bySource.map((s) => s.source)])).sort()
      return merged.length === prev.length ? prev : merged
    })
  }, [bySource])

  if (ent.loading && !ent.isOperator) {
    return <Loading text="Checking access…" />
  }

  if (!ent.isOperator) {
    return (
      <div className={PAGE_CONTENT_STACK} data-testid="mushi-page-growth">
        <div className={TOP_LINE_CLASS.page}>
          <PageHeaderBar
            strip="hub"
            title={copy?.title ?? 'Growth'}
            description="Activated external projects per week."
          />
        </div>
        <Card className="px-4 py-10">
          <EmptyState
            title="Operators only"
            description="The company growth funnel is visible to Mushi Mushi operators. Your account can still see per-project activity."
            hints={['Open Activity for the project-level view of sessions and users.']}
          />
        </Card>
      </div>
    )
  }

  // Oldest → newest whatever order the server sends (it sends newest first):
  // the tiles read the current week, the chart runs left → right in time.
  const weeks = orderWeeksAscending(data?.weeks ?? [])
  const latest = weeks.length > 0 ? weeks[weeks.length - 1] : null
  // Columns that are 0 in every week say nothing (Fix pulled, Habit, Paid today).
  const shownStages = stagesWithData(STAGES, weeks)
  const activatedSeries = weeks.map((w) => w.activated ?? 0)
  // Newest first in the table; weeks with 0 in every column wait behind a toggle.
  const { filled: filledWeeks, empty: emptyWeeks } = splitEmptyWeeks([...weeks].reverse(), shownStages)
  const tableWeeks = showEmptyWeeks ? [...weeks].reverse() : filledWeeks
  const signupsInWindow = sum(weeks.map((w) => w.signups ?? 0))

  return (
    <div className={PAGE_CONTENT_STACK} data-testid="mushi-page-growth">
      <div className={TOP_LINE_CLASS.page}>
        <PageHeaderBar
          strip="hub"
          title={copy?.title ?? 'Growth'}
          description={
            copy?.description ??
            'Activated external projects per week — the company funnel from visit to paid, by signup source.'
          }
          helpTitle={copy?.help?.title ?? 'About Growth'}
          helpWhatIsIt={
            copy?.help?.whatIsIt ??
            'Weekly counts for every funnel stage across all external projects. "Activated" means a project received its first SDK-originated report.'
          }
          helpUseCases={
            copy?.help?.useCases ?? [
              'Spot the stage with the biggest week-over-week drop-off',
              'Compare activation rate by signup source before spending on a channel',
              'Track whether paid follows activation with a lag',
            ]
          }
          helpHowToUse={
            copy?.help?.howToUse ??
            'Pick a source to filter the weekly table. Drop-off is measured between adjacent stages within the same week, from Signups on: page views are not people.'
          }
        >
          <FreshnessPill at={lastFetchedAt} isValidating={isValidating} />
          <Btn kind="bring" glyph="refresh" size="sm" variant="ghost" onClick={reload} loading={isValidating}>
            Refresh
          </Btn>
        </PageHeaderBar>
      </div>

      <PagePosture
        slots={[
          {
            priority: POSTURE_PRIORITY.heroOrSnapshot,
            show: Boolean(latest),
            // Four 0 tiles said one thing four times: one line instead, with
            // the window's signups so it is not a dead end (round-3 sweep 2026-11-19).
            children: latest && headlineAllZero(latest) ? (
              <Card className="px-3 py-2 text-sm text-fg-muted" data-testid="growth-week-empty">
                No signups, projects, activations or payments this week
                {signupsInWindow > 0 ? ` · ${fmt(signupsInWindow)} signups in the last ${weeks.length} weeks` : ''}.
              </Card>
            ) : latest ? (
              <StatGrid>
                <StatCard
                  label="Signups this week"
                  value={fmt(latest.signups)}
                  detail={`week of ${shortWeek(latest.week_start)}`}
                  trend={weeks.map((w) => w.signups ?? 0)}
                />
                <StatCard
                  label="Projects"
                  value={fmt(latest.projects)}
                  detail={pctDetail(latest.projects, latest.signups, 'of signups')}
                  trend={weeks.map((w) => w.projects ?? 0)}
                />
                <StatCard
                  label="Activated"
                  value={fmt(latest.activated)}
                  detail={pctDetail(latest.activated, latest.projects, 'of projects')}
                  trend={weeks.map((w) => w.activated ?? 0)}
                />
                <StatCard
                  label="Paid"
                  value={fmt(latest.paid)}
                  detail={pctDetail(latest.paid, latest.activated, 'of activated')}
                  trend={weeks.map((w) => w.paid ?? 0)}
                />
              </StatGrid>
            ) : null,
          },
        ]}
      />

      <DailyScorecard />

      {data?.activation && <SignupToA1Line a={data.activation} />}

      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="w-full max-w-xs">
          <SelectField
            label="Signup source"
            id="growth-source"
            value={source}
            onChange={(e) => setSource(e.target.value)}
          >
            <option value={ALL_SOURCES}>All sources</option>
            {knownSources.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </SelectField>
        </div>
        {data?.generated_at && (
          <p className="text-xs text-fg-secondary">
            Generated {shortDateTime(data.generated_at)}
          </p>
        )}
      </div>

      {loading && !data && (
        <div className="flex items-center justify-center py-16 text-sm text-fg-secondary">Loading funnel…</div>
      )}
      {error && (
        <PageLoadError
          error={error}
          code={errorCode}
          resource="growth funnel"
          endpoint={errorEndpoint}
          requestId={requestId}
          onRetry={reload}
        />
      )}

      {data && weeks.length === 0 && (
        <Card className="px-4 py-10">
          <EmptyState
            title="No funnel data yet"
            description={
              source === ALL_SOURCES
                ? 'Weekly rows appear once product events and signups have been recorded.'
                : `No signups attributed to "${source}" in the last ${WEEKS} weeks.`
            }
            action={
              source !== ALL_SOURCES ? (
                <Btn kind="open" size="sm" variant="ghost" onClick={() => setSource(ALL_SOURCES)}>
                  Show all sources
                </Btn>
              ) : undefined
            }
          />
        </Card>
      )}

      {data && weeks.length > 0 && latest && (
        <PanelGroup>
          <Section title={`Activated projects — last ${weeks.length} weeks`}>
            {/* No 0–0 chart: one line says nothing was activated (round-2 sweep 2026-11-18). */}
            {isAllZero(activatedSeries) ? (
              <p className="text-xs text-fg-muted" data-testid="growth-activated-empty">
                No project was activated in the last {weeks.length} weeks.
              </p>
            ) : (
              <>
                <LineSparkline
                  values={activatedSeries}
                  xLabels={weeks.map((w) => shortWeek(w.week_start))}
                  height={64}
                  showAxes
                  scaleToData
                  yAxisCaption="Activated"
                  ariaLabel="Activated external projects per week"
                />
                <div className="mt-2 flex flex-wrap gap-4 text-xs text-fg-muted">
                  <span>Peak: {fmt(Math.max(...activatedSeries))}</span>
                  <span>Total: {fmt(sum(activatedSeries))}</span>
                </div>
              </>
            )}
          </Section>

          <Section title="Weekly funnel — drop-off between adjacent stages">
            {/* Phone: each week is a short funnel line; the wide table hid
                every column after Page views behind a sideways scroll
                (round-3 sweep 2026-11-19). */}
            <ul className="divide-y divide-edge-subtle sm:hidden" data-testid="growth-funnel-phone">
              {tableWeeks.map((w) => (
                <li key={w.week_start} className="py-1.5 text-xs">
                  <span className="mr-2 font-medium text-fg">{shortWeek(w.week_start)}</span>
                  <span className="text-fg-muted">
                    {shownStages.map((stage, i) => (
                      // The mark stands outside the unbroken pair, so a long week wraps instead of running off the screen.
                      <Fragment key={stage}>
                        {i === 0 ? '' : COUNTS_VIEWS.has(shownStages[i - 1]) ? ' · ' : ' → '}
                        <span className="whitespace-nowrap">
                          {STAGE_LABEL[stage]} <span className="tabular-nums text-fg">{fmt(w[stage] ?? 0)}</span>
                        </span>
                      </Fragment>
                    ))}
                  </span>
                </li>
              ))}
            </ul>
            <div className="hidden overflow-x-auto sm:block">
              <table className="data-table data-table-flush min-w-4xl">
                <thead>
                  <tr>
                    <th>Week</th>
                    {shownStages.map((stage) => (
                      <th key={stage} className="text-right">
                        {STAGE_LABEL[stage]}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {tableWeeks.map((w) => (
                    <tr key={w.week_start}>
                      <td className="text-fg-muted whitespace-nowrap">{shortWeek(w.week_start)}</td>
                      {shownStages.map((stage) => {
                        const value = w[stage] ?? 0
                        // Drop-off from the funnel's previous stage, hidden or not.
                        const at = STAGES.indexOf(stage)
                        const prev = at > 0 && !COUNTS_VIEWS.has(STAGES[at - 1]) ? (w[STAGES[at - 1]] ?? 0) : null
                        const drop = prev == null ? null : dropOff(prev, value)
                        return (
                          <td key={stage} className="text-right tabular-nums">
                            <div className="text-fg">{fmt(value)}</div>
                            {drop != null && (
                              <div className="text-xs text-fg-secondary">
                                {drop === 0 ? '±0%' : `−${drop}%`}
                              </div>
                            )}
                          </td>
                        )
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-fg-secondary">
              <span>Under each number: share lost from the stage before, same week. Page views count views, not people, so Signups has none. Newest week first.</span>
              {emptyWeeks.length > 0 && (
                <button type="button" className="text-link hover:underline" onClick={() => setShowEmptyWeeks((v) => !v)} data-testid="growth-empty-weeks-toggle">
                  {showEmptyWeeks ? 'Hide empty weeks' : `Show ${emptyWeeks.length} empty ${emptyWeeks.length === 1 ? 'week' : 'weeks'}`}
                </button>
              )}
            </p>
          </Section>

          <Section title="By signup source">
            {data.by_source.length === 0 ? (
              <p className="text-xs text-fg-secondary">No attributed signups in this window.</p>
            ) : (
              <table className="data-table data-table-flush">
                <thead>
                  <tr>
                    <th>Source</th>
                    {/* The window in the header: 6 here is 8 weeks, the tile is this week, the scorecard 14 days. */}
                    <th className="text-right">Signups ({weeks.length} wk)</th>
                    <th className="text-right">Activated ({weeks.length} wk)</th>
                    <th className="text-right">Activation rate</th>
                  </tr>
                </thead>
                <tbody>
                  {[...data.by_source]
                    .sort((a, b) => b.signups - a.signups)
                    .map((row) => (
                      <tr key={row.source}>
                        <td className="text-fg">
                          <button
                            type="button"
                            className="text-left hover:text-accent hover:underline"
                            onClick={() => setSource(row.source)}
                          >
                            {row.source}
                          </button>
                        </td>
                        <td className="text-right tabular-nums text-fg">{fmt(row.signups)}</td>
                        <td className="text-right tabular-nums text-fg">{fmt(row.activated)}</td>
                        <td className="text-right tabular-nums text-fg-muted">
                          {row.signups > 0 ? `${Math.round((row.activated / row.signups) * 100)}%` : '—'}
                        </td>
                      </tr>
                    ))}
                </tbody>
              </table>
            )}
          </Section>
        </PanelGroup>
      )}
    </div>
  )
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function fmt(n: number | null | undefined): string {
  const v = n ?? 0
  if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(1)}M`
  if (v >= 1_000) return `${(v / 1_000).toFixed(1)}k`
  return String(v)
}

function sum(values: number[]): number {
  return values.reduce((a, b) => a + b, 0)
}

/** Percent lost from `prev` to `next`, clamped to [0, 100]; null when prev is 0. */
function dropOff(prev: number, next: number): number | null {
  if (prev <= 0) return null
  return Math.max(0, Math.min(100, Math.round((1 - next / prev) * 100)))
}

/*
 * Drop-off is drawn neutral: losing most visitors before signup is normal
 * attrition, not a failure, and a column of red "−100%" read as an outage
 * (round-2 sweep 2026-11-18).
 */

function pctDetail(part: number | null | undefined, whole: number | null | undefined, suffix: string): string {
  const p = part ?? 0
  const w = whole ?? 0
  if (w <= 0) return suffix
  return `${Math.round((p / w) * 100)}% ${suffix}`
}

/** "2026-09-14" → "14 Sep" (the console's date format). Falls back to the raw label for non-ISO input. */
function shortWeek(week: string): string {
  const d = new Date(`${week}T00:00:00Z`)
  if (Number.isNaN(d.getTime())) return week
  return consoleDate(d, { timeZone: 'UTC' })
}

/** "7.5 min" under 2 hours, "27 hours" under 2 days, else "19 days": it read "28.0k min" (2027-01-02). */
function timeWords(minutes: number): string {
  if (minutes < 120) return `${fmt(minutes)} min`
  const hours = Math.round(minutes / 60)
  return hours < 48 ? `${hours} hours` : `${fmt(Math.round(minutes / 1440))} days`
}

/** ADR 0075 §10's headline measure, target under 10 minutes. */
function SignupToA1Line({ a }: { a: FunnelActivation }) {
  const byGoal = a.by_goal ?? []
  return (
    <>
      <Card className="px-3 py-2 text-sm" data-testid="growth-signup-to-a1">
        <span className="font-medium text-fg">Sign-up to first diagnosis: </span>
        {a.median_minutes_to_a1 === null ? (
          <span className="text-fg-muted">no new account has reached it yet</span>
        ) : (
          <span className="text-fg">median {timeWords(a.median_minutes_to_a1)}</span>
        )}
        <span className="text-fg-muted">
          {' '}
          · {fmt(a.reached_a1)} of {fmt(a.accounts)} accounts from the last {a.window_days} days
        </span>
      </Card>
      {byGoal.length > 0 && (
        <p className="text-xs text-fg-muted" data-testid="growth-signup-to-a1-by-goal">
          By starting point:{' '}
          {byGoal
            .map((g) => `${GOAL_LABEL[g.goal] ?? g.goal} ${g.median_minutes_to_a1 === null ? '–' : timeWords(g.median_minutes_to_a1)} (${fmt(g.reached_a1)} of ${fmt(g.accounts)})`)
            .join(' · ')}
        </p>
      )}
    </>
  )
}
