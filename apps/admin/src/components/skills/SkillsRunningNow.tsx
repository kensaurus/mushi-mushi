/**
 * FILE: apps/admin/src/components/skills/SkillsRunningNow.tsx
 * PURPOSE: The top of Agent skills: what an agent works through on this app now, one row per run,
 *          with its steps as marks on a line, the step it is on in words, and the bug by its title.
 *
 *          Skill runs (ADR 0042, started from Spend credits; a step is a round) and pipelines on a
 *          bug (a step is a skill). What waits for a person comes first, then what runs, then what
 *          failed. With none of these it shows the one last run. The hyphenated id stays beside a
 *          name that says something else; the bug's short id is in the hover text.
 *          On Pipeline Runs only the skill runs show: the list there has the pipelines.
 */

import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { Btn, Card, RelativeTime } from '../ui'
import { StepLine, type LineStep } from '../signal/StepLine'
import { STATUS_INK, type RunStatus } from '../signal/StatusMark'
import { usePageData } from '../../lib/usePageData'
import { loadSkillRuns, skillRunLine, type SkillRun, type SkillRunSkill } from '../../lib/skillRuns'
import { pipelineIsOpen, pipelineLineSteps, skillRunLineSteps } from '../../lib/skillRunSteps'
import { HelpNote } from '../ui/HelpNote'
import { bugRunLabel, skillDisplayName, skillSlugIsSecondary } from '../../lib/skillDisplay'

interface PipelineRunLite {
  id: string
  report_id: string | null
  root_skill_slug: string
  chain_slugs?: string[] | null
  mode: 'handoff' | 'cloud'
  status: string
  created_at: string
  /** The bug's title, when the pipeline list could read it. */
  report_title?: string | null
  steps?: Array<{ step_index: number; skill_slug?: string; status: string }>
  skill_pipeline_step_runs?: Array<{ step_index: number; skill_slug?: string; status: string }>
}

/** One row of the "running now" list. */
export interface RunningItem {
  id: string
  kind: 'skill_run' | 'pipeline'
  /** Readable skill name. */
  skill: string
  /** Hyphenated id, shown beside the name when it is not that name. */
  slug: string
  /** Raw bug title from the list, or null. */
  reportTitle: string | null
  /** Waits for a person, is at work, failed, or is over. */
  state: RunState
  /** "Round 2 of 3" / "Step 2 of 4, Test unit: waits for you" / "Done: …" */
  where: string
  steps: LineStep[]
  reportId: string | null
  at: string
  to: string
}

type RunState = 'waiting' | 'running' | 'failed' | 'over'
const ORDER: Record<RunState, number> = { waiting: 0, running: 1, failed: 2, over: 3 }
const INK: Record<RunState, RunStatus> = { waiting: 'waiting', running: 'running', failed: 'failed', over: 'idle' }
// mushi-mushi-allowlist: the run, its steps, the step in words, the time
const ROW = 'grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-0.5 py-2 @4xl:grid-cols-[minmax(0,5fr)_7rem_minmax(0,6fr)_7rem]'
/** Rows before "See all". */
const SHOWN = 5

function pipelineState(run: PipelineRunLite): RunState {
  if (pipelineIsOpen(run.status)) return run.mode === 'handoff' ? 'waiting' : 'running'
  return run.status === 'failed' ? 'failed' : 'over'
}

function pipelineWhere(run: PipelineRunLite, steps: readonly LineStep[]): string {
  const total = steps.length || (run.chain_slugs?.length ?? 0) + 1
  const at = steps.findIndex((s) => (pipelineIsOpen(run.status) ? s.status === 'waiting' || s.status === 'running' : s.status === 'failed'))
  if (at >= 0) {
    const s = steps[at]!
    return `Step ${at + 1} of ${total}, ${s.label}: ${(s.word ?? s.status).toLowerCase()}`
  }
  if (pipelineIsOpen(run.status)) return `Step 1 of ${total}`
  const label = run.status === 'completed' ? 'Done' : run.status === 'failed' ? 'Failed' : run.status === 'cancelled' || run.status === 'aborted' ? 'Cancelled' : run.status
  return `${label}, ${total} ${total === 1 ? 'step' : 'steps'}`
}

