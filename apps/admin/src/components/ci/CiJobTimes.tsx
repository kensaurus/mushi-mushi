/**
 * FILE: apps/admin/src/components/ci/CiJobTimes.tsx
 * PURPOSE: "Job times" on the CI page's Now view: per job type over the window, how long it usually
 *          runs (median), its slow runs (1 in 10 take longer than p90), the longest, the wait for a
 *          machine and how often it fails. The fail percent is code failures divided by the runs
 *          on that row (`listedFailRate`), the same counts the row shows. Jobs failing 1 run in 5 or more lead, worst first (2026-11-17,
 *          "show important things first"); the rest stay slowest first. The same
 *          breakdown as GitHub's Actions performance metrics (run time, queue time, failure rate).
 *
 *          When the table has room (≥ 64rem, a desktop), a "Spread" column draws each job's run
 *          times on one shared scale: usual, slow runs, longest. Length reads at a glance where a
 *          column of minutes has to be read cell by cell (NN/g, "Dashboards: preattentive").
 *          The numbers stay; the bar repeats them, so it is hidden from screen readers.
 *          Neutral grey, not brand: colour on this page means an outcome (red = failed).
 *          Fails and waits are graded cells (red = how often it fails, teal = how long it waits),
 *          darker = worse, with the number inside. Pointing at a row lights its job across the page.
 */

import { useMemo, useState } from 'react'
import type { CiJobType } from '../../lib/ciTypes'
import { formatSeconds, listedFailRate, repoShortName } from '../../lib/ciView'
import { Btn, DataTableCell, DataTableHead } from '../ui'
import { failClass, heatClass } from '../../lib/ciWeek'
import { ciJobKey, ciRepoKey, useCiLink } from '../../lib/ciHighlight'

const SHOWN = 10
/** A job failing this often leads the table. */
const LEADS_AT = 0.2

/**
 * @internal Exported for tests. The fail share drawn for a job: code failures divided by its runs.
 * Null when nothing finished testing and there is no code failure to count
 * (the cell stays "–"). A stored failRate can exclude those unfinished runs.
 */
export function shownFailRate(t: Pick<CiJobType, 'runs' | 'codeFailures' | 'failRate'>): number | null {
  if (t.failRate == null && t.codeFailures === 0) return null
  return listedFailRate(t.codeFailures, t.runs) ?? t.failRate
}

/** @internal Exported for tests. Jobs failing 1 in 5 or more first (worst first), the rest in the server's order (slowest first). */
export function failingFirst(byJob: readonly CiJobType[]): CiJobType[] {
  const rate = (t: CiJobType) => {
    const share = shownFailRate(t) ?? 0
    return share >= LEADS_AT ? share : 0
  }
  return byJob.map((t, i) => ({ t, i })).sort((a, b) => rate(b.t) - rate(a.t) || a.i - b.i).map((x) => x.t)
}

/** Shown only once the table's container is desktop-wide. */
const WIDE_ONLY = 'hidden @5xl:table-cell'

/** Where a job's usual, slow and longest run sit on a 0–100 scale shared by every row. */
interface JobSpread {
  usualPct: number
  slowPct: number
  longestPct: number
  /** The longest run lies past the scale: the whisker runs to the edge and ends in an arrow. */
  clipped: boolean
}

/**
 * Where a job's runs sit on the shared scale. Null when the job has no finished run to draw.
 *
 * @internal Exported for tests only.
 */
export function jobSpread(t: Pick<CiJobType, 'durationP50s' | 'durationP90s' | 'durationMaxS'>, scaleMaxS: number): JobSpread | null {
  if (t.durationP50s == null || scaleMaxS <= 0) return null
  const pct = (s: number) => Math.min(100, Math.max(0, (s / scaleMaxS) * 100))
  const usual = t.durationP50s
  const slow = Math.max(usual, t.durationP90s ?? usual)
  const longest = Math.max(slow, t.durationMaxS ?? slow)
  return { usualPct: pct(usual), slowPct: pct(slow), longestPct: pct(longest), clipped: longest > scaleMaxS }
}

/**
 * The shared scale: the slowest "slow runs" (p90) of the rows on screen. Round 3 (2026-11-19):
 * a scale over every job read "0 – 55 min" while no visible bar passed 45%, so the scale follows
 * what is shown ("Show more" rescales once). Not the longest single run: one 55-minute outlier
 * squeezed every bar under 30% of the column (2026-11-18). A longer run's whisker is clipped at
 * the edge (`clipped`).
 *
 * @internal Exported for tests only.
 */
export function spreadScaleMax(byJob: ReadonlyArray<Pick<CiJobType, 'durationP50s' | 'durationP90s' | 'durationMaxS'>>): number {
  let max = 0
  for (const t of byJob) max = Math.max(max, t.durationP90s ?? 0, t.durationP50s ?? 0)
  // Only longest runs known: fall back to them rather than draw nothing.
  if (max === 0) for (const t of byJob) max = Math.max(max, t.durationMaxS ?? 0)
  return max
}

