/**
 * FILE: apps/admin/src/components/ci/CiSections.tsx
 * PURPOSE: The read-only sections of /ci under the queue and map:
 *          "Speed it up" advice (one card per rule, ciAdvice.ts; "Open fix PR"
 *          where Mushi can edit the workflow, CiCostFixButton), slowest
 *          jobs and steps in full with bars against the slowest, and recent
 *          test machine failures with links to GitHub. Plain words throughout.
 */

import { useState } from 'react'
import type { CiAdvice, CiJob, CiOverview } from '../../lib/ciTypes'
import { formatSeconds, groupInfraFailures, groupSlowSteps, jobOutcome, recentInfraFailures, repoShortName, runnerDisplayName, slowestJobs } from '../../lib/ciView'
import { groupCiAdvice, targetRowsByRepo, targetTitle, type CiAdviceGroup } from '../../lib/ciAdvice'
import { Btn, CodeChip, CopyButton, DataTableCell, DataTableHead, MiniInlineBar, RelativeTime } from '../ui'
import { IconExternalLink, IconInfo } from '../icons'
import { StatusGlyph, type SignalTone } from '../signal/StatusGlyph'
import { CiJobOutcomeChip } from './CiJobOutcomeChip'
import { CiRerunRunButton, CiWhyButton, useCiMayChange } from './CiJobDebug'
import { oneJobPerRun } from '../../lib/ciDebug'
import { CiCostFixButton, costFixKey, useCostFixJobs } from './CiCostFixButton'
import type { CiCostFixJob } from '../../lib/ciCostFix'
import { HelpNote } from '../ui/HelpNote'

/** Severity as a mark (high, medium, low as the triangle, diamond, square), not a text pill; the word stays for readers and on hover. */
// Advice is not a failure: amber at most, never the red ▲ of a broken job (round 3, 2026-11-19).
const SEVERITY: Record<CiAdvice['severity'], { tone: SignalTone; label: string }> = {
  high: { tone: 'warn', label: 'High' },
  medium: { tone: 'warn', label: 'Medium' },
  low: { tone: 'info', label: 'Low' },
}

/** "Open fix PR" buttons shown inline; more than this fold behind one disclosure (11 stacked on 2026-11-18). */
const FIX_BUTTONS_INLINE = 2

/** Cards a list shows before "Show N more" (most severe first; 2026-11-06: 65 cost advice cards were 16,000 px). */
const ADVICE_CARDS_SHOWN = 5
/** Evidence lines a card shows before "Show N more" (one card listed 28). */
const ADVICE_EVIDENCE_SHOWN = 5

