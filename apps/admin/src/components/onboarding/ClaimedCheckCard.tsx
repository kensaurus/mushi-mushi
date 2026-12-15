/**
 * FILE: apps/admin/src/components/onboarding/ClaimedCheckCard.tsx
 * PURPOSE: "Your site, checked": the free check a new account signed up from,
 *          shown first in onboarding (ADR 0075 §10: A1 is a diagnosis of the
 *          person's own app; the pre-written sample below it is not).
 *
 *          Precision first: only failed checks, worst first, at most five,
 *          each with its fix prompt. A clean check says what was looked at,
 *          never "secure". A deleted or unreadable report renders nothing:
 *          onboarding carries on with the sample, as before.
 */
import { useEffect, useRef, useState } from 'react'
import { trackAdHoc } from '../../lib/track'
import {
  checkedAddress,
  claimedCheckReportUrl,
  findingPrompt,
  loadClaimedCheck,
  worstFindings,
  type ClaimedCheckState,
  type ClaimedSeverity,
} from '../../lib/claimedCheck'
import { Card, CopyButton } from '../ui'
import { ContainedBlock, SignalChip } from '../report-detail/ReportSurface'
import { HelpNote } from '../ui/HelpNote'
import { LINK_ACCENT } from '../../lib/chipTone'

/** The words the check report on the docs site uses (apps/docs/lib/production-check.ts). */
const SEVERITY_WORD: Record<ClaimedSeverity, string> = {
  high: 'Fix first',
  medium: 'Fix soon',
  low: 'Nice to fix',
}

const SEVERITY_TONE: Record<ClaimedSeverity, 'danger' | 'warn' | 'neutral'> = {
  high: 'danger',
  medium: 'warn',
  low: 'neutral',
}

interface ClaimedCheckCardProps {
  checkId: string
  apiBase: string
  /** The app the check now belongs to, for the event only. */
  projectId?: string
  /** Test seam. */
  fetchImpl?: typeof fetch
}

export function ClaimedCheckCard({ checkId, apiBase, projectId, fetchImpl }: ClaimedCheckCardProps) {
  const [state, setState] = useState<ClaimedCheckState>({ phase: 'loading' })
  const tracked = useRef(false)

  useEffect(() => {
    let alive = true
    void loadClaimedCheck(apiBase, checkId, fetchImpl).then((next) => {
      if (alive) setState(next)
    })
    return () => {
      alive = false
    }
  }, [apiBase, checkId, fetchImpl])

  useEffect(() => {
    // A1 own-app: the person saw a diagnosis of their own site (ADR 0075 §10).
    // Sent once the app exists: activation-steps-load.ts reads it by project.
    if (state.phase !== 'ready' || state.check.status !== 'done' || tracked.current || !projectId) return
    tracked.current = true
    trackAdHoc('own_check_viewed', { project_id: projectId, failed: state.check.findings.length })
  }, [state, projectId])

  if (state.phase !== 'ready' || state.check.status !== 'done') return null
  const { check } = state
  const shown = worstFindings(check)
  const address = checkedAddress(check.url)
  const when = new Date(check.created_at).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })

  return (
    <Card className="p-5 space-y-3" data-testid="claimed-check">
      <div>
        <h2 className="text-base font-semibold text-fg">Your site, checked: {address}</h2>
        <p className="mt-0.5 text-xs text-fg-muted">
          From the free check on {when}. It looked at what any first visitor sees.
        </p>
      </div>
      {shown.length === 0 ? (
        <ContainedBlock tone="muted">
          <HelpNote data-testid="claimed-check-clean">
            Nothing to fix in what a first visitor sees. Bugs your users meet after that come in through the report
            button below.
          </HelpNote>
        </ContainedBlock>
      ) : (
        <ul className="space-y-3" data-testid="claimed-check-findings">
          {shown.map((f, i) => (
            <li key={`${f.rule}-${i}`} className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <SignalChip tone={SEVERITY_TONE[f.severity]}>{SEVERITY_WORD[f.severity]}</SignalChip>
                <span className="text-sm font-medium text-fg" data-testid="claimed-check-title">
                  {f.title}
                </span>
              </div>
              <p className="text-xs leading-relaxed text-fg-muted">{f.why}</p>
              <CopyButton value={findingPrompt(f)} label="Copy the fix prompt" copiedLabel="Copied" />
            </li>
          ))}
        </ul>
      )}
      <p className="text-2xs text-fg-faint">
        {check.findings.length > shown.length ? `${check.findings.length - shown.length} more in ` : 'More detail in '}
        <a href={claimedCheckReportUrl(check.id)} target="_blank" rel="noreferrer" className={LINK_ACCENT}>
          the full report
        </a>
        . The report holds only what is public on your site and is deleted 90 days after the check.
      </p>
    </Card>
  )
}