function SpreadBar({ spread, title }: { spread: JobSpread; title: string }) {
  return (
    <span className="relative block h-3 w-full" title={title} aria-hidden="true" data-testid="ci-job-spread">
      {/* Track: the whole scale, so short jobs read as short. */}
      <span className="absolute inset-x-0 top-1/2 h-px -translate-y-1/2 bg-edge-subtle" />
      {/* Slow runs to the longest: a thin whisker. */}
      <span
        className="absolute top-1/2 h-px -translate-y-1/2 bg-fg-muted"
        style={{ left: `${spread.slowPct}%`, width: `${Math.max(0, spread.longestPct - spread.slowPct)}%` }}
      />
      {spread.clipped ? (
        // Past the scale: an arrow at the edge instead of the end tick.
        <span className="absolute top-1/2 right-0 -translate-y-1/2 text-3xs leading-none text-fg-muted" data-testid="ci-job-spread-clipped">▸</span>
      ) : (
        <span className="absolute top-0.5 h-2 w-px bg-fg-muted" style={{ left: `${spread.longestPct}%` }} />
      )}
      {/* Usual run: solid; usual to slow runs: the lighter box. */}
      <span className="absolute inset-y-0.5 left-0 rounded-l-sm bg-fg-secondary" style={{ width: `${spread.usualPct}%` }} />
      <span
        className="absolute inset-y-0.5 rounded-r-sm bg-fg-faint/40"
        style={{ left: `${spread.usualPct}%`, width: `${Math.max(0, spread.slowPct - spread.usualPct)}%` }}
      />
    </span>
  )
}

/** A graded number cell: the colour says how bad, the number inside says exactly. */
const CELL = 'inline-block min-w-12 rounded-xs px-1.5 py-0.5 text-right font-mono font-bold whitespace-nowrap tabular-nums'

/**
 * The same job on a phone (2026-11-18: Pass and Fails sat off-screen behind the inner scroll):
 * name with its fail rate beside it, then the times on one line.
 */
function JobCard({ t, waitMax }: { t: CiJobType; waitMax: number }) {
  const link = useCiLink([ciJobKey(t.repo, t.job), ciRepoKey(t.repo)], ciJobKey(t.repo, t.job))
  const share = shownFailRate(t)
  const failPct = share == null ? null : Math.round(share * 100)
  return (
    <li {...link} className={`${link.className} flex flex-col gap-1 py-1.5 text-xs`} data-testid="ci-job-times-card">
      <span className="flex min-w-0 items-start gap-2">
        <span className="min-w-0 flex-1">
          <span className="block wrap-anywhere font-medium text-fg">{t.job}</span>
          <span className="block truncate text-2xs text-fg-faint" title={t.repo}>
            {repoShortName(t.repo)} · {t.workflow}
          </span>
        </span>
        {failPct != null && (
          <span className={`${CELL} shrink-0 text-2xs ${failClass(share)}`} title="How often it fails">
            {failPct}% fail
          </span>
        )}
      </span>
      <span className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-2xs text-fg-secondary tabular-nums">
        <span className="whitespace-nowrap">{t.runs} runs</span>
        <span className="whitespace-nowrap">usually {formatSeconds(t.durationP50s)}</span>
        <span className="whitespace-nowrap">longest {formatSeconds(t.durationMaxS)}</span>
        <span className="inline-flex items-center gap-1 whitespace-nowrap">
          waits <span className={`${CELL} min-w-0 ${heatClass(t.queueP50s, waitMax)}`}>{formatSeconds(t.queueP50s)}</span>
        </span>
        {t.infraFailures > 0 && <span className="whitespace-nowrap text-fg-faint">+{t.infraFailures} stopped</span>}
      </span>
    </li>
  )
}

