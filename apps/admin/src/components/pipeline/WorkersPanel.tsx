/**
 * FILE: apps/admin/src/components/pipeline/WorkersPanel.tsx
 * PURPOSE: /pipeline "Workers" tab (ADR 0048): the local workers that run
 *          `mushi work --daemon` on your own machines. The console's version
 *          of `lanectl status`, and its controls:
 *
 *            - each machine: online or not, its last heartbeat, what it is
 *              doing, its readings, and the guards it applies (free memory,
 *              GitHub API calls left, agents at once), editable by its owner,
 *              and Revoke;
 *            - who pays on a machine with several Cursor accounts (ADR 0109,
 *              WhoPaysSection): each account's meters and reset, the order
 *              they are spent in, their caps, Stop per account and Stop all;
 *            - each lane: model, mode, runs at once, pause, drain, stop date,
 *              what it runs now, its queue in order (move, remove), its last
 *              runs with PRs, timeouts and errors;
 *            - first, loud and never collapsed: every problem that stops a
 *              worker (WorkerFlags, ADR 0048 amendment 2026-10-28): a stuck
 *              run with its stage and last log lines, an offline machine, a
 *              failing account check, lanes waiting for an agent space, idle
 *              credits, each with its fix.
 *
 *          The machine pulls these settings at its next heartbeat (within a
 *          minute); the server never reaches into the machine.
 *
 * Data: GET /v1/admin/work/lanes?projectId= (lib/workers.ts)
 */

import { useCallback, useState, type ReactNode } from 'react'
import { ConfirmDialog } from '../ConfirmDialog'
import { PageLoadError } from '../PageLoadError'
import { Badge, Btn, CodeValue, HelpPopover, InfoHint, Input, Loading, PageStatus, Section, toMetrics } from '../ui'
import { Details } from '../ui/Details'
import { IconServer } from '../icons'
import { BarCell } from '../signal/BarCell'
import { StatusPill, type RunStatus } from '../signal/StatusMark'
import { hostRunStatus, signInRunStatus } from './pipelineRunStatus'
import { usePageData } from '../../lib/usePageData'
import { useToast } from '../../lib/toast'
import { consoleDate } from '../../lib/format'
import {
  durationLabel,
  groupLanesByMachine,
  hostLabel,
  hostLanesResultLines,
  patchHostGuards,
  setHostLanesPaused,
  moveQueueItem,
  myLanesFor,
  patchLane,
  putQueue,
  revokeHost,
  setHostUnsandboxed,
  revokeWorkerKey,
  sinceLabel,
  workersSummary,
  workerAgentLabel,
  STAGE_LABEL,
  type HostGuards,
  type HostLanesResult,
  type LaneGroup,
  type LaneSettings,
  type QueueAdd,
  type QueueMove,
  type RunStage,
  type WorkerFlag,
  type WorkerFlagAction,
  type WorkerHost,
  type WorkerIdleKey,
  type WorkerLane,
  type WorkLanesData,
} from '../../lib/workers'
import { WorkerFlags, flagTone, flagsSentence } from './WorkerFlags'
import { useMayChangeApps } from './useMayChangeApps'
import { useWorkerKeyApps, WorkerKeyForm } from './WorkerKeyForm'
import { WorkerLaneCard, commonLaneSettings, commonSettingsLine } from './WorkerLaneCard'
import { SwitchCursorAccountDialog } from './SwitchCursorAccount'
import { WorkerUpdateHint, WorkerUpdateLink } from './WorkerUpdateHint'
import { WhoPaysSection } from './WhoPaysSection'
import { workerAccounts } from '../../lib/whoPays'
import { CURSOR_CLI_URL } from './LaneAgentPicker'
import { HelpNote } from '../ui/HelpNote'
import { maskEmail } from '../../lib/maskEmail'
import { cliCommand } from '../../lib/cliSetupCommands'

interface Props {
  /** One app, or null for every app the caller can open. */
  projectId: string | null
  now: number
}

const SWITCH_STATE: Record<string, string> = {
  requested: 'switch asked, waiting for the machine',
  waiting_for_runs: 'switch waiting for runs to finish',
  link_ready: 'sign-in link ready',
  signed_in: 'last switch done',
  wrong_account: 'last switch signed in as the wrong account',
  failed: 'last switch failed',
  expired: 'last switch expired',
}

/** The account the lanes spend (set in the console) and "Switch account", for the machine's owner. */
function CursorAccountRow({ host, onChanged }: { host: WorkerHost; onChanged: () => void }) {
  const [open, setOpen] = useState(false)
  const testId = `worker-host-${host.id}`
  const login = host.cursorLogin
  if (workerAgentLabel(host.status) === 'Claude Code') {
    const cursor = cursorCreditsOnWorker(host)
    return (
      <div className="space-y-1 text-2xs text-fg-muted" data-testid={`${testId}-account`}>
        <div className="flex flex-wrap items-center gap-1.5">
          <span>Lanes spend:</span>
          <span className="text-fg">the Claude account Claude Code is signed in to on this machine</span>
        </div>
        {/* Owner, 2026-12-01: spend a Cursor account's leftover credits here. The machine signs in to Cursor once. */}
        {cursor.needs && (
          <div className="text-fg-secondary" data-testid={`${testId}-cursor-needs`}>
            <p>
              {cursor.needs === 'update_cli'
                ? `To spend Cursor credits here, install the Cursor CLI on ${host.hostname}, then update the Mushi Mushi CLI there. `
                : `To spend Cursor credits here, install the Cursor CLI on ${host.hostname}, then restart the worker. `}
              <a href={CURSOR_CLI_URL} target="_blank" rel="noreferrer" className="font-medium underline max-sm:inline-flex max-sm:min-h-10 max-sm:items-center">
                Install the Cursor CLI
              </a>
            </p>
            {cursor.needs === 'update_cli' && <WorkerUpdateHint platform={host.platform} />}
          </div>
        )}
        {cursor.offer && (
          <div className="flex flex-wrap items-center gap-1.5" data-testid={`${testId}-cursor-credits`}>
            {cursor.signedInAs ? (
              <StatusPill status="passed" label={`Cursor signed in as ${cursor.signedInAs}`} />
            ) : (
              <Btn kind="open" size="sm" variant="ghost" onClick={() => setOpen(true)} data-testid={`${testId}-use-cursor`}>
                {login?.state === 'link_ready' ? 'Open the Cursor sign-in' : 'Use Cursor credits on this worker'}
              </Btn>
            )}
            <span>{CURSOR_ON_WORKER_NOTE}</span>
          </div>
        )}
        {open && <SwitchCursorAccountDialog hostId={host.id} hostname={host.hostname} platform={host.platform} onClose={() => setOpen(false)} onChanged={onChanged} />}
      </div>
    )
  }
  return (
    <div className="flex flex-wrap items-center gap-1.5 text-2xs text-fg-muted" data-testid={`${testId}-account`}>
      <span>Lanes spend:</span>
      <span className="text-fg">{host.cursorAccount ? maskEmail(host.cursorAccount) : 'the account the machine is signed in as'}</span>
      {login && <StatusPill status={signInRunStatus(login.state)} label={SWITCH_STATE[login.state] ?? login.state} />}
      {host.mine && !host.revoked && (
        <Btn kind="open" size="sm" variant="ghost" onClick={() => setOpen(true)} data-testid={`${testId}-switch-account`}>
          {login?.state === 'link_ready' ? 'Open the sign-in' : 'Switch account'}
        </Btn>
      )}
      {open && <SwitchCursorAccountDialog hostId={host.id} hostname={host.hostname} platform={host.platform} onClose={() => setOpen(false)} onChanged={onChanged} />}
    </div>
  )
}

