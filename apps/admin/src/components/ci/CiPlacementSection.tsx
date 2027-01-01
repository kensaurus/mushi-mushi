/**
 * FILE: apps/admin/src/components/ci/CiPlacementSection.tsx
 * PURPOSE: /ci "Where CI runs" (Plan 022 Phase 7b, ADR 0037). Per repo: the
 *          runner variable its workflows read and where those jobs run now,
 *          a choice of GitHub-hosted or one of your runner labels (greyed out
 *          with the reason when your CI agreement forbids it), a dry-run
 *          preview, and a request. Owners and admins approve exactly the
 *          payload they read and run it within the hour; every change is
 *          watched over the next jobs and can be reverted the same way.
 *
 *          A repo an external controller manages (another tool's dispatcher)
 *          is shown read-only. Mushi never changes runner labels or
 *          registrations: only LINUX_RUNNER / RUNNER_<WORKFLOW>, and
 *          CI_PROFILE where a workflow reads it ("Checks on fix pull
 *          requests": economy, the cheaper default, or thorough).
 *
 *          A move to GitHub-hosted runners switches back on its own after
 *          the chosen time (4 hours by default; ADR 0037 amendment), so a
 *          one-off fast run does not stay billed.
 *
 *          A team owner or admin gets "Apply now" after the preview: one
 *          click files, approves and runs that exact change in their console
 *          session (lib/ciPlacementApply.ts). Others ask, and an owner or
 *          admin decides below.
 *
 *          Data: GET /v1/admin/ci/placement?project_id=; POST …/preview,
 *          …/requests, …/requests/:id/{approve,reject,execute,revert}.
 */

import { useId, useState } from 'react'
import { Link } from 'react-router-dom'
import type { CiPlacement, PlacementPreview, PlacementRepo, PlacementRequestRow } from '../../lib/ciPlacementTypes'
import {
  currentPlacement,
  hostedDisabledReason,
  labelChoices,
  minutesLeft,
  profileNow,
  REQUEST_STATUS,
  requestSummary,
  REVERT_AFTER_CHOICES,
  targetLabel,
  WATCH_STATUS,
} from '../../lib/ciPlacementView'
import { formatDelta } from '../../lib/ciCompareView'
import { formatSeconds, type CiRunsOn } from '../../lib/ciView'
import { apiFetch } from '../../lib/supabase'
import { applyPlacementNow, GITHUB_INSTALLATIONS_URL, type ApplyResult } from '../../lib/ciPlacementApply'
import { usePageData } from '../../lib/usePageData'
import { useNow } from '../../lib/useNow'
import { Badge, Btn, Callout, ErrorAlert, Input, Loading, RelativeTime, ResultChip, SelectField } from '../ui'
import { IconAlertTriangle, IconLock, IconShield } from '../icons'
import { RepoVisibilityBadge } from './RepoVisibilityBadge'
import { machinePresenceWord, machinesWithLabel, type MachineNow } from '../../lib/ciStatus'
import { HelpNote } from '../ui/HelpNote'
import { ConnectGithubAgain } from '../ConnectGithubAgain'

/**
 * Who serves a runner label, from the one machine status every CI tab uses (the machines' own
 * heartbeats). GitHub's count said "kensaurus-local (0 of 7 online)" while overseas-ci ran three
 * jobs on it: its one-job runners are deregistered between jobs (2026-11-18). GitHub's count is
 * the fallback when no reporting machine carries the label.
 *
 * @internal Exported for tests.
 */
export function labelServedBy(label: string, online: number, runners: number, machines: readonly MachineNow[]): { text: string; ok: boolean } {
  const ms = machinesWithLabel(machines, label)
  if (ms.length > 0) {
    const up = ms.filter((m) => !m.stale)
    return { text: ms.map((m) => `${m.name} ${machinePresenceWord(m)}`).join(', '), ok: up.length > 0 }
  }
  // No machine that reports in carries the label: GitHub's count is all there is, said as GitHub's.
  return online > 0
    ? { text: `GitHub lists ${online} of ${runners} online`, ok: true }
    : { text: `no machine with this label reports in; GitHub lists none of ${runners} online`, ok: false }
}

