/**
 * FILE: apps/admin/src/lib/workers.ts
 * PURPOSE: Local workers (`mushi work --daemon`, ADR 0048) for the console:
 *          the read model of GET /v1/admin/work/lanes and the writes the
 *          Workers tab and "Send to my local worker" make. The server holds
 *          each lane's settings; the machine reads them at its next heartbeat
 *          (within a minute), so every change here is a value, never a command.
 */

import { apiFetch } from './supabase'
import { consoleDate } from './format'
import type { AccountRouting } from './whoPays'

export const LANES_PATH = '/v1/admin/work/lanes'
const KEY_PATH = '/v1/admin/work/key'

type LaneMode = 'fix' | 'followups' | 'conflicts' | 'audit' | 'skill'

/** What each mode does, as the Workers tab offers it (ADR 0048; P3: 0049, 0050, 0042 amendment). */
export const LANE_MODES: ReadonlyArray<{ value: LaneMode; label: string; hint: string }> = [
  { value: 'fix', label: 'Fix reports and review changes', hint: 'Takes its queue first, then the worst open reports, and opens a draft PR for each.' },
  { value: 'followups', label: 'Review changes only', hint: 'Fixes what the AI review asked for on PRs a local agent opened.' },
  { value: 'conflicts', label: 'Resolve merge conflicts', hint: "Merges the base branch into PRs of this clone's repository that wait in the merge queue. The agent may change only the conflicted files; anything else is refused." },
  { value: 'audit', label: 'Audit the code, screen by screen', hint: 'A model proposes bugs; the machine files only those its own check reproduces. A fix lane for the same app on this machine gets them.' },
  { value: 'skill', label: 'Run skill runs', hint: 'Takes only the rounds of skill runs started on /credits with this lane.' },
]

export interface LaneConfig {
  paused: boolean
  concurrency: number
  model: string | null
  mode: LaneMode
  stop_at: string | null
  drain: boolean
  prune_own: boolean
}

export interface HostGuards {
  max_agents: number
  min_free_mem_gb: number
  gh_floor: number
}

/**
 * The coding agent a machine's lanes run, from its heartbeat (`mushi work --agent`); a daemon
 * older than that field runs Cursor. A Claude Code worker read "Cursor account: not checked
 * yet" and offered a Cursor account switch (2026-11-20).
 */
export function workerAgentLabel(status: Record<string, unknown> | null | undefined): 'Claude Code' | 'Cursor' {
  return status?.agent === 'claude' ? 'Claude Code' : 'Cursor'
}

export interface WorkerHost {
  id: string
  hostname: string
  platform: string
  version: string | null
  online: boolean
  lastHeartbeatAt: string
  /** Numbers and words, plus `checks` (account, gh), `slots` and `waitWhy` from a CLI that sends them. */
  status: Record<string, unknown>
  guards: HostGuards
  revoked: boolean
  /** When its worker key stops working; null = no end date, or not known. */
  keyExpiresAt?: string | null
  mine: boolean
  /** The Cursor account its lanes may spend, set in the console: in full for its owner, masked otherwise. Null until set. */
  cursorAccount?: string | null
  /** The last "Switch account" (never its link here: readCursorSwitch, owner only). */
  cursorLogin?: CursorLoginView | null
  /** False for a machine whose Mushi CLI predates "Switch account". */
  canSwitchAccount?: boolean
  /** True when its Mushi CLI runs the coding agent each app asks for (ADR 0080); older ones run their default everywhere. */
  canLaneAgent?: boolean
  /** True when its Mushi CLI fixes several findings in one pull request (ADR 0111). */
  canFixTogether?: boolean
  /** Who pays (ADR 0109): the order, caps and stops its owner set for its Cursor accounts; null until set. Meters: status.accounts. */
  accountRouting?: AccountRouting | null
  /**
   * Code work without a sandbox (release 8): its owner's audited decision for a "sandbox": "off"
   * machine. Null (or absent, an older server) = not decided: "off" takes captures only.
   */
  unsandboxed?: { decision: 'allowed' | 'refused'; reason: string | null; decidedAt: string | null } | null
}

/** The coding agents a worker runs (ADR 0080). */
export type LaneAgent = 'claude' | 'cursor'

type CursorLoginState = 'requested' | 'waiting_for_runs' | 'link_ready' | 'signed_in' | 'wrong_account' | 'failed' | 'expired'

export interface CursorLoginView {
  requestId: string
  state: CursorLoginState
  account: string
  requestedAt: string
  at: string
  detail: string | null
  /** The Cursor approve link: only for the machine's owner, only while it is the step to take. */
  url?: string
}

export interface CursorSwitchStatus {
  account: string | null
  login: CursorLoginView | null
  online: boolean
  canSwitch: boolean
  /** Agents running on the machine now (a switch waits for them). */
  runs: number | null
  check: { result: string | null; ageSec: number | null; detail: string | null } | null
}