/** One line under "Use Cursor credits on this worker". @internal Exported for tests. */
export const CURSOR_ON_WORKER_NOTE = "Then set Coding agent to Cursor in the settings of each app that should spend them. The worker pushes with its own gh, so the Cursor account's GitHub access does not matter here."

/**
 * Pure: whether a Claude Code worker is offered "Use Cursor credits on this worker" (its owner, on
 * a live machine whose CLI can sign in to Cursor from the console), and the Cursor account its
 * check reports once signed in. @internal Exported for tests.
 */
export function cursorCreditsOnWorker(
  host: Pick<WorkerHost, 'mine' | 'revoked' | 'online' | 'status' | 'canSwitchAccount' | 'cursorLogin'> & Partial<Pick<WorkerHost, 'canLaneAgent' | 'cursorAccount'>>,
): { offer: boolean; signedInAs: string | null; needs: 'update_cli' | 'install' | null } {
  const status = host.status as { checks?: { cursor?: { result?: string; account?: string | null } }; agentChecks?: { cursor?: { result?: string } } }
  const cursor = status.checks?.cursor
  // ADR 0080: a Claude Code machine reports Cursor's own check beside its default's (agentChecks).
  const other = status.agentChecks?.cursor?.result
  const signedInAs =
    (cursor && cursor.result !== 'signed_out' && cursor.result !== 'missing' && cursor.account ? cursor.account : null) ??
    (other === 'signed_in' ? (host.cursorAccount ?? 'the account it was signed in to') : null)
  const can = Array.isArray((host.status as { can?: unknown }).can) && ((host.status as { can: unknown[] }).can).includes('cursor_login')
  const live = host.mine && !host.revoked && host.online
  const offer = live && (host.canSwitchAccount !== false || can)
  // What the owner does first when the console cannot sign Cursor in yet: an older CLI, or no Cursor CLI on the machine.
  const needs = !live || offer ? null : host.canLaneAgent ? (other === 'missing' ? 'install' : null) : 'update_cli'
  return { offer, signedInAs: signedInAs === null ? null : maskEmail(signedInAs), needs }
}

const CURSOR_RESULT: Record<string, { text: string; status: RunStatus }> = {
  expected: { text: 'signed in as expected', status: 'passed' },
  other_account: { text: 'signed in as another account', status: 'failed' },
  signed_out: { text: 'signed out', status: 'failed' },
  timed_out: { text: 'check timed out', status: 'slow' },
  missing: { text: 'not installed', status: 'failed' },
  unclear: { text: 'unclear answer', status: 'idle' },
}

interface HostTelemetry {
  checks?: {
    /** `cursor-agent status` only. */
    cursor?: { result: string; ageSec: number; detail: string; account: string | null }
    /** `claude auth status`, on a Claude Code machine. */
    claude?: { result: string; ageSec: number; detail: string }
    gh?: { result: string; ageSec: number; detail: string }
  }
  slots?: Array<{ lane: string; runId: string; kind: string; ageSec: number; stage: RunStage; stageSec: number }>
  waitWhy?: string
}

/**
 * Pure: the machine's sandbox in plain words (ADR 0087): a mark and one
 * sentence with the one thing to do. @internal Exported for tests.
 */
export function sandboxLine(status: unknown, unsandboxed?: WorkerHost['unsandboxed']): { status: RunStatus; label: string; text: string; update?: true } {
  const sb = (status as { sandbox?: { state?: unknown; detail?: unknown; diskGb?: unknown; diskCapGb?: unknown } } | null)?.sandbox
  const detail = typeof sb?.detail === 'string' ? sb.detail : ''
  if (sb?.state === 'bwrap') {
    const used = typeof sb.diskGb === 'number' ? sb.diskGb : null
    const cap = typeof sb.diskCapGb === 'number' ? sb.diskCapGb : null
    // The run folders' size (CLI 2026-12-04): the worker prunes them to the cap itself.
    const disk = used === null ? '' : ` Run folders use ${used} GB${cap !== null ? ` of ${cap} GB` : ''} on its disk.`
    return { status: 'passed', label: 'on', text: `Coding agents run in a sandbox: they cannot read your files or keys, and reach only allowed hosts.${disk}` }
  }
  // "off" takes code work only after its owner allowed that here, with a reason (release 8, audited).
  if (sb?.state === 'off') {
    if (unsandboxed?.decision === 'allowed') {
      return { status: 'slow', label: 'off', text: `${SANDBOX_OFF_WARNING} Its agents can read this machine's files. Its owner allowed code work without a sandbox${unsandboxed.reason ? `: "${unsandboxed.reason}"` : ''}.` }
    }
    return { status: 'failed', label: 'off', text: `${SANDBOX_CAPTURES_ONLY}: its sandbox is turned off and its owner has not allowed code work without one.` }
  }
  // Mushi refuses code work to a machine with no working sandbox or none reported (claim, lane settings): it takes captures only.
  if (sb?.state === 'none') return { status: 'failed', label: 'missing', text: `${SANDBOX_CAPTURES_ONLY}: no sandbox is installed.${detail ? ` ${detail}` : ''}` }
  return { status: 'idle', label: 'not reported', text: `${SANDBOX_CAPTURES_ONLY} until its CLI says where its agents run. Update it there.`, update: true }
}