function namedSkill(slug: string, labels: ReadonlyMap<string, string> | undefined): { skill: string; slug: string } {
  return { slug, skill: skillDisplayName({ slug, label: labels?.get(slug) }) }
}

/**
 * @internal Exported for tests. This app's skill runs and pipelines as one list: what waits for a
 * person, what runs, what failed, each newest first; with none of these, the one latest run.
 */
export function runningItems(input: {
  projectId: string
  skillRuns: readonly SkillRun[]
  pipelines: readonly PipelineRunLite[]
  skillLabels?: ReadonlyMap<string, string>
}): RunningItem[] {
  const items: RunningItem[] = [
    ...input.skillRuns
      .filter((r) => r.project_id === input.projectId)
      .map((r) => ({
        id: r.id,
        kind: 'skill_run' as const,
        ...namedSkill(r.skill_slug, input.skillLabels),
        reportTitle: r.report_title ?? null,
        state: r.status === 'active' ? ('running' as const) : ('over' as const),
        where: skillRunLine(r),
        steps: skillRunLineSteps(r),
        reportId: r.current_report_id,
        at: r.updated_at,
        to: '/credits',
      })),
    ...input.pipelines.map((p) => {
      const steps = pipelineLineSteps(
        { status: p.status, mode: p.mode, steps: p.steps ?? p.skill_pipeline_step_runs ?? [] },
        (slug) => namedSkill(slug, input.skillLabels).skill,
      )
      return {
        id: p.id,
        kind: 'pipeline' as const,
        ...namedSkill(p.root_skill_slug, input.skillLabels),
        reportTitle: p.report_title ?? null,
        state: pipelineState(p),
        where: pipelineWhere(p, steps),
        steps,
        reportId: p.report_id,
        at: p.created_at,
        to: `/skills?tab=pipelines&run=${p.id}`,
      }
    }),
  ].sort((a, b) => b.at.localeCompare(a.at))
  const open = items.filter((i) => i.state !== 'over').sort((a, b) => ORDER[a.state] - ORDER[b.state])
  return open.length > 0 ? open : items.slice(0, 1)
}

/** The bug this run is on: its title; the short id is in the hover text. */
function BugIdLink({ reportId, reportTitle }: { reportId: string; reportTitle: string | null }) {
  const bug = bugRunLabel(reportId, reportTitle)
  return (
    <Link to={`/reports/${reportId}`} title={bug.shortId ? `${bug.label} (${bug.shortId})` : undefined} className="min-w-0 max-w-full truncate text-sm text-accent-foreground underline underline-offset-2 hover:text-accent">
      {bug.label}
    </Link>
  )
}

/** "1 waits for you, 2 running, 1 failed": how many of each, in words. */
function runCounts(items: readonly RunningItem[]): string {
  const n = (state: RunState) => items.filter((i) => i.state === state).length
  const waiting = n('waiting')
  return [
    waiting ? `${waiting} ${waiting === 1 ? 'waits' : 'wait'} for you` : null,
    n('running') ? `${n('running')} running` : null,
    n('failed') ? `${n('failed')} failed` : null,
  ].filter(Boolean).join(', ')
}

/** "Running now" while work is in flight. A finished skill run is not a pipeline run. */
function runningHeading(items: readonly RunningItem[]): string {
  if (items.some((i) => i.state === 'waiting' || i.state === 'running')) return 'Running now'
  if (items.length === 0) return 'Skill runs'
  if (items[0]!.state === 'failed') return 'Failed runs'
  if (items.every((i) => i.kind === 'skill_run')) return 'Last skill run'
  return 'Last run'
}

interface Props {
  projectId: string
  /** Absent for a viewer: the runs are there to read. */
  onRunOnBug?: () => void
  /** The page's first action is on screen elsewhere (an open skill, an empty catalog): the button steps back. */
  quiet?: boolean
  /**
   * On Pipeline Runs: only the skill runs, which its list does not have, and nothing without one
   * (the tab has its own empty state, round-3 review 2026-11-19).
   */
  skillRunsOnly?: boolean
}

