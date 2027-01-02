/**
 * FILE: apps/admin/src/components/ci/CiCostSection.tsx
 * PURPOSE: /ci "Cost and speed" (Plan 022 Phase 7, ADR 0037). What CI costs
 *          and how fast it runs on GitHub-hosted runners versus your own
 *          machines: included minutes per GitHub account, the per repo ×
 *          runner table, your machines' busy time, speed measured on jobs
 *          that passed on both, what-ifs, why it costs what it costs, and
 *          cost advice. On top, the real bill from GitHub (CiBillCard,
 *          GET /v1/admin/ci/bill). Read-only: nothing here changes where CI runs.
 *
 *          Bucket B under ADR 0016: it sits below "Speed it up", never the
 *          top of /ci. Data: GET /v1/admin/ci/compare (same scope as the
 *          overview).
 */

import { useState } from 'react'
import { Link } from 'react-router-dom'
import type { CiCompare } from '../../lib/ciCompareTypes'
import { formatDelta, formatMinutes, formatMoney, formatPercent } from '../../lib/ciCompareView'
import { formatSeconds } from '../../lib/ciView'
import { usePageData } from '../../lib/usePageData'
import { useReadTimedOut } from '../../lib/ciReadTimeout'
import { CiNotChecked } from './CiNotChecked'
import { Btn, Callout, ErrorAlert, Loading } from '../ui'
import { IconAlertTriangle, IconCost, IconServer } from '../icons'
import { CiAdviceList } from './CiSections'
import { CiCompareTable } from './CiCompareTable'
import { CiCostExplainer } from './CiCostExplainer'
import { CiBillCard } from './CiBillCard'
import { HelpNote } from '../ui/HelpNote'
import { machineByName, machinePresenceWord, type MachineNow } from '../../lib/ciStatus'
import { consoleDate } from '../../lib/format'

/**
 * A machine's status word, from the one source every CI tab uses: its own heartbeat (the Now
 * board's). GitHub's runner list said overseas-ci "offline" while it ran three jobs: a one-job
 * runner is gone between jobs (2026-11-18). GitHub's flag is the fallback for a machine that
 * never reported in.
 *
 * @internal Exported for tests.
 */
export function costMachineStatus(name: string, githubOnline: boolean | null, machines: readonly MachineNow[]): { word: string; tone: 'ok' | 'warn' | 'muted' } | null {
  const m = machineByName(machines, name)
  if (m) return { word: machinePresenceWord(m), tone: m.stale ? 'warn' : m.running > 0 ? 'ok' : 'muted' }
  // Not listed is not down: a one-job runner is deregistered between jobs (2026-11-18).
  return githubOnline === false ? { word: 'not listed by GitHub now', tone: 'muted' } : null
}

const STATUS_TONE = { ok: 'text-st-running-ink', warn: 'text-warn-foreground', muted: 'text-fg-muted' } as const

const CI_COST_SETTINGS_HREF = '/settings?tab=ci-cost'

function Accounts({ data, scope }: { data: CiCompare; scope: 'project' | 'all' }) {
  if (data.accounts.length === 0) return null
  return (
    <div>
    {/* Scope named: "$200.80 charged" above and "$0.00 a month, estimated" here read as one bill (round 3). */}
    <h3 className="mb-1 text-xs font-semibold text-fg" data-testid="ci-cost-accounts-scope">
      {scope === 'project' ? "Estimate for this app's repos" : "Estimate for every app's repos"}
    </h3>
    <ul className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3" data-testid="ci-cost-accounts">
      {data.accounts.map((a) => {
        const used = a.includedMinutes > 0 ? Math.min(1, a.monthMinutes / a.includedMinutes) : 1
        return (
          <li key={a.owner} className="border-t border-rule-subtle pt-2.5">
            <p className="text-xs font-semibold text-fg">
              {a.owner} <span className="font-normal text-fg-muted">· GitHub {a.plan}</span>
            </p>
            <p className="mt-1 text-lg font-semibold tabular-nums text-fg">
              {formatMoney(a.monthCost, a.currency)}
              <span className="ml-1 text-2xs font-normal text-warn-foreground">a month, estimated</span>
            </p>
            <p className="text-xs text-fg-muted">
              About {formatMinutes(a.monthMinutes)} on {a.privateRepos} private repo{a.privateRepos === 1 ? '' : 's'}; {a.includedMinutes.toLocaleString('en-US')} included
              {a.includedLeft > 0 ? `, ${a.includedLeft.toLocaleString('en-US')} left` : ', all used'}. List price {formatMoney(a.monthListCost, a.currency)}.
            </p>
            <div
              className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-surface-overlay"
              role="meter"
              aria-label={`${a.owner}: included minutes used`}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(used * 100)}
            >
              <div className={`h-full ${used >= 1 ? 'bg-warn' : 'bg-ok'}`} style={{ width: `${Math.round(used * 100)}%` }} />
            </div>
          </li>
        )
      })}
    </ul>
    </div>
  )
}

