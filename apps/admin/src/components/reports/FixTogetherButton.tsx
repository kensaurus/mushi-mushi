/**
 * FILE: apps/admin/src/components/reports/FixTogetherButton.tsx
 * PURPOSE: "Fix selected together" (ADR 0111) on the Bugs bulk bar: the
 *          selected findings go into ONE pull request. The dialog asks one
 *          thing (who fixes them: your worker lane, or the app's cloud agent;
 *          with no lane of your own, the app's lanes on teammates' machines), then
 *          turns into the result: what went in, what was skipped and why,
 *          and what happens next. One main action per step.
 */

import { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { Badge, Btn } from '../ui'
import { Modal } from '../Modal'
import { usePageData } from '../../lib/usePageData'
import { appFixLanesFor, LANES_PATH, myLanesFor, type WorkLanesData } from '../../lib/workers'
import {
  FIX_TOGETHER_MAX,
  cloudChoiceLabel,
  fixAgentPath,
  fixTogetherHeadline,
  fixTogetherNext,
  fixTogetherRows,
  startFixTogether,
  type FixTogetherResult,
  type FixTogetherRow,
} from '../../lib/fixTogether'
import { HelpNote } from '../ui/HelpNote'
import { LINK_ACCENT } from '../../lib/chipTone'

const OUTCOME: Record<FixTogetherRow['outcome'], { label: string; tone: 'info' | 'neutral' | 'danger' }> = {
  started: { label: 'Going in', tone: 'info' },
  skipped: { label: 'Skipped', tone: 'neutral' },
  failed: { label: 'Not started', tone: 'danger' },
}

interface Props {
  projectId: string
  reportIds: string[]
  /** The finding's title for the result rows (the list already has it). */
  titleOf: (id: string) => string
  /** Called once something started, so the list can reload. */
  onStarted?: () => void
  'data-testid'?: string
}

export function FixTogetherButton({ projectId, reportIds, titleOf, onStarted, 'data-testid': testId = 'bulk-fix-together' }: Props) {
  const [open, setOpen] = useState(false)
  const ids = [...new Set(reportIds)]
  if (ids.length < 2) return null
  return (
    <>
      <Btn kind="fix" size="sm" variant="primary" onClick={() => setOpen(true)} data-testid={testId} title="One pull request that fixes all the selected findings">
        Fix selected together
      </Btn>
      {open && <FixTogetherDialog projectId={projectId} reportIds={ids} titleOf={titleOf} onStarted={onStarted} onClose={() => setOpen(false)} />}
    </>
  )
}

function FixTogetherDialog({ projectId, reportIds, titleOf, onStarted, onClose }: Omit<Props, 'data-testid'> & { onClose: () => void }) {
  const lanesPage = usePageData<WorkLanesData>(`${LANES_PATH}?projectId=${encodeURIComponent(projectId)}`, { scope: 'project' })
  const hosts = new Map((lanesPage.data?.hosts ?? []).map((h) => [h.id, h]))
  const own = myLanesFor(lanesPage.data, projectId)
  // No lane of your own: the app's lanes on teammates' machines, which you may queue on (2026-12-10).
  const lanes = own.length ? own : appFixLanesFor(lanesPage.data, projectId)
  // The cloud choice names the app's own fix agent (Cursor Cloud, Mushi Mushi (Claude), …; lib/fixAgentName), the one the server will use.
  const agentPage = usePageData<{ agent?: string | null }>(fixAgentPath(projectId), { scope: 'project' })
  const cloudLabel = cloudChoiceLabel(agentPage.data?.agent)
  const ready = lanes.filter((l) => hosts.get(l.hostId)?.canFixTogether)
  const [choice, setChoice] = useState<string | null>(null)
  const picked = choice ?? (ready[0]?.id ?? 'cloud')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<FixTogetherResult | null>(null)
  const navigate = useNavigate()
  const ids = reportIds.slice(0, FIX_TOGETHER_MAX)
  const leftOut = reportIds.length - ids.length

  const start = async () => {
    setBusy(true)
    setError(null)
    const res = await startFixTogether(projectId, ids, picked === 'cloud' ? { via: 'cloud' } : { via: 'worker', laneId: picked })
    setBusy(false)
    if (!res.ok) return setError(res.message)
    setResult(res.data)
    if (res.data.groups.length) onStarted?.()
  }

  if (result) {
    const rows = fixTogetherRows(result, titleOf)
    const next = fixTogetherNext(result)
    return (
      <Modal
        open
        onClose={onClose}
        title="Fix selected together"
        size="md"
        footer={
          <div className="flex justify-end gap-1.5">
            <Btn kind="quiet" variant="ghost" onClick={onClose}>Close</Btn>
            {result.groups.length > 0 && (
              <Btn kind="open" data-primary variant="primary" onClick={() => navigate('/fixes')} data-testid="fix-together-open-fixes">
                Open Fixes
              </Btn>
            )}
          </div>
        }
      >
        <div className="flex flex-col gap-2 text-sm" data-testid="fix-together-result">
          <p className="font-medium text-fg" data-testid="fix-together-headline">{fixTogetherHeadline(result)}</p>
          {result.splitReason && <p className="text-fg-secondary">{result.splitReason}</p>}
          <ul className="flex flex-col gap-1.5">
            {rows.map((r) => (
              <li key={`${r.outcome}-${r.reportId}`} data-testid="fix-together-row" data-outcome={r.outcome}>
                <Badge tone={OUTCOME[r.outcome].tone}>{OUTCOME[r.outcome].label}</Badge>{' '}
                <Link to={`/reports/${r.reportId}`} className={LINK_ACCENT}>{r.title}</Link>
                <span className="text-fg-secondary"> — {r.detail}</span>
              </li>
            ))}
          </ul>
          {next && <p className="text-fg-secondary">{next}</p>}
        </div>
      </Modal>
    )
  }

  return (
    <Modal
      open
      onClose={onClose}
      dismissible={!busy}
      title={`Fix ${ids.length} findings in one pull request`}
      size="sm"
      footer={
        <div className="flex justify-end gap-1.5">
          <Btn kind="quiet" variant="ghost" onClick={onClose} disabled={busy}>Cancel</Btn>
          <Btn kind="fix" data-primary variant="primary" onClick={() => void start()} loading={busy} data-testid="fix-together-start">
            Start the fix
          </Btn>
        </div>
      }
    >
      <div className="flex flex-col gap-3 text-sm">
        <HelpNote>
          One agent fixes them together and opens one pull request. Findings already being fixed, closed, or not fixable stay out, and the result says why.
          {leftOut > 0 ? ` Only the first ${FIX_TOGETHER_MAX} go in; send the other ${leftOut} next.` : ''}
        </HelpNote>
        <fieldset className="flex flex-col gap-1.5" data-testid="fix-together-who">
          <legend className="mb-1 text-xs font-medium text-fg-muted">Who fixes them</legend>
          {lanes.map((l) => {
            const can = hosts.get(l.hostId)?.canFixTogether === true
            return (
              <label key={l.id} className={`flex items-center gap-2 ${can ? '' : 'opacity-60'}`}>
                <input type="radio" name="fix-together-who" checked={picked === l.id} disabled={!can || busy} onChange={() => setChoice(l.id)} />
                <span className="text-fg">{hosts.get(l.hostId)?.mine ? `Your worker: ${l.name}` : `Team worker: ${l.name}`}</span>
                {!hosts.get(l.hostId)?.mine && hosts.get(l.hostId)?.hostname && <span className="text-xs text-fg-muted">on {hosts.get(l.hostId)!.hostname}</span>}
                {!can && <span className="text-xs text-fg-muted">update Mushi Mushi on that machine to use it</span>}
              </label>
            )
          })}
          <label className="flex items-center gap-2">
            <input type="radio" name="fix-together-who" checked={picked === 'cloud'} disabled={busy} onChange={() => setChoice('cloud')} />
            <span className="text-fg" data-testid="fix-together-cloud-label">{cloudLabel}</span>
          </label>
        </fieldset>
        {error && <p className="text-danger" role="alert" data-testid="fix-together-error">{error}</p>}
      </div>
    </Modal>
  )
}