export function SkillsRunningNow({ projectId, onRunOnBug, quiet = false, skillRunsOnly = false }: Props) {
  const [skillRuns, setSkillRuns] = useState<SkillRun[] | null>(null)
  const [skillCatalog, setSkillCatalog] = useState<SkillRunSkill[]>([])
  useEffect(() => {
    let cancelled = false
    void loadSkillRuns().then((res) => {
      if (cancelled) return
      // An API without skill runs answers another shape: show none rather than break the page.
      setSkillRuns(res.ok && Array.isArray(res.data?.runs) ? res.data!.runs : [])
      setSkillCatalog(res.ok && Array.isArray(res.data?.skills) ? res.data!.skills : [])
    })
    return () => {
      cancelled = true
    }
  }, [])
  const pipelines = usePageData<{ data: PipelineRunLite[] }>(`/v1/admin/skills/pipelines?project_id=${projectId}&limit=100`, {
    deps: [projectId],
  })

  const skillLabels = useMemo(() => new Map(skillCatalog.map((s) => [s.slug, s.label])), [skillCatalog])
  const ready = skillRuns != null && (pipelines.data != null || pipelines.error != null)
  const items = ready
    ? runningItems({ projectId, skillRuns: skillRuns ?? [], pipelines: skillRunsOnly ? [] : pipelines.data?.data ?? [], skillLabels })
    : []
  if (skillRunsOnly && items.length === 0) return null
  const counts = runCounts(items)
  const pipelinesHidden = items.slice(SHOWN).some((i) => i.kind === 'pipeline')

  return (
    <Card className="p-0" data-testid="skills-running-now">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-rule-subtle py-2">
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
          <h2 className="text-sm font-semibold text-fg">{ready ? runningHeading(items) : 'Skill runs'}</h2>
          {counts ? <p className="text-sm text-fg-secondary">{counts}</p> : null}
        </div>
        {onRunOnBug ? <Btn kind="open" size="sm" variant={quiet ? 'ghost' : 'primary'} onClick={onRunOnBug}>
          Run a skill on a bug
        </Btn> : null}
      </div>
      {!ready ? (
        <p className="py-3 text-xs text-fg-muted">Reading your runs…</p>
      ) : items.length === 0 && !onRunOnBug ? (
        <HelpNote>Nothing has run on this app yet.</HelpNote>
      ) : items.length === 0 ? (
        <HelpNote>
          Nothing has run on this app yet. Pick a bug and a skill, or improve one part of the app round by round from{' '}
          <Link to="/credits" className="text-accent-foreground underline underline-offset-2 hover:text-accent">
            Spend credits
          </Link>
          .
        </HelpNote>
      ) : (
        <ul aria-label="Skill runs" className="@container divide-y divide-rule-subtle">
          {items.slice(0, SHOWN).map((i) => (
            <li key={`${i.kind}:${i.id}`} data-state={i.state} className={ROW}>
              <span className="min-w-0">
                <Link to={i.to} className="block min-w-0 truncate text-sm font-medium text-fg hover:underline">
                  {i.skill}
                  {skillSlugIsSecondary(i.slug, i.skill) ? (
                    <span className="ml-1.5 text-xs font-normal text-fg-muted">{i.slug}</span>
                  ) : null}
                </Link>
                {i.reportId ? (
                  <span className="flex min-w-0"><BugIdLink reportId={i.reportId} reportTitle={i.reportTitle} /></span>
                ) : (
                  <span className="block text-sm text-fg-secondary">No bug yet</span>
                )}
              </span>
              <StepLine label={i.skill} steps={i.steps} className="justify-self-end @4xl:justify-self-start" />
              <span className={`min-w-0 text-sm ${i.state === 'over' ? 'text-fg-secondary' : `font-medium ${STATUS_INK[INK[i.state]]}`}`}>{i.where}</span>
              <span className="justify-self-end whitespace-nowrap text-sm text-fg-secondary"><RelativeTime value={i.at} /></span>
            </li>
          ))}
        </ul>
      )}
      {pipelinesHidden ? (
        <p className="border-t border-rule-subtle py-2 text-sm">
          <Link to="/skills?tab=pipelines" className="text-accent-foreground underline underline-offset-2 hover:text-accent">
            See all {items.length}
          </Link>
        </p>
      ) : null}
      {skillRunsOnly && items.length > 0 ? (
        <HelpNote>
          This is a skill run from{' '}
          <Link to="/credits" className="text-accent-foreground underline underline-offset-2 hover:text-accent">
            Spend credits
          </Link>
          . It is not a pipeline run, so the list below does not include it.
        </HelpNote>
      ) : null}
    </Card>
  )
}