/**
 * One-job runners GitHub no longer lists, costing nothing: one row for all of them (round 3,
 * 2026-11-19: five "nuc12-oneoff-… not listed by GitHub now · $0.00 a month · 150 W" rows).
 *
 * @internal Exported for tests.
 */
export function foldGoneRunners<M extends { name: string; online: boolean | null; monthEnergyCost: number; monthWearCost: number; monthPlatformFee: number }>(
  machines: readonly M[],
  live: readonly MachineNow[],
): { shown: M[]; gone: M[] } {
  const isGone = (m: M) =>
    costMachineStatus(m.name, m.online, live)?.word === 'not listed by GitHub now' && m.monthEnergyCost + m.monthWearCost + m.monthPlatformFee === 0
  const gone = machines.filter(isGone)
  return gone.length >= 2 ? { shown: machines.filter((m) => !isGone(m)), gone } : { shown: [...machines], gone: [] }
}

/** Machines shown before "Show all": one-job runners that do not group each count as one (2026-11-06: 30+ lines). */
const MACHINES_SHOWN = 6

function Machines({ data, live }: { data: CiCompare; live: readonly MachineNow[] }) {
  const [all, setAll] = useState(false)
  if (data.machines.length === 0) return null
  const { shown: listed, gone } = foldGoneRunners([...data.machines].sort((a, b) => b.busyHours - a.busyHours), live)
  const busiest = listed
  const machines = all ? busiest : busiest.slice(0, MACHINES_SHOWN)
  const hidden = busiest.length - machines.length
  return (
    <div>
      <h3 className="mb-1 text-xs font-semibold text-fg">Your machines</h3>
      {/* text walls round 3: measured vs estimated as two chips; the sentence is their tooltip. */}
      <p
        className="mb-1.5 flex flex-wrap gap-1 text-xs text-fg-muted"
        title={`Busy time is measured (parallel jobs count once). Electricity is the extra draw while busy, from ${data.settings.every((s) => s.source === 'default') ? 'example figures' : 'your figures'}: estimated.`}
      >
        <span className="rounded-sm border border-edge-subtle px-1">busy time: measured</span>
        <span className="rounded-sm border border-edge-subtle px-1">
          electricity: estimated, {data.settings.every((s) => s.source === 'default') ? 'example figures' : 'your figures'}
        </span>
      </p>
      <ul className="flex flex-col divide-y divide-edge-subtle" data-testid="ci-cost-machines">
        {machines.map((m) => {
          const st = costMachineStatus(m.name, m.online, live)
          return (
          <li key={m.name} className="flex flex-wrap items-center gap-x-3 gap-y-0.5 py-1.5 text-xs">
            <IconServer size={14} className="shrink-0 text-brand" />
            <span className="font-medium text-fg">{m.name}</span>
            {st && <span className={`text-2xs ${STATUS_TONE[st.tone]}`} data-testid="ci-cost-machine-status">{st.word}</span>}
            <span className="text-fg-secondary tabular-nums">
              busy {m.busyHours} h ({formatPercent(m.busyShare)})
            </span>
            <span className="text-fg-secondary tabular-nums">wait p95 {formatSeconds(m.queueP95s)}</span>
            <span className="ml-auto tabular-nums text-fg">
              {formatMoney(m.monthEnergyCost + m.monthWearCost + m.monthPlatformFee, m.currency)} a month
            </span>
            <span className="w-full text-2xs text-fg-muted">
              {m.runners.join(', ')} · {m.wattsLoad - m.wattsIdle} W extra under load
            </span>
          </li>
          )
        })}
        {gone.length > 0 && (
          <li className="flex flex-wrap items-center gap-x-3 gap-y-0.5 py-1.5 text-xs" title={gone.map((m) => m.name).join(', ')} data-testid="ci-cost-machines-gone">
            <IconServer size={14} className="shrink-0 text-fg-faint" />
            <span className="font-medium text-fg">{gone.length} one-job runners</span>
            <span className="text-2xs text-fg-muted">not listed by GitHub now</span>
            <span className="ml-auto tabular-nums text-fg">{formatMoney(0, gone[0].currency)} a month</span>
          </li>
        )}
      </ul>
      {(hidden > 0 || all) && (
        <Btn kind="open" glyph="down" size="sm" variant="ghost" onClick={() => setAll((v) => !v)} aria-expanded={all} data-testid="ci-cost-machines-more">
          {all ? 'Show the busiest only' : `Show all ${busiest.length} machines`}
        </Btn>
      )}
    </div>
  )
}