/** The one warning for a machine whose worker config says "sandbox": "off": it still takes code work. */
const SANDBOX_OFF_WARNING = 'Runs its coding agents without the sandbox, so it takes only low-risk reports (no security report, no report that names no file, no audit). Turn it on with the worker setting "sandbox": "auto".'

/** What a machine with no working sandbox, or none reported, may do (server: hostMayRunCode, ADR 0087). */
const SANDBOX_CAPTURES_ONLY = 'This machine can only take captures and first visit tests, never code fixes or review changes'

/**
 * The one line on a machine's lanes when it has no sandbox: a warning when its owner turned it off
 * (its lanes still take code work), else that it takes captures only; null when it runs one.
 * @internal Exported for tests.
 */
export function lanesSandboxLine(status: unknown, unsandboxed?: WorkerHost['unsandboxed']): string | null {
  const state = (status as { sandbox?: { state?: unknown } } | null)?.sandbox?.state
  if (state === 'bwrap') return null
  if (state === 'off' && unsandboxed?.decision === 'allowed') return `Sandbox off: ${SANDBOX_OFF_WARNING}`
  if (state === 'off') return 'Sandbox off: this machine can only take captures until its owner allows code work without a sandbox. Its lanes take no code fixes or review changes.'
  return `Sandbox ${state === 'none' ? 'missing' : 'not reported'}: this machine can only take captures. Its lanes take no code fixes or review changes.`
}

/** When the machine's worker key stops working. A machine whose key ended is not just "offline". */
function KeyEnd({ iso, now, testId }: { iso: string; now: number; testId: string }) {
  const ended = Date.parse(iso) <= now
  return (
    <span className={`text-xs ${ended ? 'font-semibold text-danger-foreground' : 'text-fg-muted'}`} data-testid={testId}>
      {ended ? 'Access ended on' : 'worker key ends on'} {consoleDate(iso, { time: true })}
    </span>
  )
}

/** Seconds since the machine's last heartbeat. */
const heartbeatAgeSec = (host: Pick<WorkerHost, 'lastHeartbeatAt'>, now: number) => Math.max(0, Math.round((now - Date.parse(host.lastHeartbeatAt)) / 1000))

/**
 * What the machine last said about its account check, gh, why it waits and who holds each agent
 * space. On an offline machine all of it is its last word: grey marks, ages counted from now, and
 * no "in use" or "at work" (an offline machine read "2/2 agent spaces in use: tsumagoi (3 min,
 * coding agent at work)" 35 h after its last heartbeat, round-3 review 2026-11-19).
 */
function HostChecks({ host, now }: { host: WorkerHost; now: number }) {
  const t = host.status as HostTelemetry
  const testId = `worker-host-${host.id}`
  if (!t.checks && !t.slots) {
    return (
      <div className="text-2xs text-fg-faint" data-testid={`${testId}-update-cli`}>
        {/* The recovery step stays visible (text walls round 3, regression fix). */}
        <HelpNote lead={<>Update this machine&apos;s Mushi Mushi CLI to see its checks.</>}>This machine&apos;s Mushi Mushi CLI does not report its checks or what each agent space runs. Update it there to see them.</HelpNote>
        <WorkerUpdateHint platform={host.platform} />
      </div>
    )
  }
  const stale = !host.online || host.revoked
  const lag = stale ? heartbeatAgeSec(host, now) : 0
  // The machine's own agent's check. A Claude Code machine reports `claude`; a CLI from before
  // 2026-12-02 filed it under `cursor` with no account. Cursor's check beside it is never shown as it.
  const cur: { result: string; ageSec: number; detail: string; account?: string | null } | undefined =
    workerAgentLabel(host.status) === 'Claude Code'
      ? (t.checks?.claude ?? (t.checks?.cursor && !t.checks.cursor.account ? t.checks.cursor : undefined))
      : t.checks?.cursor
  const gh = t.checks?.gh
  const curMeta = cur ? (CURSOR_RESULT[cur.result] ?? CURSOR_RESULT.unclear!) : null
  return (
    <div className="space-y-1 text-2xs text-fg-muted" data-testid={`${testId}-checks`} data-stale={stale ? 'true' : undefined}>
      <p className="flex flex-wrap items-center gap-1.5">
        <span>{workerAgentLabel(host.status)} account:</span>
        {cur && curMeta ? (
          <>
            <StatusPill status={stale ? 'idle' : curMeta.status} label={curMeta.text} />
            <span>
              {cur.account ? `(${maskEmail(cur.account)}) ` : ''}checked {durationLabel(cur.ageSec + lag)} ago{cur.detail ? `: "${maskEmail(cur.detail)}"` : ''}
            </span>
          </>
        ) : (
          <StatusPill status="idle" label="not checked yet" />
        )}
        <span className="ml-2">GitHub (gh):</span>
        {gh ? <StatusPill status={stale ? 'idle' : signInRunStatus(gh.result)} label={gh.result.replace('_', ' ')} /> : <StatusPill status="idle" label="not checked yet" />}
      </p>
      <SandboxRow status={host.status} unsandboxed={host.unsandboxed} stale={stale} testId={testId} platform={host.platform} />
      {/* A full agent-spaces bar below already says the cap is reached: no "Waiting" line repeating it. */}
      {!stale && t.waitWhy && !(t.slots && t.slots.length >= host.guards.max_agents) && <p data-testid={`${testId}-wait`}>Waiting: {t.waitWhy}.</p>}
      {t.slots &&
        (stale ? (
          t.slots.length > 0 && (
            <p data-testid={`${testId}-slots`}>
              At its last heartbeat, {sinceLabel(host.lastHeartbeatAt, now)}, {t.slots.length} of {host.guards.max_agents} agent spaces were held: {t.slots.map((x) => x.lane).join(', ')}.
            </p>
          )
        ) : (
          <p className="flex flex-wrap items-center gap-x-1.5" data-testid={`${testId}-slots`}>
            <span>Agent spaces in use:</span>
            <BarCell value={t.slots.length} max={host.guards.max_agents} tone={t.slots.length >= host.guards.max_agents ? 'warn' : 'info'} text={`${t.slots.length}/${host.guards.max_agents}`} />
            {t.slots.length > 0 && `: ${t.slots.map((x) => `${x.lane} (${durationLabel(x.ageSec)}, ${STAGE_LABEL[x.stage] ?? x.stage})`).join('; ')}`}.
          </p>
        ))}
    </div>
  )
}

