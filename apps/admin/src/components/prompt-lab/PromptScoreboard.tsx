/**
 * FILE: apps/admin/src/components/prompt-lab/PromptScoreboard.tsx
 * PURPOSE: The top of AI prompts (console journeys 2026-10-27): one row per
 *          AI step with the version in use and its grade, the best version
 *          being tested and its grade, and whether the test is ahead. Between
 *          the two versions a bar draws how the step's reports are split. The
 *          editing table for a step opens from its row.
 */

import type { ReactNode } from 'react'
import { StatusGlyph } from '../signal/StatusGlyph'
import { Section } from '../ui'
import { STAGE_LABELS, type PromptVersion } from './types'
import { effectiveTraffic, stepTest } from './promptLabCounts'
import { trafficWords } from './VersionStateMark'

export interface StageRow {
  stage: string
  active: PromptVersion | null
  candidate: PromptVersion | null
}

/**
 * @internal Exported for tests only. The active version and the test per step, picked by
 * the same `stepTest` the banner counts with (a test that gets traffic first, then grade).
 */
export function scoreboardRows(stages: readonly string[], grouped: Readonly<Record<string, PromptVersion[]>>): StageRow[] {
  return stages.map((stage) => {
    const { active, candidate } = stepTest(grouped[stage] ?? [])
    return { stage, active, candidate }
  })
}

/** A version's grade, or nothing when no version on the page has one (the status line says so once). */
function grade(p: PromptVersion, anyGrades: boolean): string | null {
  if (p.avg_judge_score != null) return `score ${Math.round(p.avg_judge_score * 100)}%`
  return anyGrades ? 'no grades yet' : null
}

function VersionCell({ p, anyGrades }: { p: PromptVersion; anyGrades: boolean }) {
  const g = grade(p, anyGrades)
  return (
    <>
      <span className="break-words text-fg-secondary">{p.version}</span>
      {g ? <> · <span className={p.avg_judge_score == null ? undefined : 'font-medium tabular-nums text-fg'}>{g}</span></> : null}
    </>
  )
}

/** Who reads this step's reports: the version in use from the left, the versions under test from the right. */
function SplitBar({ versions }: { versions: readonly PromptVersion[] }) {
  const parts = versions
    .map((p) => ({ p, share: effectiveTraffic(p, versions) }))
    .filter((x) => x.share > 0)
    .sort((a, b) => Number(b.p.is_active) - Number(a.p.is_active))
  const words = parts.map((x) => `${x.p.version} ${x.share}%`).join(', ')
  const tested = parts.filter((x) => !x.p.is_active).reduce((n, x) => n + x.share, 0)
  return (
    <span className="flex min-w-0 items-center gap-2">
      <span role="img" aria-label={words ? `Share of reports: ${words}` : 'No version reads reports'} title={words || undefined} className="flex h-2.5 min-w-0 flex-1 gap-0.5" data-testid="prompt-split">
        {parts.map((x) => (
          <span key={x.p.id} className={`h-full min-w-1 ${x.p.is_active ? 'bg-fg-secondary' : 'bg-info'}`} style={{ width: `${x.share}%` }} data-share={x.share} />
        ))}
      </span>
      <span className="w-9 shrink-0 text-right tabular-nums text-info-foreground">{tested > 0 ? `${tested}%` : ''}</span>
    </span>
  )
}

/** @internal Exported for tests only. One plain verdict per step. */
export function stageVerdict(row: StageRow): { text: string; tone: 'ok' | 'warn' | 'muted' } {
  if (!row.candidate) return { text: 'Nothing being tested', tone: 'muted' }
  const a = row.active?.avg_judge_score
  const c = row.candidate.avg_judge_score
  // A test at 0% of traffic is not running: no report reaches it, so no grade ever will.
  if (!(row.candidate.traffic_percentage > 0)) return { text: 'Not started: gets no reports', tone: 'warn' }
  // ADR 0089: the share only applies once an owner or admin approved it.
  if (row.candidate.rollout_approved_at === null) return { text: 'Waiting for approval: gets no reports yet', tone: 'warn' }
  if (c == null) return { text: `Testing on ${trafficWords(row.candidate.traffic_percentage)}, waiting for grades`, tone: 'muted' }
  if (a == null) return { text: 'Test has grades, the version in use has none', tone: 'muted' }
  const diff = Math.round((c - a) * 100)
  if (diff > 0) return { text: `Test is ahead by ${diff} points: ready for your approval`, tone: 'ok' }
  if (diff < 0) return { text: `Test is behind by ${-diff} points`, tone: 'warn' }
  return { text: 'Test and version in use grade the same', tone: 'muted' }
}

const VERDICT_TONE = { ok: 'text-ok-foreground', warn: 'text-warn-foreground', muted: 'text-fg-secondary' } as const

/**
 * @internal Exported for tests only. Steps with nothing under test and no grades on the
 * version in use say the same thing row after row (2026-11-18: ten identical rows), so
 * they fold into one group; steps under test, or graded, stay as their own rows.
 */
export function splitScoreboardRows(rows: readonly StageRow[]): { shown: StageRow[]; baselineOnly: StageRow[] } {
  const shown: StageRow[] = []
  const baselineOnly: StageRow[] = []
  for (const row of rows) {
    if (!row.candidate && row.active?.avg_judge_score == null) baselineOnly.push(row)
    else shown.push(row)
  }
  // Steps under test first, then graded ones.
  shown.sort((a, b) => Number(Boolean(b.candidate)) - Number(Boolean(a.candidate)))
  // A lone baseline row is not worth a group.
  if (baselineOnly.length === 1) return { shown: [...shown, ...baselineOnly], baselineOnly: [] }
  return { shown, baselineOnly }
}