export interface WorkerLane {
  id: string
  hostId: string
  projectId: string
  projectName: string
  name: string
  config: LaneConfig
  /** Audit lanes: the model that may veto a reproduced finding; null = no veto pass. */
  reviewModel?: string | null
  /** The lowest severity the lane claims on its own (a queued report always goes), or queue_only; null = all. */
  minSeverity?: LaneTakes | null
  /** The coding agent set for this app on this machine (ADR 0080); null = the machine's default. */
  agent?: LaneAgent | null
  /** Why no coding agent opens this app's repo now (a finding a person must clean first); null = nothing holds it. */
  agentStop?: string | null
  /**
   * Whether the caller may change this lane's settings: the machine's owner, or an owner/admin of
   * the app. False for other members, who still queue reports. Absent from an older server: allowed.
   */
  canChange?: boolean
  /** owner/name of the lane's clone, as the machine reports it. */
  repo?: string | null
  /** Numbers and words, plus `runs` (RunTelemetry) from a CLI that sends them. */
  status: Record<string, unknown>
  lastSeenAt: string
  /** A conflict, audit or upkeep run holds no report (reportId null). */
  active: Array<{ claimId: string; kind?: ClaimKind; reportId: string | null; title: string; since: string; leaseUntil: string; fromQueue: boolean }>
  /** `openPr`: the open fix PR the report waits behind (the lane takes it once that PR closes unmerged). */
  queue: Array<{
    reportId: string
    title: string
    severity: string | null
    status: string | null
    source: string
    position: number
    openPr?: { number: number | null; url: string } | null
    /** Moved here with Move all: from which lane (its name, when still listed) and why. */
    movedFrom?: { lane: string | null; reason: string | null } | null
  }>
  recent: Array<{
    claimId: string
    kind?: ClaimKind
    reportId: string | null
    title: string
    outcome: string | null
    failureKind: 'infra' | 'code' | null
    prUrl: string | null
    detail: string | null
    claimedAt: string
    finishedAt: string | null
    autoRequeued: boolean
  }>
  counts7d: { runs: number; prs: number; merges?: number; filed?: number; gone?: number; noChange: number; timeouts: number; errors: number; infra: number }
}

type ClaimKind = 'fix' | 'conflict' | 'audit' | 'fresh_eyes' | 'capture' | 'upkeep'

export interface WorkLanesData {
  generatedAt: string
  projects: Array<{ id: string; name: string }>
  hosts: WorkerHost[]
  lanes: WorkerLane[]
  /** Worst first (the server's work-flags.ts); missing from a server that predates them. */
  flags?: WorkerFlag[]
  /** The caller's own worker keys that no live machine uses; missing from a server that predates them. */
  idleKeys?: WorkerIdleKey[]
}

/** A worker key minted and never installed, or left by a machine that was set up again or revoked. */
export interface WorkerIdleKey {
  id: string
  prefix: string | null
  label: string | null
  createdAt: string
  lastSeenAt: string | null
  expiresAt: string | null
}

/** Where a run is (ADR 0048 amendment 2026-10-28). */
export type RunStage = 'prepare' | 'agent' | 'commit' | 'push' | 'pr' | 'run'

/** A run in flight as its machine last reported it (lane.status.inflight). */
export interface RunTelemetry {
  runId: string
  kind: string
  reportId: string | null
  ageSec: number
  stage: RunStage
  stageSec: number
  model: string | null
  log: string[]
}

export type WorkerFlagAction =
  | { kind: 'stop_run'; label: string; claimId: string }
  | { kind: 'pause_lane'; label: string; laneId: string }
  | { kind: 'open_report'; label: string; reportId: string }
  | { kind: 'open_pr'; label: string; prUrl: string }
  | { kind: 'copy_command'; label: string; command: string }
  | { kind: 'recheck_account'; label: string; hostId: string }
  | { kind: 'switch_account'; label: string; hostId: string }
  | { kind: 'open_page'; label: string; to: string }

/** One problem with a local worker, in plain words, with the actions that fix it. */
export interface WorkerFlag {
  id: string
  kind: string
  severity: 'danger' | 'warn'
  hostId: string | null
  hostname: string | null
  laneId: string | null
  laneName: string | null
  projectId: string | null
  title: string
  cause: string
  sinceSec: number | null
  /** key_ending: when the key ends or ended (ISO). */
  endsAt?: string
  stage?: RunStage | null
  log?: string[]
  actions: WorkerFlagAction[]
}

/** A flag's title. An ending key's date is written in the reader's time zone: the server's title says it in UTC, for the CLI and MCP. */
export function flagTitle(flag: Pick<WorkerFlag, 'title' | 'severity' | 'hostname' | 'endsAt'>): string {
  if (!flag.endsAt || !flag.hostname) return flag.title
  const date = consoleDate(flag.endsAt, { time: true })
  return flag.severity === 'danger' ? `Access of ${flag.hostname} ended on ${date}` : `The worker key of ${flag.hostname} ends on ${date}`
}