function SandboxRow({ status, unsandboxed, stale, testId, platform }: { status: unknown; unsandboxed?: WorkerHost['unsandboxed']; stale: boolean; testId: string; platform?: string | null }) {
  const sb = sandboxLine(status, unsandboxed)
  return (
    <p className="flex flex-wrap items-center gap-1.5" data-testid={`${testId}-sandbox`}>
      <span>Sandbox:</span>
      <StatusPill status={stale ? 'idle' : sb.status} label={sb.label} />
      {sb.status === 'passed' ? (
        // A working sandbox needs nothing from you: its rule is the (i), its disk use a chip (text walls round 3).
        <>
          <InfoHint content={sb.text} />
          {(() => {
            const d = (status as { sandbox?: { diskGb?: unknown; diskCapGb?: unknown } } | null)?.sandbox
            return typeof d?.diskGb === 'number' ? (
              <span className="rounded-sm border border-edge-subtle px-1 text-2xs tabular-nums">
                run folders {d.diskGb} GB{typeof d.diskCapGb === 'number' ? ` / ${d.diskCapGb} GB` : ''}
              </span>
            ) : null
          })()}
        </>
      ) : (
        <span>{sb.text}</span>
      )}
      {sb.update && <WorkerUpdateLink platform={platform} />}
    </p>
  )
}

/**
 * Pure: whether a machine's owner sees the "code work without a sandbox" question: its worker
 * config says "sandbox": "off". Undecided = the one-time prompt; decided = one line with Change.
 * @internal Exported for tests.
 */
export function unsandboxedPrompt(host: Pick<WorkerHost, 'status' | 'unsandboxed' | 'mine' | 'revoked'>): 'ask' | 'decided' | null {
  const state = (host.status as { sandbox?: { state?: unknown } } | null)?.sandbox?.state
  if (state !== 'off' || !host.mine || host.revoked) return null
  return host.unsandboxed ? 'decided' : 'ask'
}

/**
 * Release 8: a "sandbox": "off" machine takes captures only until its owner decides, with a reason
 * that goes to the audit log. One question with two answers; after that, one line and Change.
 */
function UnsandboxedDecision({ host, onChanged }: { host: WorkerHost; onChanged: () => void }) {
  const mode = unsandboxedPrompt(host)
  const [open, setOpen] = useState(false)
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const toast = useToast()
  if (!mode) return null
  const testId = `worker-host-${host.id}-unsandboxed`
  const decide = async (allow: boolean) => {
    setBusy(true)
    const res = await setHostUnsandboxed(host.id, allow, reason)
    setBusy(false)
    ;(res.ok ? toast.success : toast.error)(res.message)
    if (res.ok) {
      setOpen(false)
      setReason('')
      onChanged()
    }
  }
  if (mode === 'decided' && !open) {
    return (
      <p className="flex flex-wrap items-center gap-1.5 text-xs text-fg-muted" data-testid={testId}>
        <span>
          {host.unsandboxed?.decision === 'allowed' ? 'You allowed code work without a sandbox' : 'You kept this machine on captures only'}
          {host.unsandboxed?.reason ? `: "${host.unsandboxed.reason}"` : ''}.
        </span>
        <Btn kind="open" size="sm" variant="ghost" onClick={() => setOpen(true)} data-testid={`${testId}-change`}>Change</Btn>
      </p>
    )
  }
  return (
    <div className="space-y-1.5 rounded-sm border border-warn/40 p-2 text-2xs" data-testid={testId}>
      {/* The risk this decision carries stays on screen (text walls round 3, regression fix). */}
      <HelpNote lead={<>Sandbox off: its coding agents could read every file and key on this machine.</>}>
          Its worker config turns the sandbox off ("sandbox": "off"). Until you decide, it takes captures only. The reason goes to
          the audit log.
        </HelpNote>
      <Input id={`${testId}-reason`} label="Reason" value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} data-testid={`${testId}-reason`} />
      <div className="flex flex-wrap gap-2">
        <Btn kind="save" size="sm" variant="danger" disabled={!reason.trim()} loading={busy} onClick={() => void decide(true)} data-testid={`${testId}-allow`}>
          Allow code work without a sandbox
        </Btn>
        <Btn kind="save" size="sm" variant="ghost" disabled={!reason.trim() || busy} onClick={() => void decide(false)} data-testid={`${testId}-refuse`}>
          Keep captures only
        </Btn>
      </div>
    </div>
  )
}

