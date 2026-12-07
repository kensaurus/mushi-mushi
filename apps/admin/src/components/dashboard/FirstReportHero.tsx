/**
 * FILE: apps/admin/src/components/dashboard/FirstReportHero.tsx
 * PURPOSE: When the SDK is installed but no real bug reports have landed
 *          yet, the regular dashboard collapses into a wall of zeros which
 *          buries the user's real next action ("send a test report").
 *
 *          This hero promotes that single CTA above the metric grid for
 *          the brief window where the user is "almost live" — addressing
 *          the audit P1 finding that new accounts couldn't tell what to
 *          do next on their freshly-set-up project.
 */

import { useState } from 'react'
import { useSendTestReport } from '../../lib/useSendTestReport'
import { useRealtimeReload } from '../../lib/realtime'
import { invalidateSetupStatus } from '../../lib/useSetupStatus'
import { Btn, ResultChip, type ResultChipTone } from '../ui'
import { ActionPill, ContainedBlock, SignalChip } from '../report-detail/ReportSurface'

interface Props {
  projectId: string
  projectName: string
  onReportSent?: () => void
}

const HERO_CLASS =
  'relative overflow-hidden rounded-lg border border-brand/30 bg-gradient-to-br from-brand/8 via-surface-raised/40 to-surface-raised/10 p-4 mb-4'

type SendStatus = 'idle' | 'running' | 'pass' | 'fail'

// Rendered next to the CTA so the result is sticky after the toast fades.
// Mapping lives close to the consumer because the CTA semantics — pass after
// running, error message preserved on fail — are specific to this hero.
function statusToTone(status: SendStatus): ResultChipTone {
  if (status === 'running') return 'running'
  if (status === 'pass') return 'success'
  if (status === 'fail') return 'error'
  return 'idle'
}

export function FirstReportHero({ projectId, projectName, onReportSent }: Props) {
  // Live "waiting for first report" state (audit 2026-10-20, Phase 2): the
  // moment a report lands, every setup surface refreshes without a reload.
  const { channelState } = useRealtimeReload(
    [{ table: 'reports', event: 'INSERT', filter: `project_id=eq.${projectId}` }],
    invalidateSetupStatus,
    { debounceMs: 1000 },
  )
  const sendTestReport = useSendTestReport()
  const [status, setStatus] = useState<SendStatus>('idle')
  const [sentAt, setSentAt] = useState<string | null>(null)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)

  async function send() {
    setStatus('running')
    setErrorMessage(null)
    const res = await sendTestReport(projectId)
    if (res.ok) {
      setStatus('pass')
      setSentAt(new Date().toISOString())
      onReportSent?.()
    } else {
      setStatus('fail')
      setErrorMessage(res.message)
    }
  }

  return (
    <section aria-labelledby="first-report-hero-title" className={HERO_CLASS}>
      <div className="flex items-start gap-3 flex-wrap">
        <span className="inline-flex items-center justify-center w-8 h-8 rounded-md bg-brand text-brand-fg font-bold text-sm shrink-0">
          P
        </span>
        <div className="min-w-0 flex-1">
          <SignalChip tone="brand" className="text-3xs font-semibold">
            Plan · Start here
          </SignalChip>
          <h2 id="first-report-hero-title" className="text-sm font-semibold text-fg mt-1.5">
            Send a test report from{' '}
            <span className="font-mono text-fg">{projectName}</span>
          </h2>
          <ContainedBlock tone="muted" className="mt-2">
            <p className="text-2xs text-fg-secondary leading-snug max-w-prose">
              Your SDK is wired up, but no real users have flagged a bug yet. Fire a synthetic
              report so you can watch one full Plan → Do → Check loop without waiting on traffic.
            </p>
            <p className="mt-1.5 flex items-center gap-1.5 text-2xs text-fg-muted" aria-live="polite">
              <span aria-hidden className="inline-block h-1.5 w-1.5 rounded-full bg-brand motion-safe:animate-pulse" />
              {channelState === 'live'
                ? 'Waiting for your first report — this page updates by itself when one lands.'
                : 'Waiting for your first report — refresh after sending one.'}
            </p>
          </ContainedBlock>
          <div className="flex items-center gap-2 mt-2.5 flex-wrap">
            <Btn kind="run" glyph="plane"
              size="sm"
              variant={status === 'pass' ? 'ghost' : 'primary'}
              onClick={send}
              loading={status === 'running'}
              // "Send another" must stay clickable (QA 286): only a send in flight blocks it.
              disabled={status === 'running'}
            >
              {status === 'pass' ? 'Send another' : 'Send test report'}
            </Btn>
            {status !== 'idle' && (
              <ResultChip tone={statusToTone(status)} at={status === 'pass' ? sentAt : null}>
                {status === 'running' && 'Submitting test report…'}
                {status === 'pass' && 'Test report sent. It shows in Reports in a few seconds.'}
                {status === 'fail' && (errorMessage ?? 'Submission failed')}
              </ResultChip>
            )}
            {status === 'pass' && (
              <ActionPill to="/reports" tone="brand">
                Open Reports →
              </ActionPill>
            )}
            <ActionPill to="/onboarding" tone="neutral">
              Open the full setup guide →
            </ActionPill>
          </div>
        </div>
      </div>
    </section>
  )
}
