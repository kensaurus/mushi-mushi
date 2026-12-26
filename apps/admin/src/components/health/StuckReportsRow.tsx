/**
 * FILE: apps/admin/src/components/health/StuckReportsRow.tsx
 * PURPOSE: Reports stuck before triage, with the button that recovers them and what it did:
 *          Health → Scheduled jobs draws the whole row, "Nothing stuck" when calm; the overview has the
 *          problem in its own list and takes the button and the answer from here.
 */

import { Btn } from '../ui'
import { StatusMark, type RunStatus } from '../signal/StatusMark'
import { useEntitlements } from '../../lib/useEntitlements'
import { ADMIN_ONLY_HINT } from '../../lib/orgPermissions'
import { stuckSummary, type StuckReports } from './stuckReports'

export function RecoverButton({ stuck, canRun, variant, label = 'Run recovery now' }: { stuck: StuckReports; canRun: boolean; variant: 'primary' | 'ghost'; label?: string }) {
  const { canEditProject } = useEntitlements()
  // A viewer reads the page's own line.
  if (!canRun) return canEditProject ? <span className="text-sm text-fg-secondary">{ADMIN_ONLY_HINT}</span> : null
  return (
    <Btn kind="run"
      size={variant === 'primary' ? 'md' : 'sm'}
      variant={variant}
      loading={stuck.busy}
      disabled={stuck.busy}
      onClick={() => void stuck.recover()}
      title="Re-sends stuck reports to triage for this app; it spends AI budget."
      data-testid="pipeline-recovery-run"
    >
      {label}
    </Btn>
  )
}

export function RecoverAnswer({ result }: { result: StuckReports['result'] }) {
  if (!result) return null
  return (
    <p className={`text-sm ${result.ok ? 'text-ok-foreground' : 'text-danger-foreground'}`} role="status" data-testid="pipeline-recovery-result">
      {result.message}
    </p>
  )
}

export function StuckReportsRow({ stuck, canRun }: { stuck: StuckReports; canRun: boolean }) {
  const { stats } = stuck
  if (!stats) return stuck.loading ? null : <p className="text-sm text-fg-secondary">Not checked.</p>
  const any = stats.recoverable > 0
  const status: RunStatus = any ? (stats.strandedReports > 0 || stats.retryableFailed > 0 ? 'failed' : 'slow') : 'passed'
  return (
    <div data-testid="pipeline-recovery" data-status={status}>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <p className="flex min-w-0 items-start gap-2 text-sm font-medium text-fg">
          <StatusMark status={status} className="mt-1 shrink-0" />
          <span className="min-w-0">{stuckSummary(stats)}</span>
        </p>
        <RecoverButton stuck={stuck} canRun={canRun} variant={any ? 'primary' : 'ghost'} />
      </div>
      <RecoverAnswer result={stuck.result} />
    </div>
  )
}