function HostCard({ host, label, now, onChanged }: { host: WorkerHost; label: string; now: number; onChanged: () => void }) {
  const [guards, setGuards] = useState<HostGuards>(host.guards)
  const [busy, setBusy] = useState(false)
  const [asking, setAsking] = useState(false)
  const toast = useToast()
  const changed = (Object.keys(guards) as Array<keyof HostGuards>).filter((k) => guards[k] !== host.guards[k])
  const s = host.status
  const testId = `worker-host-${host.id}`

  const saveGuards = async () => {
    setBusy(true)
    const res = await patchHostGuards(host.id, Object.fromEntries(changed.map((k) => [k, guards[k]])))
    setBusy(false)
    ;(res.ok ? toast.success : toast.error)(res.message)
    if (res.ok) onChanged()
  }
  const revoke = async () => {
    setBusy(true)
    const res = await revokeHost(host.id)
    setBusy(false)
    setAsking(false)
    ;(res.ok ? toast.success : toast.error)(res.message)
    if (res.ok) onChanged()
  }

  return (
    <li data-testid={testId} className="space-y-2 py-3 first:pt-1">
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <span className="text-xs font-semibold text-fg">{label}</span>
        <Badge tone="neutral">{host.platform}</Badge>
        <StatusPill status={hostRunStatus(host)} label={host.revoked ? 'revoked' : host.online ? 'online' : 'offline'} />
        <span className="text-2xs text-fg-muted" data-testid={`${testId}-heartbeat`}>
          {/* The agents in use are the "Agent spaces" bar below; the raw state word ("slot-wait") said
              nothing to a person (live walk 2026-12-05). */}
          last heartbeat {sinceLabel(host.lastHeartbeatAt, now)}
        </span>
        {!host.revoked && host.keyExpiresAt && <KeyEnd iso={host.keyExpiresAt} now={now} testId={`${testId}-key-end`} />}
      </div>
      {/* A revoked machine takes nothing: its last checks, sandbox, meters and limits are stale facts.
          In the "N revoked machines" fold each card repeated them word for word (live walk 2026-12-05). */}
      {!host.revoked && <HostChecks host={host} now={now} />}
      {host.mine && !host.revoked && <UnsandboxedDecision host={host} onChanged={onChanged} />}
      {/* ADR 0109: several Cursor accounts, each on its own key: who pays replaces the one sign-in and its switch. */}
      {workerAccounts(host.status).length && !host.revoked ? <WhoPaysSection host={host} now={now} onChanged={onChanged} /> : <CursorAccountRow host={host} onChanged={onChanged} />}
      <Details summary={host.mine && !host.revoked ? 'Machine details, limits and revoke' : 'Machine details'} testId={`${testId}-details`}>
      <p className="mb-2 text-xs text-fg-muted" data-testid={`${testId}-telemetry`}>
        {s.memAvailableGb != null ? `${String(s.memAvailableGb)} GB free` : 'free memory not reported'}
        {s.load1 != null && s.cpus ? ` · load ${String(s.load1)} on ${String(s.cpus)} cores` : ''}
        {s.ghRemaining != null ? ` · ${String(s.ghRemaining)} GitHub API calls left` : ''}
        {host.version ? ` · mushi ${host.version}` : ''}
      </p>
      {host.mine && !host.revoked ? (
        <div className="flex flex-wrap items-end gap-2">
          <div className="w-28">
            <Input id={`${testId}-max-agents-input`} label="Agents at once" type="number" min={1} max={16} value={guards.max_agents} onChange={(e) => setGuards({ ...guards, max_agents: Number(e.target.value) })} data-testid={`${testId}-max-agents`} />
          </div>
          <div className="w-28">
            <Input id={`${testId}-mem-input`} label="Free memory floor (GB)" type="number" min={0} max={256} value={guards.min_free_mem_gb} onChange={(e) => setGuards({ ...guards, min_free_mem_gb: Number(e.target.value) })} />
          </div>
          <div className="w-32">
            <Input id={`${testId}-gh-input`} label="GitHub calls floor" type="number" min={0} max={5000} value={guards.gh_floor} onChange={(e) => setGuards({ ...guards, gh_floor: Number(e.target.value) })} />
          </div>
          <Btn kind="save" size="sm" variant="ghost" disabled={changed.length === 0} loading={busy && !asking} onClick={() => void saveGuards()} data-testid={`${testId}-guards-save`}>
            Save limits
          </Btn>
          {/* Named for the machine: several cards each had a bare "Revoke" (P4, 2026-12-04). */}
          <Btn kind="destructive" size="sm" variant="danger" onClick={() => setAsking(true)} aria-label={`Revoke ${host.hostname}`} data-testid={`${testId}-revoke`}>
            Revoke
          </Btn>
        </div>
      ) : host.revoked ? null : (
        <p className="text-xs text-fg-faint">
          Limits: {host.guards.max_agents} agents at once, waits under {host.guards.min_free_mem_gb} GB free or {host.guards.gh_floor} GitHub calls left.
          {!host.mine && ' Only its owner changes them.'}
        </p>
      )}
      </Details>
      {asking && (
        <ConfirmDialog confirmKind="destructive"
          title={`Revoke ${host.hostname}`}
          body={`Its worker key stops working and the machine stops at its next heartbeat, within a minute. Runs in progress are stopped. To use the machine again, run ${cliCommand('mushi worker install')} there.`}
          confirmLabel="Revoke"
          tone="danger"
          loading={busy}
          onConfirm={() => void revoke()}
          onCancel={() => setAsking(false)}
        />
      )}
    </li>
  )
}

/**
 * One machine's lanes under one heading: its name (with a short id when two shown machines share
 * it), online, offline or revoked, and its one action: "Resume all N paused lanes" while any is
 * paused, else "Pause all lanes". One request for the machine (19 toggles before, 2026-12-04);
 * the result stays under the heading: what changed, and each lane left as it was with why.
 * The action counts only the lanes you may change; with none, there is no action.
 */