const CI_POLICY_SETTINGS_HREF = '/settings?tab=ci-policy'

type Choice = { kind: 'hosted' } | { kind: 'label'; label: string }

function PreviewPanel({ preview }: { preview: PlacementPreview }) {
  return (
    <div className="flex flex-col gap-1.5 border-l-2 border-rule-subtle py-1 pl-2.5 text-xs" data-testid="ci-placement-preview">
      <p className="font-medium text-fg">
        {targetLabel(preview.now.target)} → {targetLabel(preview.next.target)}
      </p>
      {preview.blocked && (
        <p className="flex items-start gap-1 text-danger" role="alert">
          <IconAlertTriangle size={12} className="mt-px shrink-0" />
          {preview.blocked.message}
        </p>
      )}
      <div>
        <p className="font-medium text-fg-secondary">Moves ({preview.jobs.moves.length})</p>
        {preview.jobs.moves.length === 0 ? (
          <p className="text-fg-muted">Nothing.</p>
        ) : (
          <ul className="flex list-disc flex-col pl-5 text-fg-secondary">
            {preview.jobs.moves.map((m) => (
              <li key={`${m.workflowPath}|${m.job}`}>
                {m.workflow} · {m.job}
                {(m.mainStays || m.dependabotStays) && <span className="text-fg-muted"> (main branch{m.dependabotStays ? ' and Dependabot' : ''} runs stay on GitHub)</span>}
              </li>
            ))}
          </ul>
        )}
      </div>
      {preview.jobs.stays.length > 0 && (
        <div>
          <p className="font-medium text-fg-secondary">Stays ({preview.jobs.stays.length})</p>
          <ul className="flex list-disc flex-col pl-5 text-fg-muted">
            {preview.jobs.stays.map((s) => (
              <li key={`${s.workflowPath}|${s.job}`}>
                {s.workflow} · {s.job} — {s.detail}
              </li>
            ))}
          </ul>
        </div>
      )}
      {preview.target && preview.next.target.kind === 'self_hosted' && (
        <p className="text-fg-secondary">
          {preview.target.online} of {preview.target.runners} runner{preview.target.runners === 1 ? '' : 's'} with “{preview.target.label}” online
          {preview.target.waitP95s != null ? ` · wait p95 ${formatSeconds(preview.target.waitP95s)} (measured)` : ''}
        </p>
      )}
      {preview.cost && (
        <p className="text-fg-secondary">
          Cost: <span className="font-semibold tabular-nums">{formatDelta(preview.cost.monthCostDelta, preview.cost.currency)}</span> a month{' '}
          <span className="text-warn-foreground">(estimated)</span>. <span className="text-fg-muted">{preview.cost.note}</span>
        </p>
      )}
      {preview.warnings.length > 0 && (
        <ul className="flex flex-col gap-0.5">
          {preview.warnings.map((w) => (
            <li key={w} className="flex items-start gap-1 text-warn-foreground">
              <IconAlertTriangle size={12} className="mt-px shrink-0" />
              {w}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function RepoCard({ projectId, repo, data, onChanged, machines = [] }: { projectId: string; repo: PlacementRepo; data: CiPlacement; onChanged: () => void; machines?: readonly MachineNow[] }) {
  const allowed = repo.variables.filter((v) => v.allowed)
  const [variable, setVariable] = useState(allowed[0]?.name ?? '')
  const v = allowed.find((x) => x.name === variable) ?? allowed[0]
  const hostedReason = hostedDisabledReason(data.policy, repo)
  const choices = labelChoices(data.policy, repo)
  const [choice, setChoice] = useState<Choice | null>(null)
  const [other, setOther] = useState('')
  const [revertAfter, setRevertAfter] = useState<number>(4)
  const [preview, setPreview] = useState<PlacementPreview | null>(null)
  const [busy, setBusy] = useState<'preview' | 'request' | 'apply' | null>(null)
  const [error, setError] = useState<{ message: string; code: string | null } | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const groupId = useId()

  const value = choice?.kind === 'hosted' ? null : choice?.kind === 'label' ? (choice.label === '__other__' ? other.trim() : choice.label) : undefined
  const body = () => ({
    projectId,
    repo: repo.repo,
    variable: v?.name ?? '',
    value: value ?? null,
    ...(choice?.kind === 'hosted' && revertAfter > 0 ? { revertAfterHours: revertAfter } : {}),
  })

  async function runPreview() {
    if (value === undefined || (value !== null && !value)) return
    setBusy('preview')
    setError(null)
    setNotice(null)
    const res = await apiFetch<PlacementPreview>('/v1/admin/ci/placement/preview', { method: 'POST', body: JSON.stringify(body()) })
    setBusy(null)
    if (!res.ok || !res.data) {
      setPreview(null)
      setError({ message: res.error?.message ?? 'Mushi Mushi could not build the preview.', code: res.error?.code ?? null })
      return
    }
    setPreview(res.data)
  }

  async function applyNow() {
    setBusy('apply')
    setError(null)
    const r = await applyPlacementNow(body())
    setBusy(null)
    if (!r.ok) {
      setError(applyFailure(r))
      onChanged()
      return
    }
    setPreview(null)
    setChoice(null)
    setNotice(`${r.detail} Mushi Mushi watches the next jobs.`)
    onChanged()
  }

  async function request() {
    setBusy('request')
    setError(null)
    const res = await apiFetch<{ id: string }>('/v1/admin/ci/placement/requests', { method: 'POST', body: JSON.stringify(body()) })
    setBusy(null)
    if (!res.ok) {
      setError({ message: res.error?.message ?? 'Mushi Mushi could not save the request.', code: res.error?.code ?? null })
      return
    }
    setPreview(null)
    setChoice(null)
    setNotice(data.canDecide ? 'Requested. Approve it below, then run it.' : 'Requested. A team owner or admin approves and runs it.')
    onChanged()
  }

  return (
    <li className="flex flex-col gap-2 border-t border-rule-subtle pt-3" data-testid={`ci-placement-repo-${repo.repo}`}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs font-semibold text-fg">{repo.repo}</span>
        <RepoVisibilityBadge visibility={repo.visibility} />
      </div>
      {repo.controller ? (
        <Callout tone="neutral" label="Read-only" icon={<IconLock size={14} />}>
          Managed by {repo.controller.name}
          {repo.controller.owner ? ` (${repo.controller.owner})` : ''}. Mushi Mushi shows where its CI runs and does not change it.
        </Callout>
      ) : !repo.workflowsRead ? (
        <p className="text-xs text-fg-muted">Mushi Mushi has not read this repo’s workflow files yet (they come with the daily GitHub snapshot).</p>
      ) : allowed.length === 0 && repo.profile ? (
        <ProfileControl projectId={projectId} repo={repo} data={data} onChanged={onChanged} />
      ) : allowed.length === 0 ? (
        <p className="text-xs text-fg-muted">No job reads LINUX_RUNNER or a RUNNER_&lt;WORKFLOW&gt; variable: every job names its runner in the workflow. Moving them is a workflow change.</p>
      ) : (
        <>
          {allowed.length > 1 && (
            <div className="max-w-xs">
              <SelectField
                label="Variable"
                value={v?.name}
                onChange={(e) => {
                  setVariable(e.target.value)
                  setPreview(null)
                }}
              >
                {allowed.map((x) => (
                  <option key={x.name} value={x.name}>
                    {x.name}
                  </option>
                ))}
              </SelectField>
            </div>
          )}
          {v && (
            <p className="text-xs text-fg-secondary">
              <code>vars.{v.name}</code> picks the runner for {v.jobs} job{v.jobs === 1 ? '' : 's'}. Now: <span className="font-medium text-fg">{currentPlacement(v).text}</span>
            </p>
          )}
          {data.canRequest && v && (
            <fieldset className="flex flex-col gap-1.5" aria-describedby={`${groupId}-hint`}>
              <legend className="text-xs font-medium text-fg">Run these jobs on</legend>
              <label className={`flex items-start gap-2 text-xs ${hostedReason ? 'text-fg-faint' : 'text-fg-secondary'}`}>
                <input
                  type="radio"
                  name={`${groupId}-choice`}
                  className="mt-0.5"
                  disabled={!!hostedReason}
                  checked={choice?.kind === 'hosted'}
                  onChange={() => {
                    setChoice({ kind: 'hosted' })
                    setPreview(null)
                  }}
                />
                <span>
                  GitHub-hosted (remove the variable{v.fallbacks[0] ? `; jobs use ${v.fallbacks[0]}` : ''})
                  {hostedReason && <span className="block text-xs">{hostedReason}</span>}
                </span>
              </label>
              {choices.map((l) => (
                <label key={l.label} className="flex items-center gap-2 text-xs text-fg-secondary">
                  <input
                    type="radio"
                    name={`${groupId}-choice`}
                    checked={choice?.kind === 'label' && choice.label === l.label}
                    onChange={() => {
                      setChoice({ kind: 'label', label: l.label })
                      setPreview(null)
                    }}
                  />
                  <span>
                    Self-hosted: <span>{l.label}</span>{' '}
                    {(() => {
                      const served = labelServedBy(l.label, l.online, l.runners, machines)
                      return (
                        <span className={served.ok ? 'text-fg-secondary' : 'text-warn-foreground'} data-testid="ci-placement-label-served">
                          ({served.text})
                        </span>
                      )
                    })()}
                  </span>
                </label>
              ))}
              <label className="flex items-center gap-2 text-xs text-fg-secondary">
                <input
                  type="radio"
                  name={`${groupId}-choice`}
                  checked={choice?.kind === 'label' && choice.label === '__other__'}
                  onChange={() => {
                    setChoice({ kind: 'label', label: '__other__' })
                    setPreview(null)
                  }}
                />
                <span>Another label</span>
              </label>
              {choice?.kind === 'label' && choice.label === '__other__' && (
                <div className="max-w-xs pl-5">
                  <Input label="Runner label" value={other} onChange={(e) => setOther(e.target.value)} placeholder="my-runner" />
                </div>
              )}
              {choice?.kind === 'hosted' && (
                <div className="max-w-xs pl-5">
                  <SelectField
                    label="Switch back after"
                    value={String(revertAfter)}
                    onChange={(e) => {
                      setRevertAfter(Number(e.target.value))
                      setPreview(null)
                    }}
                  >
                    {REVERT_AFTER_CHOICES.map((c) => (
                      <option key={c.hours} value={c.hours}>
                        {c.label}
                      </option>
                    ))}
                  </SelectField>
                  {/* text walls round 3: money copy never hides; the rest stays in the (i). */}
                  <div className="mt-1 flex items-start gap-1 text-xs text-fg-secondary" data-testid="ci-placement-billed">
                    <span>GitHub-hosted minutes are billed on private repos.</span>
                    <HelpNote>Mushi Mushi puts the current runner back when the time is up.</HelpNote>
                  </div>
                </div>
              )}
              <p id={`${groupId}-hint`} className="text-xs text-fg-muted">
                {data.canDecide
                  ? 'Preview changes nothing. Apply now makes exactly the change you previewed, and it can be reverted below.'
                  : 'Preview changes nothing. A request changes nothing until an owner or admin approves it and runs it within the hour.'}
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <Btn kind="run" size="sm" variant="ghost" onClick={() => void runPreview()} disabled={busy !== null || value === undefined || (value !== null && !value)}>
                  {busy === 'preview' ? 'Previewing…' : 'Preview'}
                </Btn>
                {value === undefined && <span className="text-xs text-fg-secondary">Pick a runner first</span>}
                {preview && !preview.blocked && preview.payload && data.canDecide && (
                  <Btn kind="send" size="sm" onClick={() => void applyNow()} disabled={busy !== null} data-testid="ci-placement-apply">
                    {busy === 'apply' ? 'Applying…' : 'Apply now'}
                  </Btn>
                )}
                {preview && !preview.blocked && preview.payload && !data.canDecide && (
                  <Btn kind="send" size="sm" onClick={() => void request()} disabled={busy !== null}>
                    {busy === 'request' ? 'Asking…' : 'Ask for this change'}
                  </Btn>
                )}
              </div>
            </fieldset>
          )}
          {preview && <PreviewPanel preview={preview} />}
          {repo.profile && <ProfileControl projectId={projectId} repo={repo} data={data} onChanged={onChanged} />}
        </>
      )}
      {error && <ChangeError error={error} projectId={projectId} />}
      {notice && <ResultChip tone="success">{notice}</ResultChip>}
    </li>
  )
}

/** A failed change; GitHub's missing permission gets the page that fixes it. */
function ChangeError({ error, projectId }: { error: { message: string; code: string | null }; projectId: string }) {
  return (
    <div className="flex flex-col gap-1">
      <ErrorAlert title="Not done" message={error.message} />
      <ConnectGithubAgain code={error.code} projectId={projectId} />
      {error.code === 'GITHUB_VARIABLES_PERMISSION' && (
        <a className="text-xs underline underline-offset-2" href={GITHUB_INSTALLATIONS_URL} target="_blank" rel="noreferrer">
          Open GitHub → Applications → Mushi Mushi App → Review request
        </a>
      )}
    </div>
  )
}

function applyFailure(r: Extract<ApplyResult, { ok: false }>): { message: string; code: string | null } {
  const where = r.step === 'request' ? '' : r.step === 'approve' ? ' It is saved as a request below; approve it there.' : ' It is approved below; run it there once fixed.'
  return { message: `${r.message}${where}`, code: r.code }
}

const PROFILE_CHOICES = [
  { value: 'economy', label: 'Economy (recommended, default)', note: 'Mushi Mushi fix pull requests skip the checks their workflows mark as skippable; those still run on the release train and on the main branch before a deploy.' },
  { value: 'thorough', label: 'Thorough (more expensive)', note: 'Every check on every pull request, fix pull requests included: more billed GitHub-hosted minutes on a private repo.' },
] as const

/** "Checks on fix pull requests": CI_PROFILE, offered where a workflow reads it. */
function ProfileControl({ projectId, repo, data, onChanged }: { projectId: string; repo: PlacementRepo; data: CiPlacement; onChanged: () => void }) {
  const now = profileNow(repo.profile?.current)
  const [pick, setPick] = useState<'economy' | 'thorough' | null>(null)
  const [preview, setPreview] = useState<PlacementPreview | null>(null)
  const [busy, setBusy] = useState<'preview' | 'request' | 'apply' | null>(null)
  const [error, setError] = useState<{ message: string; code: string | null } | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const groupId = useId()
  // Economy is the default: going back to it removes the variable.
  const body = () => ({ projectId, repo: repo.repo, variable: 'CI_PROFILE', value: pick === 'thorough' ? 'thorough' : repo.profile?.current?.exists ? null : 'economy' })

  async function run(kind: 'preview' | 'request') {
    setBusy(kind)
    setError(null)
    setNotice(null)
    const path = kind === 'preview' ? '/v1/admin/ci/placement/preview' : '/v1/admin/ci/placement/requests'
    const res = await apiFetch<PlacementPreview & { id?: string }>(path, { method: 'POST', body: JSON.stringify(body()) })
    setBusy(null)
    if (!res.ok || !res.data) {
      setError({ message: res.error?.message ?? (kind === 'preview' ? 'Mushi Mushi could not build the preview.' : 'Mushi Mushi could not save the request.'), code: res.error?.code ?? null })
      return
    }
    if (kind === 'preview') {
      setPreview(res.data)
      return
    }
    setPreview(null)
    setPick(null)
    setNotice('Requested. A team owner or admin approves and runs it.')
    onChanged()
  }

  async function applyNow() {
    setBusy('apply')
    setError(null)
    setNotice(null)
    const r = await applyPlacementNow(body())
    setBusy(null)
    if (!r.ok) {
      setError(applyFailure(r))
      onChanged()
      return
    }
    setPreview(null)
    setPick(null)
    setNotice(r.detail)
    onChanged()
  }

  return (
    <fieldset className="flex flex-col gap-1.5 border-t border-edge-subtle pt-2" data-testid={`ci-profile-${repo.repo}`}>
      <legend className="text-xs font-medium text-fg">Checks on fix pull requests</legend>
      <p className="text-xs text-fg-secondary">
        Now: <span className="font-medium text-fg">{now === 'unknown' ? 'not readable' : now === 'thorough' ? 'Thorough' : 'Economy'}</span>
        <span className="text-fg-muted"> (vars.CI_PROFILE)</span>
      </p>
      {data.canRequest &&
        PROFILE_CHOICES.map((c) => (
          <label key={c.value} className="flex items-start gap-2 text-xs text-fg-secondary">
            <input
              type="radio"
              name={`${groupId}-profile`}
              className="mt-0.5"
              checked={pick === c.value}
              disabled={now === c.value}
              onChange={() => {
                setPick(c.value)
                setPreview(null)
              }}
            />
            <span>
              {c.label}
              {now === c.value && <span className="text-fg-muted"> · current</span>}
              <span className="block text-2xs text-fg-muted">{c.note}</span>
            </span>
          </label>
        ))}
      {data.canRequest && (
        <div className="flex flex-wrap gap-2">
          <Btn kind="run" size="sm" variant="ghost" onClick={() => void run('preview')} disabled={busy !== null || pick === null}>
            {busy === 'preview' ? 'Previewing…' : 'Preview'}
          </Btn>
          {preview && !preview.blocked && preview.payload && data.canDecide && (
            <Btn kind="send" size="sm" onClick={() => void applyNow()} disabled={busy !== null} data-testid="ci-profile-apply">
              {busy === 'apply' ? 'Applying…' : 'Apply now'}
            </Btn>
          )}
          {preview && !preview.blocked && preview.payload && !data.canDecide && (
            <Btn kind="send" size="sm" onClick={() => void run('request')} disabled={busy !== null}>
              {busy === 'request' ? 'Asking…' : 'Ask for this change'}
            </Btn>
          )}
        </div>
      )}
      {preview && (
        <div className="flex flex-col gap-1 border-l-2 border-rule-subtle py-1 pl-2.5 text-xs" data-testid="ci-profile-preview">
          {preview.blocked && (
            <p className="flex items-start gap-1 text-danger" role="alert">
              <IconAlertTriangle size={12} className="mt-px shrink-0" />
              {preview.blocked.message}
            </p>
          )}
          {preview.warnings.map((w) => (
            <p key={w} className="flex items-start gap-1 text-warn-foreground">
              <IconAlertTriangle size={12} className="mt-px shrink-0" />
              {w}
            </p>
          ))}
        </div>
      )}
      {error && <ChangeError error={error} projectId={projectId} />}
      {notice && <ResultChip tone="success">{notice}</ResultChip>}
    </fieldset>
  )
}

function RequestRow({ r, data, onChanged }: { r: PlacementRequestRow; data: CiPlacement; onChanged: () => void }) {
  const now = useNow(30_000)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const status = REQUEST_STATUS[r.status]
  const left = minutesLeft(r, now)

  async function act(verb: 'approve' | 'reject' | 'execute' | 'revert') {
    setBusy(true)
    setError(null)
    const id = encodeURIComponent(r.id)
    const path =
      verb === 'approve'
        ? `/v1/admin/ci/placement/requests/${id}/approve`
        : verb === 'reject'
          ? `/v1/admin/ci/placement/requests/${id}/reject`
          : verb === 'execute'
            ? `/v1/admin/ci/placement/requests/${id}/execute`
            : `/v1/admin/ci/placement/requests/${id}/revert`
    const res = await apiFetch<unknown>(path, {
      method: 'POST',
      body: verb === 'approve' ? JSON.stringify({ payloadSha256: r.payload_sha256 }) : undefined,
    })
    setBusy(false)
    if (!res.ok) {
      setError(res.error?.message ?? 'Mushi Mushi could not do that.')
      return
    }
    onChanged()
  }

  return (
    <li className="flex flex-col gap-1 py-2 text-xs" data-testid={`ci-placement-request-${r.id}`}>
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone={status.tone === 'ok' ? 'ok' : status.tone === 'danger' ? 'danger' : status.tone === 'warn' ? 'warn' : status.tone === 'info' ? 'info' : 'neutral'}>{status.label}</Badge>
        <span className="text-fg">{r.payload.repo}</span>
        <span className="text-fg-secondary">{requestSummary(r)}</span>
        <span className="text-2xs text-fg-muted">
          <RelativeTime value={r.requested_at} />
        </span>
      </div>
      {r.reason && <p className="text-xs text-fg-muted">“{r.reason}”</p>}
      {r.error && <p className="text-xs text-danger">{r.error}</p>}
      {r.status === 'pending_approval' && data.canDecide && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs text-fg-muted">
            You approve exactly this payload (hash <code>{r.payload_sha256.slice(0, 12)}</code>): expected now{' '}
            {r.payload.expected.exists ? `“${r.payload.expected.value}”` : 'not set'}.
          </span>
          <Btn kind="save" variant="ghost" size="sm" onClick={() => void act('approve')} disabled={busy}>
            Approve
          </Btn>
          <Btn kind="destructive" glyph="stop" size="sm" variant="ghost" onClick={() => void act('reject')} disabled={busy}>
            Reject
          </Btn>
        </div>
      )}
      {r.status === 'approved' && data.canDecide && (
        <div className="flex flex-wrap items-center gap-2">
          <Btn kind="send" variant="ghost" size="sm" onClick={() => void act('execute')} disabled={busy}>
            Run it now
          </Btn>
          {left != null && <span className="text-xs text-warn-foreground">The approval expires in {left} min.</span>}
        </div>
      )}
      {r.status === 'executed' && data.canRequest && !r.payload.revertOf && (
        <div>
          <Btn kind="send" size="sm" variant="ghost" onClick={() => void act('revert')} disabled={busy}>
            Ask to revert
          </Btn>
        </div>
      )}
      {error && (
        <p className="text-xs text-danger" role="alert">
          {error}
        </p>
      )}
    </li>
  )
}

/** Where an app's jobs ran this window: filled = your machines, hollow = GitHub-hosted. */
const RUNS_ON: Record<Exclude<CiRunsOn, null>, { marks: string; words: string }> = {
  own: { marks: '●', words: 'Runs on your machines' },
  github: { marks: '○', words: 'Runs on GitHub-hosted runners' },
  both: { marks: '●○', words: 'Runs on your machines and GitHub-hosted runners' },
}

export function CiPlacementSection({
  projectId,
  scope,
  apps = [],
  onPickApp,
  machines = [],
}: {
  projectId: string | null
  scope: 'project' | 'all'
  /** Apps to choose from when the page shows all apps (placement is per app). */
  apps?: Array<{ id: string; name: string; runsOn?: CiRunsOn }>
  onPickApp?: (projectId: string) => void
  /** The machines that report in (the Now board's), so a label's status matches every other tab. */
  machines?: readonly MachineNow[]
}) {
  const path = scope === 'project' && projectId ? `/v1/admin/ci/placement?project_id=${encodeURIComponent(projectId)}` : null
  const page = usePageData<CiPlacement>(path)
  if (!path || !projectId) {
    // "Pick one app" with nothing to pick was a dead end on All apps (2026-11-07).
    return (
      <div className="flex flex-col gap-2">
        <p className="text-xs text-fg-muted">Where CI runs is set per app. Pick one:</p>
        {apps.length > 0 && onPickApp ? (
          <>
            <div className="flex flex-wrap gap-1.5" data-testid="ci-placement-app-picker">
              {apps.map((a) => {
                const on = a.runsOn ? RUNS_ON[a.runsOn] : null
                return (
                  <Btn
                    key={a.id}
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="whitespace-nowrap"
                    onClick={() => onPickApp(a.id)}
                    title={on ? on.words : 'No job seen this week'}
                    data-runs-on={a.runsOn ?? 'none'}
                  >
                    <span className="text-fg-secondary" aria-hidden="true">
                      {on ? on.marks : '–'}
                    </span>
                    <span data-app-name>{a.name}</span>
                    {on && <span className="sr-only">: {on.words.toLowerCase()}</span>}
                  </Btn>
                )
              })}
            </div>
            <p className="text-xs text-fg-muted" aria-hidden="true">
              ● your machines · ○ GitHub-hosted · – no job seen this week
            </p>
          </>
        ) : (
          <p className="text-xs text-fg-muted">Choose an app in the app switcher at the top, then switch to This app.</p>
        )}
      </div>
    )
  }
  const data = page.data
  if (!data) {
    if (page.error) return <ErrorAlert title="Where CI runs" message={page.error} onRetry={page.reload} />
    return page.loading ? <Loading text="Reading where your CI runs…" /> : null
  }
  const open = data.requests.filter((r) => r.status === 'pending_approval' || r.status === 'approved')
  const recent = data.requests.filter((r) => r.status !== 'pending_approval' && r.status !== 'approved').slice(0, 5)
  const watches = data.watches.filter((w) => w.status === 'watching' || w.status === 'alert')
  return (
    <div className="flex flex-col gap-3" data-testid="ci-placement-section">
      {data.policy ? (
        <Callout tone="info" label="Your CI agreement" icon={<IconShield size={14} />}>
          <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span>
              {data.policy.noPaidHostedOnPrivate ? 'No paid GitHub-hosted minutes on private repos' : 'GitHub-hosted runners allowed'}
              {data.policy.hostedAllowedRepos.length > 0 ? ` (except ${data.policy.hostedAllowedRepos.join(', ')})` : ''}
              {data.policy.standbyRunners.length > 0 ? `; standby runners are never a target (${data.policy.standbyRunners.join(', ')})` : ''}.
              {data.policy.sourceNote ? ` Source: ${data.policy.sourceNote}.` : ''}
            </span>
            <Link to={CI_POLICY_SETTINGS_HREF} className="font-medium text-accent-foreground hover:text-accent underline underline-offset-2">
              Edit
            </Link>
          </span>
        </Callout>
      ) : (
        <Callout tone="neutral" label="No CI agreement recorded" icon={<IconShield size={14} />}>
          <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span>Mushi Mushi checks changes against your rules once you record them: paid minutes, other tools that manage some repos, standby runners.</span>
            <Link to={CI_POLICY_SETTINGS_HREF} className="font-medium text-accent-foreground hover:text-accent underline underline-offset-2">
              Import from your CI agreement
            </Link>
          </span>
        </Callout>
      )}
      {!data.tokenStored && (
        <Callout tone="warn" label="GitHub access">
          Mushi Mushi has no GitHub access for this app’s repositories, so it cannot read or change runner variables. Connect them with the Mushi Mushi GitHub App (Connect → GitHub), or store a fine-grained token with “Variables: Read and write”.
        </Callout>
      )}
      <ul className="grid gap-3 xl:grid-cols-2">
        {data.repos.map((r) => (
          <RepoCard key={r.repo} projectId={projectId} repo={r} data={data} onChanged={page.reload} machines={machines} />
        ))}
      </ul>
      {data.repos.length === 0 && <p className="text-xs text-fg-muted">No repository is connected to this app.</p>}
      {open.length > 0 && (
        <div>
          <h3 className="text-xs font-semibold text-fg">Waiting for a decision</h3>
          <ul className="flex flex-col divide-y divide-edge-subtle" data-testid="ci-placement-open">
            {open.map((r) => (
              <RequestRow key={r.id} r={r} data={data} onChanged={page.reload} />
            ))}
          </ul>
        </div>
      )}
      {watches.length > 0 && (
        <ul className="flex flex-col gap-1 text-xs" data-testid="ci-placement-watches">
          {watches.map((w) => (
            <li key={w.id} className="flex flex-wrap items-center gap-2">
              <Badge tone={w.status === 'alert' ? 'danger' : 'info'}>{WATCH_STATUS[w.status].label}</Badge>
              <span className="text-fg">{w.repo}</span>
              <span className="text-fg-secondary">
                {w.variable} {w.new_value === null ? 'removed' : `→ ${w.new_value}`} · {w.jobs_seen}/10 jobs
                {w.unexpected ? ` · ${w.unexpected} on another runner` : ''}
                {w.slow ? ` · ${w.slow} waited over 30 min` : ''}
              </span>
            </li>
          ))}
        </ul>
      )}
      {recent.length > 0 && (
        <details className="border-t border-rule-subtle pt-1.5">
          <summary className="cursor-pointer select-none text-xs font-medium text-fg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40">Recent changes</summary>
          <ul className="flex flex-col divide-y divide-edge-subtle">
            {recent.map((r) => (
              <RequestRow key={r.id} r={r} data={data} onChanged={page.reload} />
            ))}
          </ul>
        </details>
      )}
    </div>
  )
}