function Speed({ data }: { data: CiCompare }) {
  const measured = data.speed.filter((s) => s.factor != null)
  const thin = data.speed.length - measured.length
  if (data.speed.length === 0) return null
  return (
    <div>
      <h3 className="mb-1 text-xs font-semibold text-fg">Speed: your machine vs GitHub</h3>
      <HelpNote className="mb-1.5">Measured only on jobs that passed on both, with at least 5 runs on each side. Under 1× means your machine is faster.</HelpNote>
      {measured.length > 0 ? (
        <ul className="flex flex-col gap-1 text-xs" data-testid="ci-cost-speed">
          {measured.map((s) => (
            <li key={`${s.repo}|${s.workflow}|${s.job}`} className="flex flex-wrap items-baseline gap-x-2">
              <span className="font-medium text-fg">{s.job}</span>
              <span className="text-2xs text-fg-muted">
                {s.repo} · {s.workflow}
              </span>
              <span className="tabular-nums text-fg-secondary">
                {formatSeconds(s.hostedP50s)} → {formatSeconds(s.selfHostedP50s)}
              </span>
              <span className="font-semibold tabular-nums text-fg">{s.factor}×</span>
              <span className="text-2xs text-fg-muted">
                ({s.hostedSamples} and {s.selfHostedSamples} runs)
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-xs text-fg-muted">Not measured yet: no job has passed 5 times on each side.</p>
      )}
      {thin > 0 && measured.length > 0 && (
        <p className="mt-1 text-xs text-fg-muted">
          {thin} more job{thin === 1 ? '' : 's'} ran on both, with too few passed runs to measure.
        </p>
      )}
    </div>
  )
}

function WhatIfs({ data }: { data: CiCompare }) {
  if (data.whatIfs.length === 0) return null
  return (
    <div>
      <h3 className="mb-1 text-xs font-semibold text-fg">What if</h3>
      <p className="mb-1.5 flex flex-wrap gap-1 text-xs text-fg-muted" title="Estimates for 30 days. Moving a workflow is your decision; this only shows what would change.">
        <span className="rounded-sm border border-edge-subtle px-1">estimated, 30 days</span>
        <span className="rounded-sm border border-edge-subtle px-1">preview only</span>
      </p>
      <ul className="grid gap-2 lg:grid-cols-2" data-testid="ci-cost-whatifs">
        {data.whatIfs.map((w) => {
          const saves = w.monthCostDelta < 0
          const to = w.to.machine ?? w.to.label
          return (
            <li key={w.id} className="flex flex-col gap-1 border-t border-rule-subtle pt-2.5 text-xs">
              <p className="font-medium text-fg">
                Move {w.workflow} in <span>{w.repo}</span> to {w.to.runnerClass === 'github_hosted' ? 'GitHub-hosted' : to}
              </p>
              <p className="tabular-nums">
                <span className={saves ? 'font-semibold text-ok' : 'font-semibold text-fg'}>{formatDelta(w.monthCostDelta, w.currency)}</span>
                <span className="text-fg-muted"> a month ({formatMoney(w.monthCostNow, w.currency)} → {formatMoney(w.monthCostAfter, w.currency)}), {formatMinutes(w.monthMinutesMoved)} move</span>
              </p>
              <p className="text-xs text-fg-secondary">
                Speed: {w.speed.measured ? `${w.speed.factor}× measured (${w.speed.samplesFrom} and ${w.speed.samplesTo} runs)` : 'not measured, assuming the same'}
                {w.targetQueueP95s != null && ` · wait there p95 ${formatSeconds(w.targetQueueP95s)}`}
                {w.targetBusyShareAfter != null && ` · busy ${formatPercent(w.targetBusyShare)} → ${formatPercent(w.targetBusyShareAfter)}`}
              </p>
              {w.stays.length > 0 && (
                <ul className="flex list-disc flex-col gap-0.5 pl-5 text-xs text-fg-muted">
                  {w.stays.map((s) => (
                    <li key={s.job}>
                      <span className="text-fg-secondary">Stays: {s.job}</span> — {s.reason}
                    </li>
                  ))}
                </ul>
              )}
              {w.warnings.map((warn) => (
                <p key={warn} className="flex items-start gap-1 text-xs text-warn-foreground">
                  <IconAlertTriangle size={12} className="mt-px shrink-0" />
                  {warn}
                </p>
              ))}
            </li>
          )
        })}
      </ul>
    </div>
  )
}

export function CiCostSection({
  projectId,
  scope,
  machines = [],
  repoNames,
}: {
  projectId: string | null
  scope: 'project' | 'all'
  machines?: readonly MachineNow[]
  /** Repo slug (lower case) → app name, for the bill's per-repo rows. */
  repoNames?: ReadonlyMap<string, string>
}) {
  const path = scope === 'project' && projectId ? `/v1/admin/ci/compare?project_id=${encodeURIComponent(projectId)}&days=30` : '/v1/admin/ci/compare?days=30'
  const page = usePageData<CiCompare>(path, { scope: scope === 'all' ? 'enumeration' : 'project' })
  const data = page.data
  const wait = useReadTimedOut(page.loading && !data)
  // The measured bill reads its own route: it shows while the estimates load or fail.
  const bill = <CiBillCard projectId={projectId} scope={scope} hideLoader={!data && page.loading && !wait.timedOut} repoNames={repoNames} />

  if (!data) {
    return (
      <div className="flex flex-col gap-4">
        {bill}
        {page.error ? (
          <ErrorAlert title="Cost and speed" message={page.error} onRetry={page.reload} />
        ) : wait.timedOut ? (
          <CiNotChecked
            what="Cost and speed"
            testId="ci-cost-not-checked"
            onRetry={() => {
              wait.restart()
              page.reload()
            }}
          />
        ) : page.loading ? (
          // One loader for the bill and the estimates: the bill card stays quiet while this one spins.
          <Loading text="Working out what CI costs and reading your GitHub bill…" />
        ) : null}
      </div>
    )
  }

  const exampleFigures = data.settings.every((s) => s.source === 'default')
  return (
    <div className="flex flex-col gap-4" data-testid="ci-cost-section">
      {bill}
      <HelpNote>
        GitHub-hosted runners against your own machines, last {data.window.days} days. Waits and run times are measured; minutes and money are estimated
        from GitHub’s list prices (read {consoleDate(data.rates.fetchedAt, { timeZone: 'UTC' })}).
      </HelpNote>
      {data.lowConfidence && (
        <Callout tone="warn" label="Thin data" icon={<IconAlertTriangle size={14} />}>
          Only {data.dataDays} days of job data so far. Every figure here will move; trust it after a week.
        </Callout>
      )}
      {data.sourceNote && <Callout tone="neutral" label="Partial">{data.sourceNote}</Callout>}
      {/* A line, not a grey box inside the card (round 3: three levels of boxes on this tab). */}
      {exampleFigures && (
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-fg-secondary" data-testid="ci-cost-example-figures">
          <span className="inline-flex items-center gap-1">
            <IconCost size={14} className="text-fg-muted" />
            Electricity and your GitHub plan use example figures.
          </span>
          <Link to={CI_COST_SETTINGS_HREF} className="font-medium text-accent-foreground hover:text-accent underline underline-offset-2">
            Set yours in Settings → General → CI cost
          </Link>
        </p>
      )}
      <Accounts data={data} scope={scope} />
      <CiCompareTable data={data} />
      <Machines data={data} live={machines} />
      {/* What to do sits next to the figures it acts on; the explanations follow, folded (2026-11-06). */}
      {data.advice.length > 0 && (
        <div>
          <h3 className="mb-1 text-xs font-semibold text-fg">Cost advice</h3>
          <CiAdviceList advice={data.advice} />
        </div>
      )}
      {/* Reference, not action: about 3,500 px open. A native <details> keeps it in the page (find in page, screen readers) while folded. */}
      <details className="group border-t border-rule-subtle" data-testid="ci-cost-reference">
        <summary className="cursor-pointer list-none px-3 py-2 text-xs font-semibold text-fg hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus">
          <span className="mr-1 inline-block motion-safe:transition-transform group-open:rotate-90" aria-hidden>
            ›
          </span>
          How these figures work: speed on your machines, what-ifs, and GitHub’s billing rules
        </summary>
        <div className="flex flex-col gap-4 border-t border-edge-subtle px-3 pb-3 pt-3">
          <Speed data={data} />
          <WhatIfs data={data} />
          <div>
            <h3 className="mb-1 text-xs font-semibold text-fg">Why it costs what it costs</h3>
            <CiCostExplainer data={data} />
          </div>
        </div>
      </details>
    </div>
  )
}