function AdviceCard({ group, jobs }: { group: CiAdviceGroup; jobs: Map<string, CiCostFixJob> }) {
  const sev = SEVERITY[group.severity]
  const [allEvidence, setAllEvidence] = useState(false)
  const evidence = allEvidence ? group.evidence : group.evidence.slice(0, ADVICE_EVIDENCE_SHOWN)
  const hiddenEvidence = group.evidence.length - evidence.length
  return (
    <div className="flex flex-col gap-2 py-3">
      {/* The mark stays on the title's first line: at 390 it sat alone above a long title (round 3). */}
      <div className="flex items-start gap-2">
        <span className="mt-1 inline-flex shrink-0 items-center" title={`${sev.label} impact`} data-testid="ci-advice-severity" data-severity={group.severity}>
          <StatusGlyph tone={sev.tone} label={`${sev.label} impact`} />
        </span>
        <span className="min-w-0 text-sm font-medium text-fg">{group.title}</span>
        {group.count > 1 && <span className={`text-2xs font-bold whitespace-nowrap text-fg-secondary tabular-nums`}>{group.count} places</span>}
      </div>
      {group.targets.length > 0 && (
        <div className="flex flex-col gap-1" data-testid="ci-advice-targets">
          {targetRowsByRepo(group.targets).map((row) => (
            <div key={row.repo ?? '-'} className="flex min-w-0 flex-wrap items-center gap-1.5">
              {row.repo && <span className="text-2xs font-semibold text-fg-secondary">{row.repo}</span>}
              <ul className="flex min-w-0 flex-wrap gap-1.5" aria-label={row.repo ? `Applies to, in ${row.repo}` : 'Applies to'}>
                {row.targets.map((t) => (
                  <li key={t.key} className="min-w-0 max-w-full">
                    <CodeChip title={targetTitle(t, group.evidence)} maxWidthClass="max-w-full">
                      {t.chip}
                    </CodeChip>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}
      {/* text walls round 3 (owner, 2026-12-15): the explanation and the evidence open on request; the
          title, the places it applies to and the copy-ready fix stay on screen. */}
      {(group.detail || !group.evidenceRepeatsTargets) && (
      <details className="text-xs text-fg-muted" data-testid="ci-advice-why">
        <summary className="flex cursor-pointer list-none items-center gap-1 font-medium hover:text-fg-secondary [&::-webkit-details-marker]:hidden">
          <IconInfo size={12} className="shrink-0" />
          {/* Evidence that only names each chip again is dropped: then only the explanation is behind it. */}
          {group.evidenceRepeatsTargets ? 'What this means' : 'Why Mushi Mushi thinks so'}
        </summary>
        <div className="mt-0.5 pl-4">
          {group.detail && <p className="text-xs text-fg-secondary">{group.detail}</p>}
          {/* One line per chip that only names the chip again: the chips carry it on hover instead. */}
          {!group.evidenceRepeatsTargets &&
            (group.evidence.length === 1 ? (
              <p className="mt-0.5 wrap-break-word">{group.evidence[0]}</p>
            ) : (
              <ul className="mt-0.5 flex list-disc flex-col gap-0.5 pl-4">
                {evidence.map((line) => (
                  <li key={line} className="wrap-break-word">
                    {line}
                  </li>
                ))}
              </ul>
            ))}
          {!group.evidenceRepeatsTargets && (hiddenEvidence > 0 || allEvidence) && (
            <Btn kind="open" glyph="down" size="sm" variant="ghost" className="mt-0.5" onClick={() => setAllEvidence((v) => !v)} aria-expanded={allEvidence}>
              {allEvidence ? 'Show less' : `Show ${hiddenEvidence} more`}
            </Btn>
          )}
        </div>
      </details>
      )}
      {group.fixes.map((fix) => (
        <div key={fix} className="flex items-start gap-2 rounded-sm bg-surface-overlay/60 px-2 py-1.5">
          <pre className="min-w-0 flex-1 overflow-x-auto whitespace-pre-wrap font-mono text-2xs text-fg">{fix}</pre>
          <CopyButton value={fix} label="Copy the fix" />
        </div>
      ))}
      {group.fixable.length > 0 && group.fixable.length <= FIX_BUTTONS_INLINE && (
        <div className="flex flex-col gap-2" aria-label="Fix with a pull request">
          <p className="text-xs text-fg-muted">Or let Mushi Mushi open it as a draft pull request for you to review:</p>
          {group.fixable.map((f) => (
            <CiCostFixButton key={f.key} fixable={f} initialJob={jobs.get(costFixKey(f.autofix)) ?? null} />
          ))}
        </div>
      )}
      {group.fixable.length > FIX_BUTTONS_INLINE && (
        // One control for many workflows; each still opens its own draft PR inside (kept mounted, so states survive).
        <details className="text-xs" aria-label="Fix with a pull request" data-testid="ci-advice-fix-prs">
          <summary className="cursor-pointer font-medium whitespace-nowrap text-fg-secondary hover:text-fg">
            Open draft fix PRs for {group.fixable.length} workflows
          </summary>
          <div className="mt-1.5 flex flex-col gap-1.5">
            {group.fixable.map((f) => (
              <CiCostFixButton key={f.key} fixable={f} initialJob={jobs.get(costFixKey(f.autofix)) ?? null} />
            ))}
          </div>
        </details>
      )}
    </div>
  )
}

export function CiAdviceList({ advice }: { advice: CiAdvice[] }) {
  const jobs = useCostFixJobs(advice.flatMap((a) => (a.autofix ? [a.autofix.projectId] : [])))
  const [all, setAll] = useState(false)
  if (advice.length === 0) {
    return <p className="text-xs text-fg-muted">Nothing to speed up right now: no rule found a slow spot in this window.</p>
  }
  // groupCiAdvice sorts most severe first, so the first cards are the ones to act on.
  const groups = groupCiAdvice(advice)
  const shown = all ? groups : groups.slice(0, ADVICE_CARDS_SHOWN)
  const hidden = groups.length - shown.length
  return (
    <div className="flex flex-col gap-2">
      <ul className="flex flex-col divide-y divide-edge-subtle" data-testid="ci-advice">
        {shown.map((g) => (
          <li key={g.key}>
            <AdviceCard group={g} jobs={jobs} />
          </li>
        ))}
      </ul>
      {(hidden > 0 || all) && (
        <div>
          <Btn kind="open" glyph="down" size="sm" variant="ghost" onClick={() => setAll((v) => !v)} aria-expanded={all} data-testid="ci-advice-more">
            {all ? 'Show the most important only' : `Show ${hidden} more`}
          </Btn>
        </div>
      )}
    </div>
  )
}

/** A duration with a bar sized against the slowest row, number first for readers. */
// A duration bar is neutral grey: colour on this page means an outcome, and a long run is not a failure.
function DurationCell({ seconds, max, label }: { seconds: number | null; max: number; label: string }) {
  return (
    <div className="flex items-center justify-end gap-2">
      {/* The bar only where the table has room: at 390 it squeezed job names to one word per line (2026-11-18). */}
      <span className="hidden @md:inline-flex">
        <MiniInlineBar value={seconds ?? 0} max={max} widthClass="w-16" barClassName="bg-fg-secondary" aria-label={label} />
      </span>
      <span className="shrink-0 text-right whitespace-nowrap tabular-nums text-fg-secondary @md:w-14">{formatSeconds(seconds)}</span>
    </div>
  )
}

/** The repo's app name where the page knows it, else its short name. */
function appOf(repo: string, repoNames?: ReadonlyMap<string, string>): string {
  return repoNames?.get(repo.toLowerCase()) ?? repoShortName(repo)
}

function SlowJobsTable({ jobs, repoNames }: { jobs: CiJob[]; repoNames?: ReadonlyMap<string, string> }) {
  const max = Math.max(1, ...jobs.map((j) => j.durationSeconds ?? 0))
  return (
    <table className="w-full text-xs" data-testid="ci-slow-jobs">
      <thead>
        <tr className="border-b border-edge-subtle">
          <DataTableHead>Job</DataTableHead>
          <DataTableHead>Result</DataTableHead>
          <DataTableHead align="right">Ran</DataTableHead>
        </tr>
      </thead>
      <tbody className="divide-y divide-edge-subtle">
        {jobs.map((j, i) => {
          const outcome = jobOutcome(j)
          // Workflow and app once per run of rows that share them: "Deploy to AWS S3 and CloudFront" ×8 at 390 (round 3).
          const prev = i > 0 ? jobs[i - 1] : null
          const sameOrigin = prev != null && prev.workflowName === j.workflowName && prev.repo === j.repo && prev.prNumber === j.prNumber
          return (
            <tr key={j.id}>
              <DataTableCell>
                {j.htmlUrl ? (
                  <a href={j.htmlUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-start gap-1 wrap-anywhere font-medium text-accent hover:underline">
                    <span className="min-w-0 wrap-anywhere">{j.jobName}</span>
                    <IconExternalLink size={10} className="mt-0.5 shrink-0" />
                  </a>
                ) : (
                  <span className="block wrap-anywhere font-medium text-fg">{j.jobName}</span>
                )}
                {!sameOrigin && j.workflowName && <span className="block wrap-anywhere text-2xs text-fg-muted">{j.workflowName}</span>}
                {!sameOrigin && (
                  <span className="block text-2xs text-fg-faint" title={j.repo}>
                    {appOf(j.repo, repoNames)}
                    {j.prNumber ? ` · PR #${j.prNumber}` : ''}
                  </span>
                )}
              </DataTableCell>
              {/* A mark only where the job did not pass: "Passed" on every row said nothing (round 3). */}
              <DataTableCell>{outcome === 'passed' ? null : <CiJobOutcomeChip outcome={outcome} />}</DataTableCell>
              <DataTableCell align="right">
                <DurationCell seconds={j.durationSeconds} max={max} label={`${j.jobName} ran ${formatSeconds(j.durationSeconds)}`} />
              </DataTableCell>
            </tr>
          )
        })}
      </tbody>
    </table>
  )
}

function SlowStepsTable({ steps, repoNames }: { steps: ReturnType<typeof groupSlowSteps>; repoNames?: ReadonlyMap<string, string> }) {
  const max = Math.max(1, ...steps.map((s) => s.p50s))
  return (
    <table className="w-full text-xs" data-testid="ci-slow-steps">
      <thead>
        <tr className="border-b border-edge-subtle">
          <DataTableHead>Step</DataTableHead>
          <DataTableHead align="right">
            {/* text walls round 3: the definition moved to the column's tooltip. */}
            <span title="Typical time is the median over the runs Mushi Mushi holds.">Typical</span>
          </DataTableHead>
          <DataTableHead align="right">Runs</DataTableHead>
        </tr>
      </thead>
      <tbody className="divide-y divide-edge-subtle">
        {steps.map((s) => (
          <tr key={`${s.repo}:${s.job}:${s.step}`} data-shards={s.shards > 1 ? s.shards : undefined}>
            <DataTableCell>
              <span className="block wrap-anywhere font-medium text-fg">{s.step}</span>
              <span className="block wrap-anywhere text-2xs text-fg-faint" title={`${s.repo} · ${s.job}`}>
                {s.job}
                {s.shards > 1 && <span className="font-bold text-fg-secondary"> ×{s.shards} shards</span>} · {appOf(s.repo, repoNames)}
              </span>
            </DataTableCell>
            <DataTableCell align="right">
              <DurationCell seconds={s.p50s} max={max} label={`${s.step} typically takes ${formatSeconds(s.p50s)}${s.shards > 1 ? ` (slowest of ${s.shards} shards)` : ''}`} />
            </DataTableCell>
            <DataTableCell align="right" className="tabular-nums text-fg-muted">
              {s.runs}
            </DataTableCell>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

export function CiSlowJobs({
  jobs,
  slowSteps,
  repoNames,
}: {
  jobs: CiJob[]
  slowSteps: CiOverview['stats']['slowSteps']
  /** Repo slug (lower case) → app name. */
  repoNames?: ReadonlyMap<string, string>
}) {
  const slow = slowestJobs(jobs, 8)
  // Matrix shards of one job ("Browser gates (1/4)" to "(4/4)") fold into one row.
  const steps = groupSlowSteps(slowSteps).slice(0, 8)
  return (
    <div className="grid gap-4 xl:grid-cols-2">
      <div className="@container min-w-0 overflow-x-auto">
        <h3 className="mb-1.5 text-xs font-semibold text-fg">Slowest jobs</h3>
        {slow.length === 0 ? <p className="text-xs text-fg-muted">No finished jobs in this window.</p> : <SlowJobsTable jobs={slow} repoNames={repoNames} />}
      </div>
      <div className="@container min-w-0 overflow-x-auto">
        <h3 className="mb-1.5 text-xs font-semibold text-fg">Slowest steps</h3>
        {steps.length === 0 ? <p className="text-xs text-fg-muted">No step timings yet.</p> : <SlowStepsTable steps={steps} repoNames={repoNames} />}
      </div>
    </div>
  )
}

/** Every job of a group carries the same GitHub message: it is shown once for the group. */
function sameMessage(jobs: readonly CiJob[]): boolean {
  const first = jobs[0]?.infraDetail
  return !!first && jobs.every((j) => j.infraDetail === first)
}

/**
 * The GitHub runs behind the stopped jobs, newest first: one "Re-run failed jobs" per run on
 * GitHub covers every stopped job in it (2026-11-18: seven "Re-run on GitHub" and no way to
 * re-run them all). `…/actions/runs/<id>/job/<id>` → `…/actions/runs/<id>`.
 *
 * @internal Exported for tests.
 */
export function stoppedRunUrls(jobs: ReadonlyArray<Pick<CiJob, 'htmlUrl'>>): string[] {
  const out: string[] = []
  for (const j of jobs) {
    const m = j.htmlUrl?.match(/^(https:\/\/github\.com\/[^/]+\/[^/]+\/actions\/runs\/\d+)/)
    if (m && !out.includes(m[1])) out.push(m[1])
  }
  return out
}

export function CiInfraFailures({ jobs }: { jobs: CiJob[] }) {
  const mayChange = useCiMayChange()
  const list = recentInfraFailures(jobs, 10)
  if (list.length === 0) {
    return <p className="text-xs text-fg-muted">No test machine stopped a job in this window.</p>
  }
  const groups = groupInfraFailures(list)
  const perRun = oneJobPerRun(list)
  const rerunHere = list.some((j) => mayChange(j.projectId)) ? ' Re-run them here.' : ''
  // "Re-run all" for one app at a time: a refusal names that app's GitHub access.
  const single = new Set(list.map((j) => j.projectId)).size === 1 ? list[0]!.projectId : null
  return (
    <div data-testid="ci-infra-failures">
      {/* The reason once, for every row below (it repeated on all seven, 2026-11-18). */}
      <div className="mb-1.5 flex flex-wrap items-start justify-between gap-2">
        {/* text walls round 3: the error and its recovery are one visible line (regression from #1498); the cause stays in the (i). */}
        <HelpNote lead={<>The machine stopped before these jobs finished, so the code was never tested.{rerunHere}</>} className="text-xs text-fg-secondary" data-testid="ci-infra-reason" label="Why the machine stopped">
            The machine lost touch with GitHub before these jobs finished (it crashed, ran out of memory or lost its network), so the code was never
            tested.{rerunHere}
          </HelpNote>
        {/* Re-run in the console (2026-11-19; it linked to each run on GitHub). Jobs and runs named apart:
            "7 stopped" on the tab beside "Re-run all (6 runs)" read as two counts of one thing (round 3). */}
        {perRun.length > 1 && single && (
          <span data-testid="ci-infra-rerun-all">
            <CiRerunRunButton jobIds={perRun} projectId={single} label={`Re-run all ${list.length} jobs (${perRun.length} runs)`} />
          </span>
        )}
      </div>
      <ul className="flex flex-col divide-y divide-edge-subtle">
        {groups.map((g) => (
          <li key={g.key} className="py-1.5 text-xs" data-testid={`ci-infra-group-${g.key}`}>
            <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
              <StatusGlyph tone="warn" label="Test machine stopped" />
              <span className="font-semibold text-fg" title={g.repo}>
                {repoShortName(g.repo)}
              </span>
              <span className="text-2xs text-fg-secondary">{g.prNumber ? `PR #${g.prNumber}` : 'no PR'}</span>
              {g.jobs.length > 1 && <span className="text-2xs font-bold whitespace-nowrap text-warn-foreground tabular-nums">{g.jobs.length} jobs</span>}
              {/* One run behind the group: one re-run for all its jobs, here. */}
              {oneJobPerRun(g.jobs).length === 1 && (
                <span className="ml-auto inline-flex items-center gap-1.5" data-testid="ci-infra-group-rerun">
                  <CiWhyButton jobId={g.jobs[0]!.id} />
                  <CiRerunRunButton jobIds={oneJobPerRun(g.jobs)} projectId={g.jobs[0]!.projectId} label={g.jobs.length > 1 ? 'Re-run these' : 'Re-run'} />
                </span>
              )}
            </p>
            <ul className="mt-0.5 flex flex-col">
              {g.jobs.map((j) => (
                <li key={j.id} className="flex flex-wrap items-center gap-x-2 gap-y-0.5 py-0.5 pl-5">
                  <span className="min-w-0 truncate font-medium text-fg">{j.jobName}</span>
                  {runnerDisplayName(j) && <span className="text-2xs text-fg-faint">{runnerDisplayName(j)}</span>}
                  <span className="ml-auto text-2xs whitespace-nowrap text-fg-muted">
                    <RelativeTime value={j.completedAt ?? j.createdAt} />
                  </span>
                  {oneJobPerRun(g.jobs).length !== 1 && (
                    <span className="inline-flex items-center gap-1.5">
                      <CiWhyButton jobId={j.id} />
                      <CiRerunRunButton jobIds={[j.id]} projectId={j.projectId} />
                    </span>
                  )}
                  {j.infraDetail && !sameMessage(g.jobs) && (
                    <details className="w-full text-xs text-fg-muted">
                      <summary className="cursor-pointer">GitHub’s message</summary>
                      <p className="mt-0.5">{j.infraDetail}</p>
                    </details>
                  )}
                </li>
              ))}
            </ul>
            {sameMessage(g.jobs) && (
              <details className="pl-5 text-xs text-fg-muted">
                <summary className="cursor-pointer">GitHub’s message{g.jobs.length > 1 ? ` (the same for all ${g.jobs.length})` : ''}</summary>
                <p className="mt-0.5">{g.jobs[0].infraDetail}</p>
              </details>
            )}
          </li>
        ))}
      </ul>
    </div>
  )
}