function JobRow({ t, scaleMax, waitMax }: { t: CiJobType; scaleMax: number; waitMax: number }) {
  const link = useCiLink([ciJobKey(t.repo, t.job), ciRepoKey(t.repo)], ciJobKey(t.repo, t.job))
  const share = shownFailRate(t)
  const failPct = share == null ? null : Math.round(share * 100)
  const spread = jobSpread(t, scaleMax)
  return (
    <tr {...link} className={link.className}>
      <DataTableCell>
        <span className="block wrap-anywhere font-medium text-fg">{t.job}</span>
        <span className="block text-2xs text-fg-faint" title={t.repo}>
          {repoShortName(t.repo)} · {t.workflow}
        </span>
      </DataTableCell>
      <DataTableCell align="right">{t.runs}</DataTableCell>
      <DataTableCell align="right" className="whitespace-nowrap">{formatSeconds(t.durationP50s)}</DataTableCell>
      <DataTableCell align="right" className="whitespace-nowrap">{formatSeconds(t.durationP90s)}</DataTableCell>
      <DataTableCell align="right" className="whitespace-nowrap">{formatSeconds(t.durationMaxS)}</DataTableCell>
      <DataTableCell className={WIDE_ONLY}>
        {spread ? (
          <SpreadBar
            spread={spread}
            title={`Usually ${formatSeconds(t.durationP50s)}, 1 in 10 over ${formatSeconds(t.durationP90s)}, longest ${formatSeconds(t.durationMaxS)}${spread.clipped ? ' (past the scale)' : ''}`}
          />
        ) : (
          <span className="text-fg-faint">–</span>
        )}
      </DataTableCell>
      <DataTableCell align="right">
        <span className={`${CELL} ${heatClass(t.queueP50s, waitMax)}`} title="Half its runs waited this long or less for a machine">
          {formatSeconds(t.queueP50s)}
        </span>
      </DataTableCell>
      <DataTableCell align="right">
        <span className="inline-flex flex-wrap items-center justify-end gap-1">
          {failPct == null ? <span>–</span> : <span className={`${CELL} ${failClass(share)}`}>{failPct}%</span>}
          {t.infraFailures > 0 && <span className="text-2xs text-fg-faint" title="Jobs the test machine stopped">+{t.infraFailures} stopped</span>}
        </span>
      </DataTableCell>
    </tr>
  )
}

export function CiJobTimes({ byJob, days }: { byJob: CiJobType[] | undefined; days: number }) {
  const [all, setAll] = useState(false)
  const sorted = useMemo(() => failingFirst(byJob ?? []), [byJob])
  const waitMax = useMemo(() => Math.max(0, ...(byJob ?? []).map((t) => t.queueP50s ?? 0)), [byJob])
  if (!byJob) return <p className="text-xs text-fg-muted">Job times appear after the next update of this page.</p>
  if (byJob.length === 0) return <p className="text-xs text-fg-muted">No finished jobs in the last {days} days.</p>
  const rows = all ? sorted : sorted.slice(0, SHOWN)
  const scaleMax = spreadScaleMax(rows)
  return (
    <div className="@container min-w-0 overflow-x-auto">
      <ul className="divide-y divide-edge-subtle @3xl:hidden" data-testid="ci-job-times-stacked">
        {rows.map((t) => (
          <JobCard key={`${t.repo}|${t.workflow}|${t.job}`} t={t} waitMax={waitMax} />
        ))}
      </ul>
      <table className="hidden w-full text-xs @3xl:table" data-testid="ci-job-times">
        <thead>
          <tr className="border-b border-edge-subtle">
            <DataTableHead>Job</DataTableHead>
            <DataTableHead align="right">Runs</DataTableHead>
            <DataTableHead align="right">Usually</DataTableHead>
            {/* Short and unbroken: "Slow runs (1 in 10)" wrapped over two lines (2026-11-18); the key below says the rest. */}
            <DataTableHead align="right" className="whitespace-nowrap">
              <span title="1 run in 10 takes longer than this">Slow (1 in 10)</span>
            </DataTableHead>
            <DataTableHead align="right">Longest</DataTableHead>
            <DataTableHead className={`${WIDE_ONLY} w-1/3`}>
              <span className="flex items-center justify-between gap-2">
                <span>Spread</span>
                <span className="font-normal text-fg-faint tabular-nums">0 – {formatSeconds(scaleMax)}</span>
              </span>
            </DataTableHead>
            <DataTableHead align="right">Waits</DataTableHead>
            <DataTableHead align="right">Fails</DataTableHead>
          </tr>
        </thead>
        <tbody className="divide-y divide-edge-subtle">
          {rows.map((t) => (
            <JobRow key={`${t.repo}|${t.workflow}|${t.job}`} t={t} scaleMax={scaleMax} waitMax={waitMax} />
          ))}
        </tbody>
      </table>
      {!all && byJob.length > SHOWN && (
        <Btn kind="open" glyph="down" type="button" variant="ghost" size="sm" className="mt-2" onClick={() => setAll(true)}>
          Show {byJob.length - SHOWN} more
        </Btn>
      )}
      {/* The bar's key, only where the bar shows. */}
      <p className="mt-1.5 hidden items-center gap-3 text-2xs text-fg-muted @5xl:flex" aria-hidden="true">
        <span className="inline-flex items-center gap-1.5"><span className="inline-block h-2 w-4 rounded-sm bg-fg-secondary" /> usual run</span>
        <span className="inline-flex items-center gap-1.5"><span className="inline-block h-2 w-4 rounded-sm bg-fg-faint/40" /> up to the slow runs (1 in 10)</span>
        <span className="inline-flex items-center gap-1.5"><span className="inline-block h-px w-4 bg-fg-muted" /> to the longest (▸ past the scale)</span>
      </p>
    </div>
  )
}