/** The stage as a person says it. */
export const STAGE_LABEL: Record<RunStage, string> = {
  prepare: 'getting the repo ready',
  agent: 'coding agent at work',
  commit: "in the repo's commit hook",
  push: "in the repo's pre-push hook",
  pr: 'opening the pull request',
  run: 'running',
}

/** "under a minute", "12 min", "4 hours 20 min", "3 days": the server's durationText, in words. */
export function durationLabel(sec: number): string {
  if (sec < 60) return 'under a minute'
  const min = Math.round(sec / 60)
  if (min < 60) return `${min} min`
  const h = Math.floor(min / 60)
  // In words (owner's console audit, 2026-12-16): "3 hours", never the code "3 h".
  const hours = `${h} ${h === 1 ? 'hour' : 'hours'}`
  if (h < 48) return min % 60 && h < 10 ? `${hours} ${min % 60} min` : hours
  return `${Math.round(h / 24)} days`
}

/**
 * The runs a lane's machine reported in flight, with their durations brought
 * up to `now`. The server writes a busy lane only when a run's stage or log
 * changed, or every few minutes (INFLIGHT_LANE_REFRESH_MS, 2026-11-29), so the
 * stored `ageSec` / `stageSec` are as of `lastSeenAt`. Without `now` (or a
 * readable `lastSeenAt`) they are returned as stored.
 */
export function laneRuns(lane: Pick<WorkerLane, 'status'> & { lastSeenAt?: string }, now?: number): RunTelemetry[] {
  const runs = (lane.status as Record<string, unknown>).inflight
  if (!Array.isArray(runs)) return []
  const at = lane.lastSeenAt ? Date.parse(lane.lastSeenAt) : NaN
  const since = now != null && Number.isFinite(at) ? Math.max(0, Math.floor((now - at) / 1000)) : 0
  if (since === 0) return runs as RunTelemetry[]
  return (runs as RunTelemetry[]).map((r) => ({
    ...r,
    ageSec: typeof r.ageSec === 'number' ? r.ageSec + since : r.ageSec,
    stageSec: typeof r.stageSec === 'number' ? r.stageSec + since : r.stageSec,
  }))
}

/** The same model id rule as the server and the daemon: letters, digits and `._:-`. */
export const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/

/** A lane takes new reports: its machine is online, it is not paused or draining, before its stop date, fixing reports. */
export function laneTaking(lane: WorkerLane, host: WorkerHost | undefined, now: number = Date.now()): boolean {
  const c = lane.config
  if (!host || !host.online || host.revoked) return false
  if (c.paused || c.drain || c.mode !== 'fix' || laneCapturesOnly(lane)) return false
  return !(c.stop_at && Date.parse(c.stop_at) <= now)
}

/** What a lane does now. */
export type LaneNow = 'taking' | 'paused' | 'offline'

export function laneNow(lane: WorkerLane, host: WorkerHost | undefined): LaneNow {
  return laneTaking(lane, host) ? 'taking' : host?.online ? 'paused' : 'offline'
}

/** The lanes that run a coding model. A "Captures only" lane spends no credits, so Spend credits does not count it. */
export function codingLanes(lanes: readonly WorkerLane[]): WorkerLane[] {
  return lanes.filter((l) => !laneCapturesOnly(l))
}

/**
 * The lanes this user can send reports to for one app: on their own,
 * unrevoked machines, in a mode that takes reports from its queue. A bug
 * report goes to a `fix` lane; a skill run may also use a `skill` lane.
 */
export function myLanesFor(data: WorkLanesData | null | undefined, projectId: string, modes: readonly LaneMode[] = ['fix']): WorkerLane[] {
  if (!data || !Array.isArray(data.lanes) || !Array.isArray(data.hosts)) return []
  const mine = new Set(data.hosts.filter((h) => h.mine && !h.revoked).map((h) => h.id))
  // A "Captures only" lane takes no report, so it is never offered as a place to send one.
  return data.lanes.filter((l) => l.projectId === projectId && mine.has(l.hostId) && modes.includes(l.config.mode) && !laneCapturesOnly(l))
}

/**
 * Every fix lane of one app on a machine that is not revoked, whoever's machine it is (2026-12-10):
 * where a team member with no lane of their own sends "Fix selected together", as the server's
 * fix-together.ts appFixLanes chooses. Sorted by name, as the server picks.
 */
export function appFixLanesFor(data: WorkLanesData | null | undefined, projectId: string): WorkerLane[] {
  if (!data || !Array.isArray(data.lanes) || !Array.isArray(data.hosts)) return []
  const live = new Set(data.hosts.filter((h) => !h.revoked).map((h) => h.id))
  return data.lanes
    .filter((l) => l.projectId === projectId && live.has(l.hostId) && l.config.mode === 'fix' && !laneCapturesOnly(l))
    .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
}

