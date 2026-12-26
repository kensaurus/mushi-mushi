/**
 * FILE: apps/admin/src/components/dashboard/FirstReportHero.tsx
 * PURPOSE: The report button has been seen in the app but no report has come
 *          yet. Home then asks for one thing above the numbers: a report from
 *          the user's own app, in the words Set up has. The console's test
 *          report is the same for everyone, so it is the second choice.
 */

import { useState } from 'react'
import { useSendTestReport } from '../../lib/useSendTestReport'
import { useRealtimeReload } from '../../lib/realtime'
import { invalidateSetupStatus } from '../../lib/useSetupStatus'
import { Btn, ResultChip, type ResultChipTone } from '../ui'
import { ActionPill, ContainedBlock, SignalChip } from '../report-detail/ReportSurface'
import { HelpNote } from '../ui/HelpNote'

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
        <div className="min-w-0 flex-1">
          <SignalChip tone="brand" className="text-3xs font-semibold">
            Start here
          </SignalChip>
          <h2 id="first-report-hero-title" className="text-sm font-semibold text-fg mt-1.5">
            Report something now from your app
          </h2>
          <ContainedBlock tone="muted" className="mt-2">
            <HelpNote>
              Open {projectName}, press the report button, write one line and send it. It shows here
              within a minute, with a plain-English diagnosis.
            </HelpNote>
            <p className="mt-1.5 flex items-center gap-1.5 text-xs text-fg-muted" aria-live="polite">
              <span aria-hidden className="inline-block h-1.5 w-1.5 rounded-full bg-brand motion-safe:animate-pulse" />
              {channelState === 'live'
                ? 'Waiting for your first report — this page updates by itself when one lands.'
                : 'Waiting for your first report — refresh after sending one.'}
            </p>
          </ContainedBlock>
          <div className="flex items-center gap-2 mt-2.5 flex-wrap">
            <Btn kind="run" glyph="plane"
              size="sm"
              variant="ghost"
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
