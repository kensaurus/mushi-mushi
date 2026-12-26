/**
 * FILE: apps/admin/src/components/releases/SecurityProofPanel.tsx
 * PURPOSE: A release's Security proof (Plan 025 P4, ADR 0074): did the scans
 *          that ran in the app's own CI come back green for the commit this
 *          release ships? Four scans on one rail (Dependencies → Secrets →
 *          AI review → Live site), each an icon with its state mark; a scan that
 *          ran opens its findings and their reports.
 *
 *          A lane that never ran reads "No result", never green. A release
 *          without a commit reads "Not pinned" and offers the app's recent
 *          deploys to pin with one click. With no scans at all the panel is two
 *          steps: add the workflow, pin the commit.
 *
 * Data: GET  /v1/admin/projects/:pid/security-proof?release=<rid>
 *       PUT  /v1/admin/projects/:pid/releases/:rid/commit        { commit_sha }
 *       GET  /v1/admin/projects/:pid/security-workflow           { path, yaml }
 *       POST /v1/admin/projects/:pid/security-workflow/pr        { prUrl }
 */

import { useCallback, useEffect, useState, type ComponentType, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { apiFetch, apiFetchMutate } from '../../lib/supabase'
import { ServerUpdateWords } from './ServerUpdateWords'
import { actionErrorText } from '../../lib/actionErrorText'
import { LINK_ACCENT } from '../../lib/chipTone'
import {
  dedupeText,
  LANE_STATE_LABEL,
  LANE_TOOL,
  connectorClass,
  laneFindings,
  locationText,
  PROOF_BADGE,
  proofNeverRan,
  proveCommand,
  severitySummary,
  scanSeverityTone,
  SHA_RE,
  type LaneProof,
  type SecurityLane,
  type SecurityProofData,
} from '../../lib/releaseShipView'
import { securityTab, type TabState } from '../../lib/releaseDrawerView'
import { IconCatalog, IconGlobe, IconIntelligence, IconKey } from '../icons'
import { StatusMark, type RunStatus } from '../signal/StatusMark'
import { Badge, Btn, Callout, CodeValue, CopyButton, Input, LogBlock, RelativeTime, Skeleton } from '../ui'
import { Details } from '../ui/Details'
import { PageLoadError } from '../PageLoadError'
import { HelpNote } from '../ui/HelpNote'
import type { DeployRow } from './DeployTimeline'
import { ConnectGithubAgain } from '../ConnectGithubAgain'

interface Props {
  projectId: string
  releaseId: string
  /** Viewers read the proof but cannot pin a commit or open a PR. */
  canEdit: boolean
  /** The app's recent deploys: a commit to pin with one click. */
  deploys?: readonly DeployRow[]
  /** The tab's own mark follows this panel's state. */
  onState?: (state: TabState) => void
}

type Load =
  | { kind: 'loading' }
  | { kind: 'ready'; proof: SecurityProofData }
  | { kind: 'pending' }
  | { kind: 'error'; message: string; code: string | null }

export function SecurityProofPanel({ projectId, releaseId, canEdit, deploys, onState }: Props) {
  const [load, setLoad] = useState<Load>({ kind: 'loading' })
  const [open, setOpen] = useState<SecurityLane | null>(null)
  const path = `/v1/admin/projects/${projectId}/security-proof?release=${encodeURIComponent(releaseId)}`

  const reload = useCallback(async () => {
    const res = await apiFetch<SecurityProofData>(path, { cache: 'no-store' })
    if (res.ok && res.data && Array.isArray(res.data.lanes) && res.data.state in PROOF_BADGE) setLoad({ kind: 'ready', proof: { ...res.data, findings: res.data.findings ?? [] } })
    else if (res.error?.code === 'MIGRATION_PENDING') setLoad({ kind: 'pending' })
    else setLoad({ kind: 'error', message: res.error?.message ?? 'The Security proof could not be read.', code: res.error?.code ?? null })
  }, [path])

  useEffect(() => {
    void reload()
  }, [reload])

  useEffect(() => {
    if (load.kind === 'ready') onState?.(securityTab(load.proof))
  }, [load, onState])

  return (
    <section aria-labelledby={`proof-${releaseId}`} data-testid="security-proof-panel" className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <h3 id={`proof-${releaseId}`} className="sr-only">Security proof</h3>
        {load.kind === 'ready' && (
          <Badge tone={PROOF_BADGE[load.proof.state].tone} aria-label={`Security proof: ${PROOF_BADGE[load.proof.state].label}`}>
            {PROOF_BADGE[load.proof.state].label}
          </Badge>
        )}
        {load.kind === 'ready' && load.proof.commitSha && <CodeValue value={load.proof.commitSha.slice(0, 12)} inline copyable={false} />}
      </div>

      {load.kind === 'loading' && (
        <div className="space-y-2" aria-busy="true" aria-label="Reading the Security proof">
          <Skeleton className="h-4 w-2/3" />
          <Skeleton className="h-16 w-full" />
        </div>
      )}

      {load.kind === 'pending' && (
        <Callout tone="neutral">
          <span role="status">The Security proof is not switched on for this server yet. <ServerUpdateWords /> Releases still ship as before.</span>
        </Callout>
      )}

      {load.kind === 'error' && <PageLoadError error={load.message} code={load.code} resource="Security proof" endpoint={path} onRetry={() => void reload()} />}

      {load.kind === 'ready' && (
        <>
          <LaneRail lanes={load.proof.lanes} neverRan={proofNeverRan(load.proof)} open={open} onToggle={(l) => setOpen((cur) => (cur === l ? null : l))} />
          {!proofNeverRan(load.proof) && <p className="text-xs text-fg-secondary">{load.proof.headline}</p>}
          {open && (
            <LaneDetail
              lane={load.proof.lanes.find((l) => l.lane === open) ?? null}
              findings={laneFindings(load.proof.findings, open)}
            />
          )}
          {proofNeverRan(load.proof) ? (
            <ol role="list" className="space-y-4">
              <SetupStep n={1} title="Add the scans to your repo">
                <WorkflowSetup projectId={projectId} canEdit={canEdit} workflowPath={load.proof.workflowPath} />
              </SetupStep>
              <SetupStep n={2} title="Pick the commit this release ships" done={load.proof.state !== 'not_pinned'}>
                {load.proof.state === 'not_pinned' && <PinCommit projectId={projectId} releaseId={releaseId} canEdit={canEdit} deploys={deploys} onPinned={() => void reload()} />}
              </SetupStep>
            </ol>
          ) : load.proof.state === 'not_pinned' ? (
            <div className="space-y-2">
              <h4 className="text-xs font-semibold text-fg-secondary">Pick the commit this release ships</h4>
              <PinCommit projectId={projectId} releaseId={releaseId} canEdit={canEdit} deploys={deploys} onPinned={() => void reload()} />
            </div>
          ) : null}
          {load.proof.commitSha && (
            <Details summary="Run the scans on this commit" className="text-xs">
              <CodeValue value={proveCommand(load.proof.commitSha)} inline />
            </Details>
          )}
        </>
      )}
    </section>
  )
}

const LANE_ICON: Record<SecurityLane, ComponentType<{ size?: number }>> = { dependencies: IconCatalog, secrets: IconKey, ai_review: IconIntelligence, dast: IconGlobe }
const LANE_NAME: Record<SecurityLane, string> = { dependencies: 'Dependencies', secrets: 'Secrets', ai_review: 'AI review', dast: 'Live site' }

function laneStatus(l: LaneProof, neverRan: boolean): RunStatus {
  if (neverRan) return 'idle'
  if (l.tone === 'ok') return 'passed'
  if (l.tone === 'danger') return l.state === 'unknown' ? 'waiting' : 'failed'
  if (l.tone === 'warn') return 'waiting'
  return 'idle'
}

/** The four scans on one rail. A scan with nothing behind it is a picture, not a button that opens nothing. */
function LaneRail({ lanes, neverRan, open, onToggle }: { lanes: LaneProof[]; neverRan: boolean; open: SecurityLane | null; onToggle: (l: SecurityLane) => void }) {
  return (
    <ol role="list" aria-label="Scans" className="grid grid-cols-4">
      {lanes.map((l, i) => {
        const Icon = LANE_ICON[l.lane]
        const status = laneStatus(l, neverRan)
        const next = lanes[i + 1]
        const ran = l.run !== null || l.counts.total > 0
        const isOpen = open === l.lane
        const word = severitySummary(l.counts) || LANE_STATE_LABEL[l.state]
        const face = (
          <>
            <span className="relative inline-flex h-10 w-10 items-center justify-center rounded-full bg-surface-overlay text-fg">
              <Icon size={18} />
              <span className="absolute -right-0.5 -bottom-0.5 rounded-full bg-surface p-px">
                <StatusMark key={status} status={status} size={13} className="ci-pop" />
              </span>
            </span>
            <span className={`text-xs font-medium ${isOpen ? 'text-accent-foreground' : 'text-fg'}`}>{LANE_NAME[l.lane]}</span>
            <span className="text-xs text-fg-secondary">{word}</span>
            {l.run && <span className="text-xs text-fg-muted"><RelativeTime value={l.run.finished_at} /></span>}
          </>
        )
        return (
          <li key={l.lane} className="ci-rise relative flex min-w-0 justify-center" style={{ animationDelay: `${i * 60}ms` }} data-testid={`lane-${l.lane}`}>
            {next && (
              <span aria-hidden className={`ci-grow-x absolute top-5 left-1/2 h-0.5 w-full ${neverRan ? 'bg-edge-subtle' : connectorClass(l.tone, next.tone)}`} />
            )}
            {ran ? (
              <button
                type="button"
                aria-expanded={isOpen}
                aria-controls={`lane-detail-${l.lane}`}
                aria-label={`${LANE_NAME[l.lane]}: ${word}. ${isOpen ? 'Hide details' : 'Details'}`}
                onClick={() => onToggle(l.lane)}
                className="flex min-w-0 flex-col items-center gap-0.5 rounded-sm px-1 text-center hover:underline focus-visible:ring-2 focus-visible:ring-focus focus-visible:outline-none"
              >
                {face}
              </button>
            ) : (
              <span className="flex min-w-0 flex-col items-center gap-0.5 px-1 text-center" title={l.required ? undefined : 'Optional'}>{face}</span>
            )}
          </li>
        )
      })}
    </ol>
  )
}

function SetupStep({ n, title, done = false, children }: { n: number; title: string; done?: boolean; children?: ReactNode }) {
  return (
    <li className="flex gap-3">
      <span aria-hidden className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-surface-overlay text-xs font-semibold text-fg tabular-nums">
        {done ? <StatusMark status="passed" size={12} /> : n}
      </span>
      <div className="min-w-0 flex-1 space-y-2 pt-0.5">
        <h4 className="text-sm font-medium text-fg">{title}{done && <span className="sr-only"> (done)</span>}</h4>
        {children}
      </div>
    </li>
  )
}

function LaneDetail({ lane, findings }: { lane: LaneProof | null; findings: ReturnType<typeof laneFindings> }) {
  if (!lane) return null
  return (
    <div id={`lane-detail-${lane.lane}`} className="space-y-2 border-t border-rule-subtle pt-3" data-testid="lane-detail">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span className="font-semibold text-fg">{lane.label}</span>
        <span className="text-fg-secondary">{LANE_TOOL[lane.lane]}</span>
        {lane.run?.run_url && (
          <a href={lane.run.run_url} target="_blank" rel="noreferrer" className={`text-xs ${LINK_ACCENT}`}>
            Open the CI run
          </a>
        )}
      </div>
      <p className="text-xs text-fg-muted">{lane.detail}</p>
      {lane.run?.target_url && <p className="text-xs text-fg-muted">Scanned {lane.run.target_url}</p>}
      {findings.length === 0 ? (
        <p className="text-xs text-fg-secondary">No findings stored for this lane.</p>
      ) : (
        <ul role="list" className="flex flex-col divide-y divide-edge-subtle">
          {findings.map((f) => {
            const where = locationText(f.location)
            const why = dedupeText(f.deduped_by)
            return (
              <li key={f.id} className="flex flex-col gap-0.5 py-1.5">
                <div className="flex flex-wrap items-center gap-1.5">
                  <Badge tone={scanSeverityTone(String(f.severity))}>{String(f.severity)}</Badge>
                  <span className="min-w-0 text-xs text-fg">{f.title}</span>
                </div>
                <div className="flex flex-wrap items-center gap-2 text-xs text-fg-secondary">
                  <code>{f.rule_id}</code>
                  {where && <code>{where}</code>}
                  {why && <span>{why}</span>}
                  {f.report_id && (
                    <Link to={`/reports/${f.report_id}`} className={LINK_ACCENT}>
                      Open report
                    </Link>
                  )}
                </div>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}

/** Recent deploys offered before the field for any other commit. */
const PIN_CHOICES = 3

function PinCommit({ projectId, releaseId, canEdit, deploys = [], onPinned }: { projectId: string; releaseId: string; canEdit: boolean; deploys?: readonly DeployRow[]; onPinned: () => void }) {
  const [sha, setSha] = useState('')
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const choices = deploys.filter((d) => d.ok && SHA_RE.test(d.commit)).slice(0, PIN_CHOICES)
  const pin = async (commit: string) => {
    if (!SHA_RE.test(commit.trim())) {
      setProblem('A commit is 7 to 40 hex characters, like 4d193533.')
      return
    }
    setBusy(true)
    setProblem(null)
    try {
      const res = await apiFetchMutate(`/v1/admin/projects/${projectId}/releases/${releaseId}/commit`, { method: 'PUT', body: JSON.stringify({ commit_sha: commit.trim().toLowerCase() }) })
      if (res.ok) onPinned()
      else setProblem(actionErrorText(res.error, 'The commit could not be saved.'))
    } finally {
      setBusy(false)
    }
  }
  const field = (
    <form
      className="flex flex-wrap items-end gap-2"
      onSubmit={(e) => {
        e.preventDefault()
        void pin(sha)
      }}
    >
      <div className="min-w-48 flex-1">
        <Input label="Release commit" value={sha} onChange={(e) => setSha(e.target.value)} placeholder="4d193533" spellCheck={false} autoComplete="off" error={problem ?? undefined} disabled={!canEdit} />
      </div>
      <Btn kind="save" type="submit" size="sm" loading={busy} disabled={!canEdit || busy} title={canEdit ? 'Pin this release to the commit it ships' : 'Viewers cannot change releases.'}>
        Pin commit
      </Btn>
    </form>
  )
  if (choices.length === 0) return field
  return (
    <div className="space-y-2">
      <ul role="list" aria-label="Recent deploys" className="divide-y divide-rule-subtle border-y border-rule-subtle" data-testid="pin-choices">
        {choices.map((d, i) => (
          <li key={d.commit} className="flex min-w-0 items-center gap-2 py-1.5 text-xs">
            <StatusMark status="passed" label="Deployed" />
            <code className="font-mono text-fg">{d.commit.slice(0, 7)}</code>
            <span className="min-w-0 flex-1 text-fg-secondary">
              {d.version ? `v${d.version.replace(/^v/i, '')} · ` : ''}<RelativeTime value={d.at} />
            </span>
            <Btn kind="save" size="sm" variant="ghost" disabled={!canEdit || busy} aria-label={`Pin commit ${d.commit.slice(0, 7)}`} title={canEdit ? undefined : 'Viewers cannot change releases.'} onClick={() => void pin(d.commit)}>
              {i === 0 ? 'Use the latest' : 'Use'}
            </Btn>
          </li>
        ))}
      </ul>
      {problem && <p role="alert" className="text-xs text-danger-foreground">{problem}</p>}
      <Details summary="Another commit" className="text-xs">{field}</Details>
    </div>
  )
}

function WorkflowSetup({ projectId, canEdit, workflowPath }: { projectId: string; canEdit: boolean; workflowPath: string }) {
  const [yaml, setYaml] = useState<string | null>(null)
  const [busy, setBusy] = useState<'copy' | 'pr' | null>(null)
  const [notice, setNotice] = useState<{ tone: 'ok' | 'danger'; text: string; href?: string; code?: string } | null>(null)

  const showWorkflow = async () => {
    setBusy('copy')
    setNotice(null)
    try {
      const res = await apiFetch<{ path: string; yaml: string }>(`/v1/admin/projects/${projectId}/security-workflow`, { cache: 'no-store' })
      if (res.ok && res.data) setYaml(res.data.yaml)
      else setNotice({ tone: 'danger', text: actionErrorText(res.error, 'The workflow could not be read.') })
    } finally {
      setBusy(null)
    }
  }
  const openPr = async () => {
    setBusy('pr')
    setNotice(null)
    try {
      const res = await apiFetchMutate<{ prUrl: string }>(`/v1/admin/projects/${projectId}/security-workflow/pr`, { method: 'POST', body: '{}' })
      if (res.ok && res.data) setNotice({ tone: 'ok', text: 'Pull request opened. Merge it, add the MUSHI_API_KEY secret, and the next PR is scanned.', href: res.data.prUrl })
      else setNotice({ tone: 'danger', text: actionErrorText(res.error, 'GitHub did not open the pull request.'), code: res.error?.code })
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="space-y-2" data-testid="security-setup">
      <div className="flex flex-wrap items-center gap-2" data-testid="security-setup-step">
        <Btn kind="send" size="sm" loading={busy === 'pr'} disabled={!canEdit || busy !== null} title={canEdit ? `Mushi Mushi opens a PR that adds ${workflowPath}` : 'Viewers cannot open pull requests.'} onClick={() => void openPr()}>Open a pull request</Btn>
        <Btn kind="open" size="sm" variant="ghost" loading={busy === 'copy'} disabled={busy !== null} onClick={() => void showWorkflow()}>Show the file</Btn>
        <HelpNote>
          It adds <code className="font-mono">{workflowPath}</code>. The scanners run in your own CI, on your runner and with your keys: OSV-Scanner and Gitleaks on every PR, an AI review on your own PRs if you opt in, and a weekly passive scan of your staging site. Mushi Mushi only reads their results.
        </HelpNote>
      </div>
      {notice && (
        <Callout tone={notice.tone}>
          <span role="status">
            {notice.text}
            <ConnectGithubAgain code={notice.code} projectId={projectId} />{' '}
            {notice.href && (
              <a href={notice.href} target="_blank" rel="noreferrer" className={LINK_ACCENT}>Open the PR</a>
            )}
          </span>
        </Callout>
      )}
      {yaml && (
        <div className="space-y-1">
          <div className="flex items-center gap-1 text-xs text-fg-muted">
            <span>{workflowPath}</span>
            <CopyButton value={yaml} label="Copy the workflow" />
          </div>
          <LogBlock value={yaml} maxHeightClass="max-h-56" copyable={false} />
        </div>
      )}
    </div>
  )
}