function LaneMachineGroup({ group, children }: { group: LaneGroup; children: ReactNode }) {
  const { host, label, lanes } = group
  const [asking, setAsking] = useState<boolean | null>(null)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<HostLanesResult | null>(null)
  const [failure, setFailure] = useState<string | null>(null)
  const toast = useToast()
  const testId = `workers-group-${host?.id ?? 'unknown'}`
  const paused = lanes.filter((l) => l.config.paused).length
  const mine = lanes.filter((l) => l.canChange !== false)
  const every = mine.length === lanes.length
  const minePaused = mine.filter((l) => l.config.paused).length
  const resume = minePaused > 0
  const live = !!host && !host.revoked
  const laneWord = (n: number) => `lane${n === 1 ? '' : 's'}`
  const run = async (pause: boolean) => {
    if (!host) return
    setBusy(true)
    const res = await setHostLanesPaused(host.id, pause)
    setBusy(false)
    setAsking(null)
    if (!res.ok) {
      setFailure(res.message)
      setResult(null)
      toast.error(res.message)
      return
    }
    setFailure(null)
    setResult(res.result)
    const lines = hostLanesResultLines(res.result)
    ;(lines.ok ? toast.success : toast.error)(lines.headline)
  }
  const lines = result ? hostLanesResultLines(result) : null
  return (
    <li data-testid={testId} className="py-2 first:pt-0">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-edge-subtle pb-1.5">
        <span className="text-xs font-semibold text-fg" data-testid={`${testId}-label`}>{label}</span>
        {host && <StatusPill status={hostRunStatus(host)} label={host.revoked ? 'revoked' : host.online ? 'online' : 'offline'} />}
        <span className="text-2xs text-fg-muted">
          {lanes.length} lane{lanes.length === 1 ? '' : 's'}
          {paused > 0 ? `, ${paused} paused` : ''}
        </span>
        {live && mine.length > 0 && (
          <span className="ml-auto flex items-center gap-1.5">
            <Btn kind="save" size="sm" variant={resume ? 'primary' : 'ghost'} loading={busy} disabled={busy} onClick={() => setAsking(!resume)} data-testid={`${testId}-${resume ? 'resume' : 'pause'}-all`}>
              {resume ? `Resume ${every ? 'all ' : ''}${minePaused} paused ${laneWord(minePaused)}` : every ? 'Pause all lanes' : `Pause ${mine.length} ${laneWord(mine.length)}`}
            </Btn>
            {resume && minePaused < mine.length && (
              <Btn kind="save" size="sm" variant="ghost" disabled={busy} onClick={() => setAsking(true)} data-testid={`${testId}-pause-all`}>
                {every ? 'Pause all' : `Pause ${mine.length} ${laneWord(mine.length)}`}
              </Btn>
            )}
          </span>
        )}
      </div>
      {(lines || failure) && (
        <div role="status" className="mt-1.5 space-y-0.5 text-2xs" data-testid={`${testId}-result`}>
          {failure ? <p className="text-danger-foreground">{failure}</p> : <p className={lines!.ok ? 'text-ok-foreground' : 'text-fg'}>{lines!.headline}</p>}
          {lines && lines.skipped.length > 0 && (
            <ul className="list-disc pl-4 text-warn-foreground">
              {lines.skipped.map((x) => (
                <li key={x}>Left as it was: {x}</li>
              ))}
            </ul>
          )}
        </div>
      )}
      {host && !host.revoked && lanesSandboxLine(host.status, host.unsandboxed) && (
        <p className="mt-1.5 text-xs text-warn-foreground" data-testid={`${testId}-sandbox`}>{lanesSandboxLine(host.status, host.unsandboxed)}</p>
      )}
      <ul className="divide-y divide-edge-subtle" data-testid={`${testId}-lanes`}>
        {children}
      </ul>
      {asking !== null && host && (
        <ConfirmDialog confirmKind="save"
          title={asking ? `Pause ${every ? 'every lane' : `${mine.length} ${laneWord(mine.length)}`} on ${label}` : `Resume ${every ? 'every paused lane' : `${minePaused} paused ${laneWord(minePaused)}`} on ${label}`}
          body={
            asking
              ? 'Each lane finishes nothing new: runs in progress go on, and no lane takes another report until you resume it. The machine reads this within a minute.'
              : 'Each paused lane starts taking reports again within a minute, on its own settings (model, Takes, runs at once). A lane whose stop date passed stays paused; the result says which.'
          }
          confirmLabel={every ? (asking ? 'Pause all' : 'Resume all') : asking ? 'Pause' : 'Resume'}
          loading={busy}
          onConfirm={() => void run(asking)}
          onCancel={() => setAsking(null)}
        />
      )}
    </li>
  )
}

/**
 * Worker keys no machine uses: minted and never installed, or left when a machine
 * was set up again. Only machines were listed here, so such a key stayed live
 * unseen (revocable only from Editor agents' account keys).
 */
function IdleWorkerKeys({ keys, now, onChanged }: { keys: WorkerIdleKey[]; now: number; onChanged: () => void }) {
  const [asking, setAsking] = useState<WorkerIdleKey | null>(null)
  const [busy, setBusy] = useState(false)
  const toast = useToast()
  if (keys.length === 0) return null
  const revoke = async (k: WorkerIdleKey) => {
    setBusy(true)
    const res = await revokeWorkerKey(k.id)
    setBusy(false)
    setAsking(null)
    ;(res.ok ? toast.success : toast.error)(res.message)
    if (res.ok) onChanged()
  }
  return (
    <Section title={`Worker keys no machine uses (${keys.length})`} id="workers-idle-keys">
      <ul className="divide-y divide-edge-subtle" data-testid="workers-idle-keys">
        {keys.map((k) => (
          <li key={k.id} className="flex flex-wrap items-center gap-x-2 gap-y-1 py-2" data-testid={`workers-idle-key-${k.id}`}>
            <span className="text-xs font-semibold text-fg">{k.label ?? 'Worker key'}</span>
            {k.prefix && <code className="text-2xs text-fg-muted">{k.prefix}…</code>}
            <span className="text-2xs text-fg-muted">
              made {sinceLabel(k.createdAt, now)} · {k.lastSeenAt ? `last used ${sinceLabel(k.lastSeenAt, now)}` : 'use not recorded'}
              {k.expiresAt ? '' : ' · no expiry'}
            </span>
            <Btn kind="destructive" size="sm" variant="danger" className="ml-auto" onClick={() => setAsking(k)} aria-label={`Revoke ${k.label ?? 'worker key'}${k.prefix ? ` ${k.prefix}` : ''}`} data-testid={`workers-idle-key-${k.id}-revoke`}>
              Revoke
            </Btn>
          </li>
        ))}
      </ul>
      {asking && (
        <ConfirmDialog confirmKind="destructive"
          title={`Revoke ${asking.label ?? 'this worker key'}`}
          body="No machine uses this key now. Once revoked, nothing can use it: a machine you set up with it later needs a new key."
          confirmLabel="Revoke"
          tone="danger"
          loading={busy}
          onConfirm={() => void revoke(asking)}
          onCancel={() => setAsking(null)}
        />
      )}
    </Section>
  )
}