/** The 7-day line under a lane's name, in the words of what its mode does. */
export function laneCountsLine(lane: Pick<WorkerLane, 'config' | 'counts7d'>): string {
  const n = lane.counts7d
  const errors = `${n.timeouts} timed out, ${n.errors} errors${n.infra > 0 ? ` (${n.infra} the machine's fault)` : ''}`
  if (lane.config.mode === 'conflicts') return `${n.runs} conflicts tried, ${n.merges ?? 0} merged in, ${errors} in 7 days`
  if (lane.config.mode === 'audit') return `${n.runs} screens read, ${n.filed ?? 0} with findings filed, ${errors} in 7 days`
  // Reports found already fixed cost no agent run: say how many the lane saved.
  return `${n.runs} runs, ${n.prs} PRs${n.gone ? `, ${n.gone} already fixed (no agent run)` : ''}, ${errors} in 7 days`
}

/** One sentence on how the workers stand, and the three numbers that matter. */
export function workersSummary(data: WorkLanesData, now: number = Date.now()) {
  const hosts = new Map(data.hosts.map((h) => [h.id, h]))
  const online = data.hosts.filter((h) => h.online && !h.revoked).length
  const taking = data.lanes.filter((l) => !l.agentStop && laneTaking(l, hosts.get(l.hostId), now)).length
  // Each report once: a report queued on two lanes is one report waiting (the status said 119
  // beside a lane's "Queue (117)", round-2 review 2026-11-18).
  const queued = new Set(data.lanes.flatMap((l) => l.queue.map((q) => q.reportId))).size
  // A revoked machine's lanes never run again and are folded away (old lanes): its queue is not
  // "waiting for a machine to come back" (2026-12-04: the sentence pointed at hidden cards).
  const offlineWithQueue = data.lanes.filter((l) => l.queue.length > 0 && !hosts.get(l.hostId)?.online && !hosts.get(l.hostId)?.revoked).length
  let tone: 'ok' | 'warn' | 'neutral' = 'neutral'
  let sentence: string
  if (data.hosts.length === 0) sentence = 'No local worker is set up yet.'
  else if (offlineWithQueue > 0) {
    tone = 'warn'
    sentence = `${offlineWithQueue} lane${offlineWithQueue === 1 ? ' has' : 's have'} reports waiting, but ${offlineWithQueue === 1 ? 'its machine is' : 'their machines are'} offline.`
  } else if (online === 0) {
    tone = 'warn'
    sentence = 'Every worker is offline: nothing is being fixed on your machines.'
  } else {
    tone = 'ok'
    sentence = `${online} worker${online === 1 ? '' : 's'} online; ${taking} lane${taking === 1 ? '' : 's'} taking reports.`
  }
  return { sentence, tone, online, taking, queued }
}

/**
 * The usage pool a model bills on a Cursor account, or null when unknown (never a guess). From
 * Cursor's own usage API (GetCurrentPeriodUsage `autoBucketModels`, read 2026-12-03): Composer,
 * Vega, Grok and cursor-* models and Cursor's default (Auto) bill "Cursor models"; Claude, GPT
 * and Gemini bill "Other models". Claude Code spends the Claude plan it is signed in to.
 */
export function modelPool(agent: LaneAgent, model: string | null): string | null {
  if (agent === 'claude') return 'Claude plan'
  const m = (model ?? '').toLowerCase()
  if (!m || m === 'auto' || m === 'default' || /^(composer|vega|grok|cursor-)/.test(m)) return 'Cursor pool'
  if (/^(claude|opus|sonnet|haiku|gpt|o\d|gemini)/.test(m)) return 'Other models pool'
  return null
}

/** One machine and its lanes, for the Workers tab's lane list. */
export interface LaneGroup {
  host: WorkerHost | undefined
  /** The machine's name, with a short id when two shown machines share it. */
  label: string
  lanes: WorkerLane[]
}

/**
 * The machine's name as a person tells it apart: two live workers both named "overseas-ci" read
 * "overseas-ci (id 2818ae7d)" and "overseas-ci (id 48b0602e)" (2026-12-04).
 */
export function hostLabel(host: Pick<WorkerHost, 'id' | 'hostname'> | undefined, shown: ReadonlyArray<Pick<WorkerHost, 'id' | 'hostname'>>): string {
  if (!host) return 'an unknown machine'
  const twin = shown.some((h) => h.id !== host.id && h.hostname === host.hostname)
  return twin ? `${host.hostname} (id ${host.id.slice(0, 8)})` : host.hostname
}

/**
 * Lanes grouped by machine: online machines first, then offline, by name. A revoked machine's
 * lanes are "old" and left out unless `showOld`: three "mushi-mushi" cards (one live, two on
 * revoked machines) sat side by side, and an old one said its stop date passed with a model the
 * live lane no longer ran (2026-12-04).
 */
export function groupLanesByMachine(data: Pick<WorkLanesData, 'hosts' | 'lanes'>, showOld: boolean): { groups: LaneGroup[]; oldLanes: number; oldMachines: number } {
  const hosts = new Map(data.hosts.map((h) => [h.id, h]))
  const isOld = (hostId: string) => !!hosts.get(hostId)?.revoked
  const oldLanes = data.lanes.filter((l) => isOld(l.hostId))
  const shownLanes = showOld ? data.lanes : data.lanes.filter((l) => !isOld(l.hostId))
  const byHost = new Map<string, WorkerLane[]>()
  for (const l of shownLanes) byHost.set(l.hostId, [...(byHost.get(l.hostId) ?? []), l])
  const rank = (h: WorkerHost | undefined) => (!h || h.revoked ? 2 : h.online ? 0 : 1)
  const ids = [...byHost.keys()].sort((a, b) => rank(hosts.get(a)) - rank(hosts.get(b)) || (hosts.get(a)?.hostname ?? '').localeCompare(hosts.get(b)?.hostname ?? '') || a.localeCompare(b))
  const shownHosts = ids.map((id) => hosts.get(id)).filter((h): h is WorkerHost => !!h)
  return {
    groups: ids.map((id) => ({ host: hosts.get(id), label: hostLabel(hosts.get(id), shownHosts), lanes: byHost.get(id)! })),
    oldLanes: oldLanes.length,
    oldMachines: new Set(oldLanes.map((l) => l.hostId)).size,
  }
}

/** What "Pause all lanes" / "Resume all lanes" did (POST /v1/admin/work/hosts/:id/lanes). */
export interface HostLanesResult {
  hostname: string
  paused: boolean
  changed: Array<{ id: string; name: string }>
  unchanged: Array<{ id: string; name: string }>
  skipped: Array<{ id: string; name: string; reason: string }>
  draining: Array<{ id: string; name: string }>
}

/** The result in plain words: one headline, then each lane left as it was and why. */
export function hostLanesResultLines(r: HostLanesResult): { ok: boolean; headline: string; skipped: string[] } {
  const verb = r.paused ? 'Paused' : 'Resumed'
  const names = (xs: ReadonlyArray<{ name: string }>) => xs.map((x) => x.name).join(', ')
  const parts: string[] = []
  if (r.changed.length) parts.push(`${verb} ${r.changed.length} lane${r.changed.length === 1 ? '' : 's'} on ${r.hostname}: ${names(r.changed)}. The machine picks it up within a minute.`)
  else parts.push(`No lane on ${r.hostname} was ${r.paused ? 'paused' : 'resumed'}.`)
  if (r.unchanged.length) parts.push(`${r.unchanged.length} ${r.unchanged.length === 1 ? 'was' : 'were'} already ${r.paused ? 'paused' : 'taking reports'}.`)
  if (r.draining.length) parts.push(`Still set to drain, so ${r.draining.length === 1 ? 'it takes' : 'they take'} nothing new: ${names(r.draining)}.`)
  return { ok: r.skipped.length === 0, headline: parts.join(' '), skipped: r.skipped.map((x) => `${x.name}: ${x.reason}`) }
}

/** Pause or resume every lane of one machine in one request (audited per lane on the server). */
export async function setHostLanesPaused(hostId: string, paused: boolean): Promise<{ ok: true; result: HostLanesResult } | { ok: false; message: string }> {
  const res = await apiFetch<HostLanesResult>(`/v1/admin/work/hosts/${encodeURIComponent(hostId)}/lanes`, {
    method: 'POST',
    scope: 'enumeration',
    body: JSON.stringify({ paused }),
  })
  if (!res.ok || !res.data) return { ok: false, message: res.error?.message ?? 'The request failed. Nothing was changed.' }
  const d = res.data
  const list = <T,>(xs: T[] | undefined) => (Array.isArray(xs) ? xs : [])
  return { ok: true, result: { hostname: d.hostname ?? 'the machine', paused, changed: list(d.changed), unchanged: list(d.unchanged), skipped: list(d.skipped), draining: list(d.draining) } }
}

/** "3 min", "2 h": since a time, for heartbeats and runs. */
/**
 * When a waiting queue starts, said on the lane (2026-12-05: a lane whose row last changed 15 min
 * ago read as dead while its machine checked in every minute). A lane that is taking reports and
 * runs nothing asks for work at its next check: the server wakes it for a report queued in the
 * last 20 minutes, and an idle lane checks at least every 15 minutes. Null when nothing waits or
 * the lane is not taking reports, or its repo needs a person first (its own notice says why).
 * An upkeep job can take most of an hour, so a queue behind one says that it waits for it.
 */
export function queueStartLine(lane: WorkerLane, host: WorkerHost | undefined, now: number = Date.now()): string | null {
  if (!host || lane.agentStop || lane.queue.length === 0 || !laneTaking(lane, host, now)) return null
  const upkeep = lane.active.find((a) => a.kind === 'upkeep')
  if (upkeep && lane.active.length >= lane.config.concurrency) return `This lane is doing an upkeep job, started ${sinceLabel(upkeep.since, now)}. It takes the first one when that job ends.`
  if (lane.active.some((a) => a !== upkeep)) return null
  return `It takes the first one at its next check, within about a minute of queueing (at least every 15 minutes). The machine last checked in ${sinceLabel(host.lastHeartbeatAt, now)}.`
}

export function sinceLabel(iso: string | null, now: number = Date.now()): string {
  if (!iso) return 'never'
  const m = Math.max(0, Math.round((now - Date.parse(iso)) / 60_000))
  if (m < 60) return `${m} min ago`
  const h = Math.round(m / 60)
  return h < 48 ? `${h} ${h === 1 ? 'hour' : 'hours'} ago` : `${Math.round(h / 24)} days ago`
}

export const OUTCOME_LABEL: Record<string, string> = {
  pr_opened: 'Opened a PR',
  no_change: 'No change',
  verdict: 'Agent verdict',
  timeout: 'Timed out',
  skipped: 'Skipped',
  stopped: 'Stopped',
  failed: 'Failed',
  lease_expired: 'Worker went quiet',
  pushed: 'Merged the base in',
  refused: 'Refused by its checks',
  filed: 'Filed findings',
  gone: 'Already fixed: closed without an agent run',
}

export interface WriteResult {
  ok: boolean
  message: string
}

const fail = (res: { error?: { message?: string } | null }) => ({ ok: false, message: res.error?.message ?? 'The request failed.' })

/** What the console may change on a lane: the closed settings, plus an audit lane's veto model. */
export type LaneSettings = Partial<LaneConfig> & { review_model?: string | null; min_severity?: LaneTakes | null; agent?: LaneAgent | null }

/** A fix lane's floor (work_lanes.min_severity), worst first. */
type MinSeverity = 'critical' | 'high' | 'medium'
/**
 * A fix lane's "Takes" (work_lanes.min_severity): a floor, or `queue_only`: only the reports
 * someone queued for it, never a new one (2026-12-04: "Critical only" still took a fresh
 * critical test report). The server's claim route enforces it.
 */
export type LaneTakes = MinSeverity | 'queue_only' | 'captures_only'
export const MIN_SEVERITY_OPTIONS: ReadonlyArray<{ value: LaneTakes | ''; label: string }> = [
  { value: '', label: 'Every severity' },
  { value: 'medium', label: 'Medium and worse' },
  { value: 'high', label: 'High and worse' },
  { value: 'critical', label: 'Critical only' },
  { value: 'queue_only', label: 'Queue only (nothing new)' },
  { value: 'captures_only', label: 'Captures only (no code)' },
]

/**
 * Takes "Captures only": the lane runs Screens captures and first-time user tests, never code
 * work, and takes no report (2026-12-04: a capture machine with no sandbox). The server's claim
 * route, queue routes and the work_claims trigger enforce it.
 */
export function laneCapturesOnly(lane: Pick<WorkerLane, 'minSeverity'>): boolean {
  return lane.minSeverity === 'captures_only'
}

/** Change one lane setting (only the verbs that changed). */
export async function patchLane(laneId: string, patch: LaneSettings): Promise<WriteResult> {
  const res = await apiFetch<{ id: string; config: LaneConfig }>(`/v1/admin/work/lanes/${encodeURIComponent(laneId)}`, {
    method: 'PATCH',
    scope: 'enumeration',
    body: JSON.stringify(patch),
  })
  return res.ok ? { ok: true, message: 'Saved. The worker picks it up within a minute.' } : fail(res)
}

/** Replace a lane's queue with this order, or append reports to its end. */
const REPORT_ID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi

/** Report ids in pasted text (one per line, a queue file, a list of links), in order, each once. */
export function reportIdsIn(text: string): string[] {
  return [...new Set((text.match(REPORT_ID_RE) ?? []).map((id) => id.toLowerCase()))]
}

/** Where added reports go: `top` = fixed next (an already-queued one moves up), `end` = after the rest. */
export type QueueAdd = 'top' | 'end'
/** One queued report's move (POST …/queue/move). */
export type QueueMove = 'top' | 'up' | 'down' | 'bottom' | 'remove'
/** Report ids one queue request may carry (the server's QUEUE_REQUEST_MAX). */
export const QUEUE_REQUEST_MAX = 50

const reportsWord = (n: number) => (n === 1 ? 'the report' : `${n} reports`)

/** Plain words for what an add did, from the server's counts (added, moved, skipped as already closed). */
function queueAddMessage(add: QueueAdd, counts: { added?: number; moved?: number; skippedClosed?: number; heldOpenPr?: number }): string {
  const added = counts.added ?? 0
  const moved = counts.moved ?? 0
  const parts: string[] = []
  if (added) parts.push(add === 'top' ? `Put ${reportsWord(added)} at the top of the queue.` : `Added ${reportsWord(added)} to the end of the queue.`)
  if (moved) parts.push(add === 'top' ? `Moved ${moved === 1 ? 'one already queued' : `${moved} already queued`} to the top.` : `${moved === 1 ? 'One was' : `${moved} were`} already queued.`)
  if (counts.skippedClosed) parts.push(`Skipped ${counts.skippedClosed} already fixed or dismissed.`)
  if (counts.heldOpenPr) parts.push(`${counts.heldOpenPr === 1 ? 'One already has' : `${counts.heldOpenPr} already have`} an open fix PR, so ${counts.heldOpenPr === 1 ? 'it waits' : 'they wait'} until that PR is merged or closed.`)
  return parts.join(' ') || 'Nothing changed.'
}

/** Add reports to a lane's queue (`add`), or replace the whole queue with this list (no `add`). */
export async function putQueue(laneId: string, reportIds: string[], add?: QueueAdd): Promise<WriteResult> {
  const res = await apiFetch<{ laneId: string; reportIds: string[]; added?: number; moved?: number; skippedClosed?: number; heldOpenPr?: number }>(`/v1/admin/work/lanes/${encodeURIComponent(laneId)}/queue`, {
    method: 'PUT',
    scope: 'enumeration',
    body: JSON.stringify(add === 'top' ? { reportIds, front: true } : add === 'end' ? { reportIds, append: true } : { reportIds }),
  })
  if (!res.ok) return fail(res)
  return { ok: true, message: add ? queueAddMessage(add, res.data ?? {}) : 'Queue saved.' }
}

/** Why a queue was moved, in words for its rows on the new lane. */
export const MOVED_REASON_WORDS: Readonly<Record<string, string>> = {
  machine_revoked: 'its machine was revoked',
  captures_only: 'that lane takes captures only',
  by_hand: '',
}

/**
 * Move every report queued on one lane to the end of another lane of the same app: a revoked
 * machine's lane or a "Captures only" lane never runs its queue (2026-12-04: reports sat on dead
 * lanes and could only be re-added by id). The server checks both lanes, keeps where each report
 * came from and why, writes one audit row, and empties the source only after the target has them.
 */
export async function moveWholeQueue(from: Pick<WorkerLane, 'id' | 'queue'>, to: Pick<WorkerLane, 'id' | 'name'>): Promise<WriteResult> {
  if (from.queue.length === 0) return { ok: true, message: 'Nothing to move.' }
  const res = await apiFetch<{ moved: number; alreadyThere: number }>(`/v1/admin/work/lanes/${encodeURIComponent(from.id)}/queue/move-all`, {
    method: 'POST',
    scope: 'enumeration',
    body: JSON.stringify({ toLaneId: to.id }),
  })
  if (!res.ok) return fail(res)
  const moved = res.data?.moved ?? 0
  const there = res.data?.alreadyThere ?? 0
  if (moved === 0) return { ok: true, message: 'Nothing was waiting here any more.' }
  return {
    ok: true,
    message: `Moved ${reportsWord(moved)} to ${to.name}. ${moved === 1 ? 'It waits' : 'They wait'} at the end of its queue${there ? ` (${there} ${there === 1 ? 'was' : 'were'} already there)` : ''}.`,
  }
}

/** Move one queued report, or take it out. Writes one or two rows, so it works on a queue of any length. */
export async function moveQueueItem(laneId: string, reportId: string, to: QueueMove): Promise<WriteResult> {
  const res = await apiFetch<{ laneId: string; reportIds: string[] }>(`/v1/admin/work/lanes/${encodeURIComponent(laneId)}/queue/move`, {
    method: 'POST',
    scope: 'enumeration',
    body: JSON.stringify({ reportId, to }),
  })
  if (!res.ok) return fail(res)
  return { ok: true, message: to === 'remove' ? 'Removed from the queue.' : to === 'top' ? 'Moved to the top: the lane takes it next.' : 'Queue saved.' }
}

export async function patchHostGuards(hostId: string, guards: Partial<HostGuards>): Promise<WriteResult> {
  const res = await apiFetch<{ id: string; guards: HostGuards }>(`/v1/admin/work/hosts/${encodeURIComponent(hostId)}`, {
    method: 'PATCH',
    scope: 'enumeration',
    body: JSON.stringify(guards),
  })
  return res.ok ? { ok: true, message: 'Saved. The worker picks it up within a minute.' } : fail(res)
}

/**
 * Allow or refuse code work without a sandbox on a "sandbox": "off" machine (release 8): its owner,
 * an owner or admin of every app it serves; the reason goes to the audit log server-side.
 */
export async function setHostUnsandboxed(hostId: string, allow: boolean, reason: string): Promise<WriteResult> {
  const res = await apiFetch<{ id: string; mayRunCode: boolean }>(`/v1/admin/work/hosts/${encodeURIComponent(hostId)}/unsandboxed`, {
    method: 'POST',
    scope: 'enumeration',
    body: JSON.stringify({ allow, reason }),
  })
  if (!res.ok) return fail(res)
  return {
    ok: true,
    message: allow
      ? 'Allowed. Its lanes take code work again at the next heartbeat, within a minute.'
      : 'Saved. This machine takes captures only until its sandbox is on.',
  }
}

/** Save who pays on a machine (ADR 0109): its owner only, from a console session; audited server-side. */
export async function putAccountRouting(hostId: string, routing: AccountRouting, reason?: string): Promise<WriteResult> {
  const res = await apiFetch<{ message: string }>(`/v1/admin/work/hosts/${encodeURIComponent(hostId)}/accounts`, {
    method: 'PUT',
    scope: 'enumeration',
    body: JSON.stringify({ routing, ...(reason ? { reason } : {}) }),
  })
  return res.ok ? { ok: true, message: res.data?.message ?? 'Saved. The worker uses it for its next runs, within a minute.' } : fail(res)
}

export async function revokeHost(hostId: string): Promise<WriteResult> {
  const res = await apiFetch<{ id: string; revoked: boolean }>(`/v1/admin/work/hosts/${encodeURIComponent(hostId)}`, { method: 'DELETE', scope: 'enumeration' })
  return res.ok ? { ok: true, message: 'Revoked. The worker stops at its next heartbeat.' } : fail(res)
}

/** Revoke a worker key no machine uses (an account key: its owner only, audited server-side). */
export async function revokeWorkerKey(keyId: string): Promise<WriteResult> {
  const res = await apiFetch<{ revoked: number }>(`/v1/admin/mcp/account-keys/${encodeURIComponent(keyId)}`, { method: 'DELETE', scope: 'enumeration' })
  return res.ok ? { ok: true, message: 'Revoked. Nothing can use that key any more.' } : fail(res)
}

/** "Stop this run": the claim ends now; the machine stops the agent at its next heartbeat. */
export async function stopRun(claimId: string): Promise<WriteResult> {
  const res = await apiFetch<{ id: string; message: string }>(`/v1/admin/work/claims/${encodeURIComponent(claimId)}/stop`, { method: 'POST', scope: 'enumeration', body: '{}' })
  return res.ok ? { ok: true, message: res.data?.message ?? 'Stopped.' } : fail(res)
}

/** "Re-check the account": the machine runs cursor-agent status again within a minute or two. */
export async function recheckAccount(hostId: string): Promise<WriteResult> {
  const res = await apiFetch<{ id: string; message: string }>(`/v1/admin/work/hosts/${encodeURIComponent(hostId)}/recheck`, { method: 'POST', scope: 'enumeration', body: '{}' })
  return res.ok ? { ok: true, message: res.data?.message ?? 'Asked.' } : fail(res)
}

/** "Switch account": the account the machine's lanes may spend, and a sign-in the machine starts within a minute. */
export async function switchCursorAccount(hostId: string, account: string, restart = false): Promise<WriteResult & { code?: string; login?: CursorLoginView | null }> {
  const res = await apiFetch<{ login: CursorLoginView | null; message: string }>(`/v1/admin/work/hosts/${encodeURIComponent(hostId)}/cursor-account`, {
    method: 'POST',
    scope: 'enumeration',
    body: JSON.stringify({ account, restart }),
  })
  return res.ok ? { ok: true, message: res.data?.message ?? 'Asked.', login: res.data?.login ?? null } : { ...fail(res), code: res.error?.code }
}

/** Where the switch stands, with the approve link while that is the step (the machine's owner only). */
export async function readCursorSwitch(hostId: string): Promise<{ ok: true; data: CursorSwitchStatus } | { ok: false; message: string }> {
  const res = await apiFetch<CursorSwitchStatus>(`/v1/admin/work/hosts/${encodeURIComponent(hostId)}/cursor-login`, { scope: 'enumeration' })
  return res.ok && res.data ? { ok: true, data: res.data } : { ok: false, message: res.error?.message ?? 'Could not read the switch.' }
}

/** The lifetimes a worker key may be given (the server's WORKER_KEY_EXPIRY_DAYS); null = until it is revoked. */
export const WORKER_KEY_LIFETIMES: ReadonlyArray<{ days: number | null; label: string }> = [
  { days: 1, label: '1 day' },
  { days: 7, label: '7 days' },
  { days: 30, label: '30 days' },
  { days: 90, label: '90 days' },
  { days: null, label: 'Never (until revoked)' },
]

/** A worker key (worker:run) for these apps; the key comes back once. `expiresInDays` null = no expiry. */
export async function createWorkerKey(
  projectIds: string[],
  label: string,
  expiresInDays: number | null = null,
): Promise<{ ok: true; key: string; expiresAt: string | null } | { ok: false; message: string }> {
  const res = await apiFetch<{ key: string; expiresAt?: string | null }>(KEY_PATH, {
    method: 'POST',
    scope: 'enumeration',
    body: JSON.stringify({ projectIds, label, ...(expiresInDays != null ? { expiresInDays } : {}) }),
  })
  if (!res.ok || !res.data?.key) return { ok: false, message: res.error?.message ?? 'The key was not created.' }
  return { ok: true, key: res.data.key, expiresAt: res.data.expiresAt ?? null }
}
