/**
 * FILE: apps/admin/src/components/health/HealthNeedsYou.tsx
 * PURPOSE: The first part of Health → Overview: what is wrong, worst first, each row with the button that
 *          does something about it; one calm line when nothing is.
 */

import type { ComponentProps } from 'react'
import { Link } from 'react-router-dom'
import { ProblemRows } from '../problems/ProblemRows'
import { StatusGlyph } from '../signal/StatusGlyph'
import { Btn, Section } from '../ui'
import { jobName, type HealthProblem } from './healthProblems'
import type { HealthTabId } from './HealthStatsTypes'
import type { RunnableJob } from './scheduledJobs'
import { RecoverAnswer, RecoverButton } from './StuckReportsRow'
import type { StuckReports } from './stuckReports'

interface Props {
  problems: readonly HealthProblem[]
  /** The server listed scheduled jobs: with none there is nothing to call fine. */
  hasJobs: boolean
  stuck: StuckReports
  /** The server runs a job by hand for owners and admins only. */
  canRunJobs: boolean
  canSetUp: boolean
  running: string | null
  onRunJob: (job: RunnableJob) => void
  onTab: (tab: HealthTabId) => void
  onReload: () => void
  freshness: ComponentProps<typeof Section>['freshness']
}

export function HealthNeedsYou({ problems, hasJobs, stuck, canRunJobs, canSetUp, running, onRunJob, onTab, onReload, freshness }: Props) {
  const button = (action: HealthProblem['action'], variant: 'primary' | 'ghost') => {
    const size = variant === 'primary' ? 'md' : 'sm'
    switch (action.kind) {
      case 'recover':
        return <RecoverButton stuck={stuck} canRun={canRunJobs} variant={variant} label={action.label} />
      case 'run':
        return canRunJobs ? (
          <Btn kind="run" size={size} variant={variant} loading={running === action.job} title={`Runs ${jobName(action.job)} now; it spends AI budget.`} onClick={() => onRunJob(action.job)}>
            {action.label}
          </Btn>
        ) : null
      case 'tab':
        return <Btn kind="open" size={size} variant={variant} onClick={() => onTab(action.tab)}>{action.label}</Btn>
      case 'reload':
        return <Btn kind="bring" glyph="refresh" size={size} variant={variant} onClick={onReload}>{action.label}</Btn>
      case 'setup':
        return canSetUp ? <Btn kind="open" size={size} variant={variant} to="/onboarding">{action.label}</Btn> : null
    }
  }
  return (
    <Section title={problems.length > 0 ? 'Needs you' : 'All clear'} freshness={freshness}>
      {problems.length > 0 ? (
        <ProblemRows testId="health-problems" problems={problems.map((p) => ({ ...p, action: (variant) => button(p.action, variant) }))} />
      ) : (
        <p className="flex items-start gap-2 text-sm text-fg-secondary" data-testid="health-calm">
          <StatusGlyph tone="ok" className="mt-1" />
          <span>
            {hasJobs ? 'Mushi Mushi’s own AI calls and jobs are fine.' : 'Mushi Mushi’s own AI calls are fine.'} Your app’s uptime and errors are on{' '}
            <Link to="/dashboard" className="underline underline-offset-2 hover:text-fg">Home</Link>.
          </span>
        </p>
      )}
      <RecoverAnswer result={stuck.result} />
    </Section>
  )
}