/** "1 revoked machine" / "3 revoked machines": the fold under the live machines. */
function revokedMachinesLabel(n: number): string {
  return `${n} revoked machine${n === 1 ? '' : 's'}`
}

const NO_APPS: WorkLanesData['projects'] = []

export function WorkersPanel({ projectId, now }: Props) {
  const path = projectId ? `/v1/admin/work/lanes?projectId=${encodeURIComponent(projectId)}` : '/v1/admin/work/lanes'
  const page = usePageData<WorkLanesData>(path, { scope: projectId ? 'project' : 'enumeration' })
  const { data, reload } = page
  const [showKeyForm, setShowKeyForm] = useState(false)
  // Lanes of revoked machines stay folded until asked for (2026-12-04).
  const [showOld, setShowOld] = useState(false)
  const toast = useToast()
  const mayChangeApp = useMayChangeApps()
  const canMakeKey = useWorkerKeyApps(data?.projects ?? NO_APPS).length > 0

  const onPatch = useCallback(
    async (lane: WorkerLane, patch: LaneSettings) => {
      const res = await patchLane(lane.id, patch)
      if (res.ok) reload()
      else toast.error(res.message)
      return res
    },
    [reload, toast],
  )
  const onQueue = useCallback(
    async (lane: WorkerLane, reportIds: string[], add?: QueueAdd) => {
      const res = await putQueue(lane.id, reportIds, add)
      if (res.ok) reload()
      else toast.error(res.message)
      return res
    },
    [reload, toast],
  )
  // Reload either way: a failed move (the lane just took the report) still shows the fresh queue.
  const onMove = useCallback(
    async (lane: WorkerLane, reportId: string, to: QueueMove) => {
      const res = await moveQueueItem(lane.id, reportId, to)
      reload()
      if (!res.ok) toast.error(res.message)
      return res
    },
    [reload, toast],
  )

  if (page.error) return <PageLoadError error={page.error} resource="the workers on your computer" endpoint={path} onRetry={reload} />
  if (page.loading && !data) return <Loading text="Reading the workers on your computer…" />
  if (!data || !Array.isArray(data.hosts)) return null

  const hosts = new Map(data.hosts.map((h) => [h.id, h]))
  const sum = workersSummary(data, now)
  const lanesView = groupLanesByMachine(data, showOld)
  const shownLanes = lanesView.groups.flatMap((g) => g.lanes)
  // Counts and shared settings describe the lanes on screen, never folded ones.
  const common = commonLaneSettings(shownLanes)
  const commonLine = common ? commonSettingsLine(common, shownLanes.length) : null
  const showApp = !projectId && new Set(data.lanes.map((l) => l.projectId)).size > 1
  // Live machines first, revoked ones last; two machines with one name get a short id.
  const machines = [...data.hosts].sort((a, b) => Number(a.revoked) - Number(b.revoked) || Number(b.online) - Number(a.online) || a.hostname.localeCompare(b.hostname))
  const liveMachines = machines.filter((h) => !h.revoked)
  const revokedMachines = machines.filter((h) => h.revoked)
  const help = (
    <HelpPopover label="How workers work" title="Workers on your computer" align="start">
      <p>
        A worker is <code>mushi work --daemon</code> on your own machine. Every minute it checks in, reads the settings you set here, and takes one report at a time for
        each lane: the lane&apos;s queue first, then the worst open reports. Its coding agent fixes the report in a copy of your repo; the worker opens the pull request with your
        own git and gh.
      </p>
      <p>Your workers take reports from the apps of all your workspaces, not only the one you chose.</p>
      <p>
        <strong>Taking a report</strong> holds it for 45 minutes at a time, renewed every minute, so no cloud agent works on it at the same time. A worker that goes quiet loses it.
      </p>
      <p>
        <strong>Drain</strong> lets the lane finish what it runs and take nothing new. <strong>The machine&apos;s fault</strong> (a lost network, a full disk, a hook refusing under
        load) never counts against a report: it goes back to the front of the queue once on its own.
      </p>
    </HelpPopover>
  )

  const flags = Array.isArray(data.flags) ? data.flags : []
  // A run and a lane belong to whoever may change the lane; a machine's account to its owner.
  const mayRun = (flag: WorkerFlag, action: WorkerFlagAction): boolean => {
    if (action.kind === 'stop_run' || action.kind === 'pause_lane') return data.lanes.find((l) => l.id === flag.laneId)?.canChange !== false
    if (action.kind === 'recheck_account' || action.kind === 'switch_account') return hosts.get(action.hostId)?.mine !== false
    return true
  }
  const flagList = <WorkerFlags flags={flags} hosts={data.hosts} onChanged={reload} mayRun={mayRun} />
  const idleKeys = <IdleWorkerKeys keys={Array.isArray(data.idleKeys) ? data.idleKeys : []} now={now} onChanged={reload} />

  if (data.hosts.length === 0) {
    return (
      <div className="space-y-3" data-testid="workers-empty">
        {flags.length > 0 && <p className="text-sm font-semibold text-fg">{flagsSentence(flags)}</p>}
        {flagList}
        {canMakeKey ? <Section title="Set up a worker" id="workers-setup" icon={<IconServer />} action={help}>
          <div className="space-y-2 text-xs text-fg-muted">
            {/* A solid line with its one action, not a dashed box with a paragraph (round-3 review, 2026-11-19). */}
            <p className="flex flex-wrap items-center gap-2" data-testid="workers-first-step">
              <span className="font-medium text-fg">No worker on your computer yet.</span>
              <span>It fixes reports on your machine with your Cursor account.</span>
              {!showKeyForm && (
                <Btn kind="save" glyph="plus" size="sm" onClick={() => setShowKeyForm(true)} data-testid="workers-create-key">
                  Create a worker key
                </Btn>
              )}
            </p>
            <p>On the machine, with the Cursor CLI and gh signed in:</p>
            <CodeValue value={cliCommand('mushi worker install --lane my-app --project <app id> --repo-dir ~/src/my-app')} className="w-full" />
            {/* The instruction before the command is a visible line (text walls round 3, regression fix). */}
            <HelpNote lead={<>Already run lanes from a lanes.conf file? Import it:</>}>A lanes.conf line holds name, profile, clone, app id, model and mode. Each imported lane keeps its model, and its queue now lives here.</HelpNote>
            <CodeValue value={cliCommand('mushi worker install --lanes-conf ./lanes.conf --clone-root ~/.cache/mushi-work')} className="w-full" />
            {showKeyForm && <WorkerKeyForm projects={data.projects} onCreated={reload} />}
          </div>
        </Section> : (
          <Section title="Workers" id="workers-setup" icon={<IconServer />} action={help}>
            <p className="text-sm text-fg-secondary" data-testid="workers-none-read-only">
              No worker yet. An owner, admin or member can set one up on their own computer.
            </p>
          </Section>
        )}
        {idleKeys}
      </div>
    )
  }

  return (
    <div className="space-y-4" data-testid="workers-panel">
      {/* Problems first: one status that counts them, then each card once. The status used to
          sit below the cards restating the first one ("Cursor credits idle for 33 h. 1 more
          problem above.", round-2 review 2026-11-18). */}
      <PageStatus
        data-testid="workers-status"
        ariaLabel="Workers on your computer"
        sentence={flags.length ? flagsSentence(flags) : sum.sentence}
        tone={flags.some((f) => flagTone(f) === 'danger') ? 'danger' : flags.length ? 'warn' : sum.tone}
        metrics={toMetrics([
          // Without problems the sentence already says how many workers are online and lanes take
          // reports: no tiles repeat it (live walk 2026-12-05).
          ...(flags.length
            ? [
                { label: 'Workers online', value: sum.online },
                { label: 'Lanes taking reports', value: sum.taking },
              ]
            : []),
          // Distinct reports: one queued on two lanes is one report waiting (119 vs a lane's 117).
          { label: 'Reports queued, all lanes', value: sum.queued, hint: 'Each report once, even when it sits in more than one lane’s queue.' },
        ])}
        action={
          <span className="flex flex-wrap items-center gap-2">
            {help}
            {canMakeKey && (
              <Btn kind="open" glyph="down" size="sm" variant="ghost" onClick={() => setShowKeyForm((v) => !v)} data-testid="workers-new-key">
                {showKeyForm ? 'Close' : 'New worker key'}
              </Btn>
            )}
          </span>
        }
      />
      {flagList}
      {showKeyForm && canMakeKey && (
        <Section title="New worker key" id="workers-new-key-form">
          <WorkerKeyForm projects={data.projects} onCreated={reload} />
        </Section>
      )}

      {/* Revoked machines fold into one line under the live ones: in full they made the page
          mostly dead machines (lead, 2026-12-05). Their detail stays inside the fold. */}
      <Section title={`Machines (${liveMachines.length})`} id="workers-hosts" icon={<IconServer />}>
        {liveMachines.length > 0 ? (
          <ul className="divide-y divide-edge-subtle" data-testid="workers-hosts-live">
            {liveMachines.map((h) => (
              <HostCard key={`${h.id}:${h.lastHeartbeatAt}`} host={h} label={hostLabel(h, data.hosts)} now={now} onChanged={reload} />
            ))}
          </ul>
        ) : (
          <p className="text-xs text-fg-muted" data-testid="workers-hosts-none-live">No machine can take work: every one here is revoked.</p>
        )}
        {revokedMachines.length > 0 && (
          <details className="group mt-2" data-testid="workers-hosts-revoked">
            <summary className="flex cursor-pointer list-none items-center gap-1.5 text-2xs text-fg-secondary hover:text-fg max-sm:min-h-10">
              <span className="inline-block transition-transform group-open:rotate-90" aria-hidden="true">▸</span>
              <span className="font-medium">{revokedMachinesLabel(revokedMachines.length)}</span>
            </summary>
            <ul className="mt-1 divide-y divide-edge-subtle">
              {revokedMachines.map((h) => (
                <HostCard key={`${h.id}:${h.lastHeartbeatAt}`} host={h} label={hostLabel(h, data.hosts)} now={now} onChanged={reload} />
              ))}
            </ul>
          </details>
        )}
      </Section>
      {idleKeys}

      <Section title={`Lanes (${shownLanes.length})`} id="workers-lanes">
        {data.lanes.length === 0 ? (
          <p className="text-xs text-fg-muted">No lane registered yet: a machine registers its lanes at its first heartbeat.</p>
        ) : (
          <>
            {/* Settings every lane shares, said once (the same "1 at once" and stop date sat on all 20 cards). */}
            {commonLine && <p className="mb-2 text-xs text-fg-muted" data-testid="workers-lanes-common">{commonLine}</p>}
            {/* Grouped by machine: the same lane name on two machines was two look-alike cards (2026-12-04).
                Lanes stay divider rows in one card (round-3 review 2026-11-19). */}
            <ul className="space-y-2" data-testid="workers-lanes-list">
              {lanesView.groups.map((g) => (
                <LaneMachineGroup key={g.host?.id ?? 'unknown'} group={g}>
                  {g.lanes.map((l) => (
                    <WorkerLaneCard key={`${l.id}:${JSON.stringify(l.config)}:${l.reviewModel ?? ''}:${l.agent ?? ''}:${l.minSeverity ?? ''}`} lane={l} host={hosts.get(l.hostId)} now={now} showApp={showApp} mayQueue={mayChangeApp(l.projectId)} common={common} onPatch={onPatch} onQueue={onQueue} onMove={onMove} onChanged={reload} moveTargets={myLanesFor(data, l.projectId).filter((t) => t.id !== l.id)} />
                  ))}
                </LaneMachineGroup>
              ))}
            </ul>
            {lanesView.oldLanes > 0 && (
              <Btn kind="open" glyph="down" size="sm" variant="ghost" className="mt-2" onClick={() => setShowOld((v) => !v)} data-testid="workers-old-lanes-toggle">
                {showOld
                  ? `Hide ${lanesView.oldLanes} old lane${lanesView.oldLanes === 1 ? '' : 's'}`
                  : `Show ${lanesView.oldLanes} old lane${lanesView.oldLanes === 1 ? '' : 's'} (${lanesView.oldMachines} revoked machine${lanesView.oldMachines === 1 ? '' : 's'})`}
              </Btn>
            )}
          </>
        )}
      </Section>
    </div>
  )
}