// mushi-mushi-allowlist: intentional arbitrary layout (calc/fr/%/canvas): five aligned columns from lg up
const ROW_GRID = 'grid w-full min-w-0 grid-cols-1 items-center gap-x-4 gap-y-1 px-2 py-2 text-left text-sm lg:grid-cols-[minmax(0,9rem)_minmax(0,1.1fr)_minmax(8rem,1fr)_minmax(0,1.1fr)_minmax(0,1.5fr)]'

function ScoreRow({ row, versions, selected, onOpen, anyGrades }: { row: StageRow; versions: readonly PromptVersion[]; selected: string | null; onOpen: (stage: string) => void; anyGrades: boolean }) {
  const verdict = stageVerdict(row)
  return (
    <li className="min-w-0">
      <button
        type="button"
        onClick={() => onOpen(row.stage)}
        aria-current={selected === row.stage ? 'true' : undefined}
        className={`${ROW_GRID} focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand/50 ${selected === row.stage ? 'row-chosen' : 'hover:bg-surface-hover'}`}
      >
        <span className="font-medium text-fg">{STAGE_LABELS[row.stage] ?? row.stage}</span>
        <span className="min-w-0 text-fg-secondary">
          <span className="lg:sr-only">In use: </span>
          {row.active ? (
            <VersionCell p={row.active} anyGrades={anyGrades} />
          ) : (
            'none'
          )}
        </span>
        <SplitBar versions={versions} />
        <span className="min-w-0 text-fg-secondary">
          {/* "Test version", not "Testing": a test at 0% is not being tested (r8 walk #26: "Steps testing 0"
              beside "Testing: v2-experiment · Not started"). */}
          <span className="lg:sr-only">Test version: </span>
          {row.candidate ? (
            <VersionCell p={row.candidate} anyGrades={anyGrades} />
          ) : (
            'none'
          )}
        </span>
        <span className={`inline-flex items-center gap-1 ${VERDICT_TONE[verdict.tone]}`}>
          {verdict.tone !== 'muted' && <StatusGlyph tone={verdict.tone} />}
          {verdict.text}
        </span>
      </button>
    </li>
  )
}

export function PromptScoreboard({
  stages,
  grouped,
  selected,
  onOpen,
  headingExtra,
}: {
  stages: readonly string[]
  grouped: Readonly<Record<string, PromptVersion[]>>
  selected: string | null
  onOpen: (stage: string) => void
  /** Help beside the heading (the stage tab strip that used to carry it is gone). */
  headingExtra?: ReactNode
}) {
  const rows = scoreboardRows(stages, grouped)
  if (rows.length === 0) return null
  const { shown, baselineOnly } = splitScoreboardRows(rows)
  // "no grades yet" on every version said one fact five times (round-2 review, 2026-11-18).
  const anyGrades = stages.some((s) => (grouped[s] ?? []).some((p) => p.avg_judge_score != null))
  return (
    <Section title="Which version reads the reports?" action={headingExtra}>
      <div className="min-w-0" data-testid="prompt-scoreboard">
        <div aria-hidden className={`${ROW_GRID} hidden border-b border-edge-subtle font-medium text-fg-secondary lg:grid`} data-testid="prompt-scoreboard-head">
          <span>Step</span>
          <span className="inline-flex items-center gap-1.5"><span className="size-2 bg-fg-secondary" />In use</span>
          <span>Share of reports</span>
          <span className="inline-flex items-center gap-1.5"><span className="size-2 bg-info" />Test version</span>
          <span>Status</span>
        </div>
        <ul className="list-none divide-y divide-edge-subtle p-0">
          {shown.map((row) => (
            <ScoreRow key={row.stage} row={row} versions={grouped[row.stage] ?? []} selected={selected} onOpen={onOpen} anyGrades={anyGrades} />
          ))}
        </ul>
        {baselineOnly.length > 0 && (
          <details
            className="group border-t border-edge-subtle"
            data-testid="prompt-scoreboard-baseline"
            open={baselineOnly.some((r) => r.stage === selected) || undefined}
          >
            <summary className={`${ROW_GRID} cursor-pointer list-none text-fg-secondary hover:bg-surface-hover`}>
              <span className="font-medium text-fg">{baselineOnly.length} {shown.length > 0 ? 'more steps' : 'steps'}</span>
              <span>{anyGrades ? 'In use only, no grades yet' : 'In use only'}</span>
              <span className="hidden lg:block" />
              <span>Nothing being tested</span>
              <span className="underline underline-offset-2 group-open:hidden">Show them</span>
              <span className="hidden underline underline-offset-2 group-open:inline">Hide them</span>
            </summary>
            <ul className="list-none divide-y divide-edge-subtle border-t border-edge-subtle p-0">
              {baselineOnly.map((row) => (
                <ScoreRow key={row.stage} row={row} versions={grouped[row.stage] ?? []} selected={selected} onOpen={onOpen} anyGrades={anyGrades} />
              ))}
            </ul>
          </details>
        )}
      </div>
    </Section>
  )
}
