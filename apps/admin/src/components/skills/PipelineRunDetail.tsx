/**
 * One pipeline run: what it is and its bug, the step that waits for a person with its three answers,
 * and every step on a line.
 */

import { useState } from 'react'
import { useEntitlements } from '../../lib/useEntitlements'
import { SurfacePanel, Btn } from '../ui'
import { LINK_ACCENT } from '../../lib/chipTone'
import { nextCheckinStep } from '../../lib/skillPipelines'
import { pipelineIsOpen, pipelineLineSteps } from '../../lib/skillRunSteps'
import { skillSlugIsSecondary } from '../../lib/skillDisplay'
import type { PipelineRun, PipelineStep } from './skillPipelineTypes'
import { skillName, BugTitle, PipelineStatus } from './SkillPipelineBits'
import { RunSteps } from './RunSteps'

const LINK = 'text-accent-foreground underline underline-offset-2 hover:text-accent'

export function PipelineRunDetail({
  run,
  skillTitleMap,
  onClose,
  onOpenSkill,
  onAbort,
  aborting,
  onCheckin,
  checkingIn,
  addToast,
  embedded = false,
}: {
  run: PipelineRun
  skillTitleMap: Map<string, string>
  onClose: () => void
  onOpenSkill: (slug: string) => void
  onAbort: (runId: string) => void
  aborting: boolean
  onCheckin: (runId: string, stepIndex: number, status: 'passed' | 'failed' | 'skipped') => void
  checkingIn: boolean
  addToast: (t: { type: string; message: string }) => void
  embedded?: boolean
}) {
  const steps: PipelineStep[] = [...(run.steps ?? run.skill_pipeline_step_runs ?? [])].sort((a, b) => a.step_index - b.step_index)
  const runOpen = pipelineIsOpen(run.status)
  const name = skillName(run.root_skill_slug, skillTitleMap)
  const { canEditProject } = useEntitlements()
  const checkinTarget = canEditProject && runOpen ? nextCheckinStep(steps) : null

  const [copying, setCopying] = useState(false)

  const copyPacket = async () => {
    if (!run.context_packet) return
    setCopying(true)
    try {
      await navigator.clipboard.writeText(run.context_packet)
      addToast({ type: 'success', message: 'Copied to clipboard — paste into Cursor' })
    } catch {
      addToast({ type: 'error', message: "Couldn't copy — try selecting the text manually" })
    } finally {
      setTimeout(() => setCopying(false), 1500)
    }
  }

  const panelBody = (
    <>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1 basis-48">
          <Btn
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => onOpenSkill(run.root_skill_slug)}
            className={`!px-0 !py-0 !border-0 !bg-transparent hover:!bg-transparent truncate block text-left font-bold ${LINK_ACCENT}`}
          >
            {name}
            {skillSlugIsSecondary(run.root_skill_slug, name) ? (
              <span className="ml-1.5 text-xs font-normal text-fg-muted">{run.root_skill_slug}</span>
            ) : null}
          </Btn>
          {run.report_id ? (
            <p className="text-sm text-fg">
              <BugTitle reportId={run.report_id} reportTitle={run.report_title} fallback={`Report: ${run.report_id.slice(0, 8)}`} />
            </p>
          ) : null}
          <div className="mt-1 flex flex-wrap items-center gap-x-2 text-sm text-fg-secondary">
            <PipelineStatus status={run.status} mode={run.mode} />
            <span>{run.mode === 'cloud' ? 'On Cursor Cloud' : 'In your editor'}</span>
            <span title="The run's short id, for the CLI">{run.id.slice(0, 8)}</span>
          </div>
        </div>
        {!embedded ? (
          <Btn kind="quiet" type="button" variant="ghost" size="sm" onClick={onClose} aria-label="Close">✕</Btn>
        ) : null}
      </div>

      {checkinTarget ? (
        <div className="flex flex-col gap-2 border-t border-rule-subtle pt-3" data-testid="pipeline-step-checkin">
          <p className="text-sm text-fg">
            Step {checkinTarget.step_index + 1}:{' '}
            <span className="font-semibold">
              {skillName(checkinTarget.skill_slug, skillTitleMap)}
            </span>{' '}
            {run.mode === 'cloud'
              ? 'is with the Cursor Cloud agent. It checks in by itself; mark it here only if it is stuck.'
              : 'is waiting for you. When your local agent finishes it, mark the result here.'}
          </p>
          <div className="flex flex-wrap gap-1.5">
            <Btn kind="save"
              type="button"
              size="sm"
              variant={run.mode === 'cloud' ? 'ghost' : 'primary'}
              disabled={checkingIn}
              onClick={() => onCheckin(run.id, checkinTarget.step_index, 'passed')}
            >
              Mark done
            </Btn>
            <Btn kind="save"
              type="button"
              size="sm"
              variant="ghost"
              disabled={checkingIn}
              onClick={() => onCheckin(run.id, checkinTarget.step_index, 'skipped')}
            >
              Skip step
            </Btn>
            <Btn kind="save" glyph="cross"
              type="button"
              size="sm"
              variant="ghost"
              disabled={checkingIn}
              onClick={() => onCheckin(run.id, checkinTarget.step_index, 'failed')}
            >
              Mark failed
            </Btn>
          </div>
        </div>
      ) : null}

      <div className="border-t border-rule-subtle pt-3">
        <RunSteps
          label={`Steps of ${name}`}
          steps={pipelineLineSteps({ status: run.status, mode: run.mode, steps }, (slug) => skillName(slug, skillTitleMap))}
          extra={(i) => {
            const step = steps[i]!
            return (
              <>
                {step.agent_ref ? (
                  <a href={`https://cursor.com/agents/${step.agent_ref}`} target="_blank" rel="noopener noreferrer" className={LINK} title={`Cursor agent ${step.agent_ref}`}>Agent</a>
                ) : null}
                {step.pr_url ? <a href={step.pr_url} target="_blank" rel="noopener noreferrer" className={LINK}>PR</a> : null}
              </>
            )
          }}
        />
      </div>

      {run.context_packet || (canEditProject && runOpen) ? (
        <div className="flex flex-wrap gap-1.5 border-t border-rule-subtle pt-3">
          {run.context_packet ? (
            <Btn kind="bring" glyph="copy" type="button" variant="tonal" size="sm" onClick={copyPacket} disabled={copying} title="Copy run packet for local Cursor agent">
              {copying ? 'Copied!' : 'Copy packet'}
            </Btn>
          ) : null}
          {canEditProject && runOpen ? (
            <Btn kind="destructive" glyph="stop"
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => onAbort(run.id)}
              disabled={aborting}
              title="Cancel pipeline run"
            >
              {aborting ? '…' : 'Cancel'}
            </Btn>
          ) : null}
        </div>
      ) : null}

      {run.mode === 'handoff' ? (
        <p className="text-sm text-fg-secondary wrap-anywhere">
          In a terminal: <code className="font-mono">mushi pipeline watch {run.id.slice(0, 8)}</code>, and{' '}
          <code className="font-mono">mushi pipeline checkin {run.id.slice(0, 8)} --step 0 --status passed</code> for each step.
        </p>
      ) : (
        <p className="text-sm text-fg-secondary">Each step starts on Cursor Cloud on its own, and its agent checks in when it is done.</p>
      )}
    </>
  )

  if (embedded) {
    return <div className="flex flex-col gap-3">{panelBody}</div>
  }

  return (
    <SurfacePanel className="flex w-full shrink-0 flex-col gap-3 pt-4 lg:w-96">
      {panelBody}
    </SurfacePanel>
  )
}
