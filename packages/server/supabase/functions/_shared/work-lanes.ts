/**
 * FILE: packages/server/supabase/functions/_shared/work-lanes.ts
 * PURPOSE: Local workers (ADR 0048), the parts with no I/O: what a heartbeat
 *          may say, the closed set of lane settings the server answers with,
 *          which reports a lane may claim and in what order, and the claim
 *          race. Used by api/routes/work.ts; vitest imports it directly.
 *
 *          Control is pull-only. The daemon on the user's machine asks every
 *          60 s; the reply carries only these values per lane: paused,
 *          concurrency, model, mode, stop_at, drain, prune_own, and per host
 *          the guard numbers (max agents, free-memory floor, GitHub
 *          rate-limit floor). No command, no path, no free text: a parser on
 *          each side refuses anything else.
 */

import { cleanHostTelemetry, cleanLaneTelemetry } from './work-telemetry.ts'
import { parseCursorLoginReport, type CursorLoginReport } from './cursor-login.ts'

/**
 * What a lane does (ADR 0048; P3 modes: ADR 0049 conflicts, ADR 0050 audit,
 * ADR 0042 amendment skill). An older daemon refuses a mode it does not know
 * and leaves that lane idle.
 */
export const LANE_MODES = ['fix', 'followups', 'conflicts', 'audit', 'skill'] as const
export type LaneMode = (typeof LANE_MODES)[number]

/** The verbs a heartbeat answers with, per lane. Nothing else ever leaves the server for a lane. */
export const LANE_VERBS = ['paused', 'concurrency', 'model', 'mode', 'stop_at', 'drain', 'prune_own'] as const
export type LaneVerb = (typeof LANE_VERBS)[number]

export interface LaneConfig {
  paused: boolean
  concurrency: number
  /** The agent's model id (`cursor-agent --model`); null = the agent's default. */
  model: string | null
  mode: LaneMode
  /** ISO time after which the lane claims nothing (credits that end, ADR 0028). */
  stop_at: string | null
  /** Finish what runs, claim nothing new. */
  drain: boolean
  /** Remove the worker's own merged or closed worktrees and branches (P4: accepted, not acted on yet). */
  prune_own: boolean
}

export const LANE_CONCURRENCY_MAX = 4
/** A model id: letters, digits and `._:-`, as Cursor and Anthropic spell them. Never a flag or a path. */
export const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/
export const LANE_NAME_RE = /^[a-z0-9][a-z0-9._-]{0,39}$/
const HOST_ID_RE = /^[0-9a-f]{64}$/
/** A machine's id as its worker sends it (work_hosts.host_id: 64 hex characters), never work_hosts.id. */
export const isHostIdHash = (v: unknown): v is string => typeof v === 'string' && HOST_ID_RE.test(v)
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export type Parsed<T> = { ok: true; value: T } | { ok: false; message: string }

/**
 * Parse lane settings. Every key must be one of LANE_VERBS with its type;
 * anything else is refused, never dropped. `partial` (a console PATCH)
 * accepts a subset; otherwise (the heartbeat answer) all seven are required.
 */
export function parseLaneVerbs(raw: unknown, opts: { partial: true }): Parsed<Partial<LaneConfig>>
export function parseLaneVerbs(raw: unknown, opts?: { partial?: false }): Parsed<LaneConfig>
export function parseLaneVerbs(raw: unknown, opts: { partial?: boolean } = {}): Parsed<Partial<LaneConfig>> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, message: 'Lane settings must be an object.' }
  const out: Partial<LaneConfig> = {}
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    switch (key as LaneVerb) {
      case 'paused':
      case 'drain':
      case 'prune_own':
        if (typeof value !== 'boolean') return { ok: false, message: `${key} must be true or false.` }
        out[key as 'paused' | 'drain' | 'prune_own'] = value
        break
      case 'concurrency':
        if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > LANE_CONCURRENCY_MAX) {
          return { ok: false, message: `concurrency must be a whole number from 1 to ${LANE_CONCURRENCY_MAX}.` }
        }
        out.concurrency = value
        break
      case 'model':
        if (value !== null && (typeof value !== 'string' || !MODEL_RE.test(value))) {
          return { ok: false, message: 'model must be a model id (letters, digits, ".", "_", ":", "-") or null for the default.' }
        }
        out.model = value as string | null
        break
      case 'mode':
        if (typeof value !== 'string' || !(LANE_MODES as readonly string[]).includes(value)) {
          return { ok: false, message: `mode must be one of ${LANE_MODES.join(', ')}.` }
        }
        out.mode = value as LaneMode
        break
      case 'stop_at':
        if (value !== null && (typeof value !== 'string' || !Number.isFinite(Date.parse(value)))) {
          return { ok: false, message: 'stop_at must be an ISO date and time, or null.' }
        }
        out.stop_at = value === null ? null : new Date(value as string).toISOString()
        break
      default:
        return { ok: false, message: `Unknown lane setting "${key.slice(0, 40)}". Allowed: ${LANE_VERBS.join(', ')}.` }
    }
  }
  if (!opts.partial) {
    const missing = LANE_VERBS.filter((v) => !(v in out))
    if (missing.length) return { ok: false, message: `Lane settings are missing ${missing.join(', ')}.` }
  }
  if (opts.partial && Object.keys(out).length === 0) return { ok: false, message: `Send at least one of ${LANE_VERBS.join(', ')}.` }
  return { ok: true, value: out }
}

/** A work_lanes row → the closed answer for that lane. */
export function laneConfigFromRow(row: {
  paused: boolean
  concurrency: number
  model: string | null
  mode: string
  stop_at: string | null
  drain: boolean
  prune_own: boolean
}): LaneConfig {
  return {
    paused: row.paused,
    concurrency: row.concurrency,
    model: row.model,
    mode: (LANE_MODES as readonly string[]).includes(row.mode) ? (row.mode as LaneMode) : 'fix',
    stop_at: row.stop_at ? new Date(row.stop_at).toISOString() : null,
    drain: row.drain,
    prune_own: row.prune_own,
  }
}

/**
 * What the console may change on a lane: the seven verbs, plus `review_model`
 * (an audit lane's optional veto model, ADR 0050). `review_model` is not a
 * heartbeat verb: it travels in the audit claim, so a daemon that predates it
 * never sees an unknown key. `min_severity` (the drain floor) is server-only
 * the same way: the claim route applies it.
 */
export type LaneSettings = Partial<LaneConfig> & { review_model?: string | null; min_severity?: LaneTakes | null; agent?: LaneAgent | null }

/**
 * The coding agent a lane runs (work_lanes.agent, ADR 0080); null = the
 * machine's own default. Not a heartbeat verb: the heartbeat sends it beside a
 * lane's settings and the claim carries it, so a daemon that predates it never
 * sees an unknown setting.
 */
export const LANE_AGENTS = ['claude', 'cursor'] as const
export type LaneAgent = (typeof LANE_AGENTS)[number]

/**
 * A lane's drain floor (work_lanes.min_severity): the lowest severity it
 * claims from the ranked list. Server-only like review_model, so an older
 * daemon never sees it. null = every severity.
 */
export const MIN_SEVERITIES = ['critical', 'high', 'medium'] as const
export type MinSeverity = (typeof MIN_SEVERITIES)[number]

/**
 * A fix lane's "Takes" setting, stored in work_lanes.min_severity (migration
 * 20261204430000): a severity floor, or `queue_only`: the lane takes only
 * reports someone queued for it and never a fresh one, whatever its severity
 * (2026-12-04: "Critical only" still took a fresh critical test report).
 */
const QUEUE_ONLY = 'queue_only' as const
/**
 * `captures_only` (migration 20261204720000): the lane runs Screens captures
 * and first-time user tests, and never code work: no fix, conflict or audit
 * claim, and no report may be queued for it. For a machine that drives an
 * emulator but has no sandbox (2026-12-04: the capture worker needed the
 * app-wide "Pause: Coding agents" as its only guard).
 */
const CAPTURES_ONLY = 'captures_only' as const
const LANE_TAKES = [...MIN_SEVERITIES, QUEUE_ONLY, CAPTURES_ONLY] as const
type LaneTakes = (typeof LANE_TAKES)[number]

/** True when the lane takes only its queue: the claim reads no ranked report at all. */
export function takesQueueOnly(minSeverity: string | null | undefined): boolean {
  return minSeverity === QUEUE_ONLY
}

/** True when the lane takes captures and first-time user tests only: never code work, never a queued report. */
export function takesCapturesOnly(minSeverity: string | null | undefined): boolean {
  return minSeverity === CAPTURES_ONLY
}

/**
 * Who may queue reports on a lane, whoever's machine runs it: a caller who reaches the lane's app
 * in a changing request (so never an off-team guest, review r5) and is not a viewer. One rule for
 * the Workers queue (work.ts writableLane) and Fix selected together on a teammate's lane
 * (fix-together.ts). Changing how a lane runs is narrower: work.ts mayControlLane.
 */
export function mayQueueOnAppLanes(access: { allowed: boolean; role?: string | null }): boolean {
  return access.allowed && access.role !== 'viewer'
}

/**
 * The sandbox state a machine's last heartbeat reported (status.sandbox.state, ADR 0087), or null
 * when it reported none (an older CLI) or a word this server does not know.
 */
function hostSandboxState(status: unknown): 'bwrap' | 'off' | 'none' | null {
  if (!status || typeof status !== 'object' || Array.isArray(status)) return null
  const sandbox = (status as Record<string, unknown>).sandbox
  const state = sandbox && typeof sandbox === 'object' ? (sandbox as Record<string, unknown>).state : undefined
  return state === 'bwrap' || state === 'off' || state === 'none' ? state : null
}

/**
 * True when the machine's last heartbeat says its coding agents really run in the bubblewrap
 * sandbox. Only for what needs the sandbox itself (a branch capture serves code in it); whether a
 * machine may run code at all is hostMayRunCode.
 */
export function hostRunsSandboxed(status: unknown): boolean {
  return hostSandboxState(status) === 'bwrap'
}

/**
 * THE rule for whether a machine may run coding agents: its heartbeat reports a known sandbox
 * state that runs agents. "bwrap" runs them in the sandbox. "off" is the worker config's explicit
 * `"sandbox": "off"`: from release 8 it runs code only when the machine's owner allowed that on the
 * Workers page, with a reason that went to the audit log (`unsandboxedDecision` 'allowed'); until
 * then it counts as "none" (release 5 kept it working with only a console warning). "none" (no
 * working sandbox under "auto") is refused: that daemon keeps every lane out itself. A missing
 * state (an older CLI) and any word this server does not know are refused too.
 */
export function hostMayRunCode(status: unknown, unsandboxedDecision?: string | null): boolean {
  const state = hostSandboxState(status)
  return state === 'bwrap' || (state === 'off' && unsandboxedDecision === 'allowed')
}

/**
 * True when the machine runs its coding agents without the sandbox, on purpose
 * ("sandbox": "off", allowed by its owner): it may run code, but not security
 * work (unsandboxedRefusal).
 */
export function hostRunsUnsandboxed(status: unknown): boolean {
  return hostSandboxState(status) === 'off'
}

/** Report sources whose reports are security findings (security-findings.ts, plus the vulnerability watch). */
const SECURITY_WORK_SOURCES: ReadonlySet<string> = new Set(['security_check', 'security_advisory', 'security_scan', 'ai_scan', 'vuln-watch', 'vuln_watch'])

/**
 * Pure: a report that is security work: a security finding's source, the
 * "security" category, or a security reason recorded on it. A machine whose
 * agents run without the sandbox never takes one (C2).
 */
export function isSecurityWork(r: { source?: string | null; category?: string | null; custom_metadata?: unknown }): boolean {
  if (r.source && SECURITY_WORK_SOURCES.has(r.source)) return true
  if ((r.category ?? '').toLowerCase() === 'security') return true
  const meta = r.custom_metadata && typeof r.custom_metadata === 'object' ? (r.custom_metadata as Record<string, unknown>) : null
  const check = meta?.security_check && typeof meta.security_check === 'object' ? (meta.security_check as Record<string, unknown>) : null
  const later = check?.later && typeof check.later === 'object' ? (check.later as Record<string, unknown>) : null
  return typeof later?.reason === 'string' && /security/i.test(later.reason)
}

/** Why a machine without the sandbox skipped work it would otherwise take. */
export function unsandboxedRefusal(hostname: string | null | undefined, what: 'security' | 'audit'): string {
  const name = hostname || 'This machine'
  return what === 'audit'
    ? `${name} runs its agents without the sandbox ("sandbox": "off"), so it runs no code-read audit: audits are security work. Turn the sandbox on ("sandbox": "auto"), or run audits on a sandboxed machine.`
    : `${name} runs its agents without the sandbox ("sandbox": "off"), so it takes no security report. Turn the sandbox on ("sandbox": "auto"), or queue security reports on a sandboxed machine's lane.`
}

/**
 * True when a lane takes code work now: not paused, not draining, not past its
 * stop date, and not "Captures only".
 */
export function laneTakesCodeWork(lane: { paused?: boolean | null; drain?: boolean | null; stop_at?: string | null; min_severity?: string | null }, now: Date): boolean {
  if (lane.paused === true || lane.drain === true || takesCapturesOnly(lane.min_severity)) return false
  return !(lane.stop_at && Date.parse(lane.stop_at) <= now.getTime())
}

/** Why a lane on a machine that may run no code (hostMayRunCode) may not start taking code work, with the step that fits the machine. */
export function sandboxRequiredRefusal(hostname: string | null | undefined, status: unknown): string {
  const name = hostname || 'That machine'
  if (hostSandboxState(status) === 'off') {
    return `${name} has its sandbox turned off ("sandbox": "off"), so its lanes take captures only. Its owner can allow code work without a sandbox on the Workers page (with a reason), or turn the sandbox on with the worker setting "sandbox": "auto".`
  }
  const step =
    hostSandboxState(status) === 'none'
      ? 'Install bubblewrap on that machine so the worker can sandbox its agents'
      : 'Update the Mushi Mushi CLI on that machine so it reports its sandbox'
  return `${name} does not run its coding agents in the sandbox, so its lanes take captures only. ${step}, or keep the lane on Captures only.`
}

/** The refusal for queueing a report on a captures-only lane (queue routes, report filing, fix together). */
export const CAPTURES_ONLY_QUEUE_REFUSAL = 'That lane takes captures only and never fixes code. Send the reports to another lane, or change its Takes setting.'

/** Why a lane may run no code: its Takes is "Captures only", or its machine has no sandbox. */
export type CodeWorkRefusal = { kind: 'captures_only' | 'sandbox_required'; reason: string }

/**
 * Pure: THE one rule for whether this lane on this machine may run code, and why not. A fix, a
 * conflict, an audit and a review follow-up all run a coding agent on the repo, so the claim, the
 * follow-up list, the follow-up claim and the heartbeat's lane flag all ask this (2026-12-05: a
 * "Captures only" lane on a machine without the sandbox started a review follow-up).
 * Null = it may. Captures and first-time user tests run no code and never ask.
 */
export function codeWorkRefusal(
  lane: { min_severity?: string | null },
  host: { hostname?: string | null; status?: unknown; unsandboxed_decision?: string | null } | null | undefined,
): CodeWorkRefusal | null {
  if (takesCapturesOnly(lane.min_severity)) {
    return { kind: 'captures_only', reason: 'This lane takes captures and first-time user tests only, never code work: no fix, conflict, audit or review follow-up.' }
  }
  if (!hostMayRunCode(host?.status, host?.unsandboxed_decision)) return { kind: 'sandbox_required', reason: sandboxRequiredRefusal(host?.hostname, host?.status) }
  return null
}

const NO_CODE_LANE_REFUSAL: CodeWorkRefusal = { kind: 'captures_only', reason: 'This worker has no lane for this app that takes code work, so it runs no review follow-ups here.' }

/**
 * Pure: whether ONE machine may run review follow-ups for one app, judged by codeWorkRefusal on
 * its lanes for that app (the one lane it named, when it named one). In the claim's order: no lane,
 * or only "Captures only" lanes, refuse first; then a machine that may run no code.
 */
export function hostFollowupRefusal(host: { hostname?: string | null; status?: unknown; unsandboxed_decision?: string | null; lanes: ReadonlyArray<{ min_severity?: string | null }> }): CodeWorkRefusal | null {
  if (host.lanes.length === 0) return NO_CODE_LANE_REFUSAL
  const codeLane = host.lanes.find((l) => !takesCapturesOnly(l.min_severity))
  return codeWorkRefusal(codeLane ?? host.lanes[0]!, host)
}

/**
 * Pure: whether a worker key may run review follow-ups for one app when the call names no machine
 * (a CLI from before release 5). Per machine, not per key: the key may when ANY of its live
 * machines may (hostFollowupRefusal), so one machine that may run no code no longer blocks the
 * others. When none may, a machine's sandbox reason wins over "Captures only", as before. A caller
 * with no worker machine (a person, a plain CLI key) is not a worker: null.
 */
export function workerFollowupRefusal(
  hosts: ReadonlyArray<{ hostname?: string | null; status?: unknown; unsandboxed_decision?: string | null; lanes: ReadonlyArray<{ min_severity?: string | null }> }>,
): CodeWorkRefusal | null {
  if (hosts.length === 0) return null
  const refusals = hosts.map(hostFollowupRefusal)
  if (refusals.some((r) => r === null)) return null
  const sandbox = refusals.find((r) => r?.kind === 'sandbox_required')
  if (sandbox) return sandbox
  return hosts.some((h) => h.lanes.length > 0) ? codeWorkRefusal({ min_severity: 'captures_only' }, null) : NO_CODE_LANE_REFUSAL
}

/** Server-only lane settings: the console may set them, the heartbeat never carries them. */
const SERVER_ONLY_SETTINGS = ['review_model', 'min_severity', 'agent'] as const

export function parseLaneSettings(raw: unknown): Parsed<LaneSettings> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, message: 'Lane settings must be an object.' }
  const { review_model: reviewModel, min_severity: minSeverity, agent, ...rest } = raw as Record<string, unknown>
  const out: LaneSettings = {}
  if (agent !== undefined) {
    if (agent !== null && (typeof agent !== 'string' || !(LANE_AGENTS as readonly string[]).includes(agent))) {
      return { ok: false, message: `agent must be one of ${LANE_AGENTS.join(', ')}, or null for the machine's default.` }
    }
    out.agent = agent as LaneAgent | null
  }
  if (reviewModel !== undefined) {
    if (reviewModel !== null && (typeof reviewModel !== 'string' || !MODEL_RE.test(reviewModel))) {
      return { ok: false, message: 'review_model must be a model id (letters, digits, ".", "_", ":", "-") or null for no veto pass.' }
    }
    out.review_model = reviewModel as string | null
  }
  if (minSeverity !== undefined) {
    if (minSeverity !== null && (typeof minSeverity !== 'string' || !(LANE_TAKES as readonly string[]).includes(minSeverity))) {
      return { ok: false, message: `min_severity must be one of ${LANE_TAKES.join(', ')}, or null for every severity.` }
    }
    out.min_severity = minSeverity as LaneTakes | null
  }
  if (Object.keys(rest).length === 0) {
    return Object.keys(out).length === 0 ? { ok: false, message: `Send at least one of ${[...LANE_VERBS, ...SERVER_ONLY_SETTINGS].join(', ')}.` } : { ok: true, value: out }
  }
  const verbs = parseLaneVerbs(rest, { partial: true })
  if (!verbs.ok) return verbs
  return { ok: true, value: { ...verbs.value, ...out } }
}

/** owner/name of a GitHub repository, as a lane's clone names it (a value, never a path). */
export const REPO_RE = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/

/** Host-wide guards the daemon applies on the machine, from the server (defaults are lane-v4's). */
export const HOST_GUARD_KEYS = ['max_agents', 'min_free_mem_gb', 'gh_floor'] as const
export interface HostGuards {
  /** Agents at once across every lane on the host. */
  max_agents: number
  /** Claim nothing while less memory than this is free. */
  min_free_mem_gb: number
  /** Claim nothing while fewer GitHub API calls than this are left. */
  gh_floor: number
}
export const DEFAULT_HOST_GUARDS: HostGuards = { max_agents: 6, min_free_mem_gb: 5, gh_floor: 800 }
const GUARD_RANGE: Record<keyof HostGuards, [number, number]> = { max_agents: [1, 16], min_free_mem_gb: [0, 256], gh_floor: [0, 5000] }

export function parseHostGuards(raw: unknown, opts: { partial?: boolean } = {}): Parsed<Partial<HostGuards>> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, message: 'Host guards must be an object.' }
  const out: Partial<HostGuards> = {}
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!(HOST_GUARD_KEYS as readonly string[]).includes(key)) {
      return { ok: false, message: `Unknown host setting "${key.slice(0, 40)}". Allowed: ${HOST_GUARD_KEYS.join(', ')}.` }
    }
    const [lo, hi] = GUARD_RANGE[key as keyof HostGuards]
    if (typeof value !== 'number' || !Number.isInteger(value) || value < lo || value > hi) {
      return { ok: false, message: `${key} must be a whole number from ${lo} to ${hi}.` }
    }
    out[key as keyof HostGuards] = value
  }
  if (!opts.partial && HOST_GUARD_KEYS.some((k) => !(k in out))) return { ok: false, message: `Host guards need ${HOST_GUARD_KEYS.join(', ')}.` }
  if (opts.partial && Object.keys(out).length === 0) return { ok: false, message: `Send at least one of ${HOST_GUARD_KEYS.join(', ')}.` }
  return { ok: true, value: out }
}

/** A guards jsonb (work_hosts.guards) with defaults for anything missing or out of range. */
export function hostGuardsFrom(raw: unknown): HostGuards {
  const out = { ...DEFAULT_HOST_GUARDS }
  if (raw && typeof raw === 'object') {
    for (const k of HOST_GUARD_KEYS) {
      const one = parseHostGuards({ [k]: (raw as Record<string, unknown>)[k] }, { partial: true })
      if (one.ok && typeof one.value[k] === 'number') out[k] = one.value[k] as number
    }
  }
  return out
}

// ── What the daemon sends ───────────────────────────────────────────────────

export const HOST_STATES = ['starting', 'working', 'idle', 'paused', 'mem-wait', 'gh-quota-wait', 'auth-wait', 'slot-wait', 'backoff', 'stopped', 'draining', 'not-ready', 'switching-account', 'account-wait'] as const
export const MAX_LANES_PER_HOST = 20

export interface HeartbeatLane {
  name: string
  projectId: string
  /** lane-v4's status JSON (numbers and one short state word), plus the runs in flight (work-telemetry.ts). */
  status: Record<string, unknown>
  /** Settings the machine proposes for a lane it registers (lanes.conf import); used only when the lane is new. */
  initial: Partial<LaneConfig>
  /** owner/name of the lane's clone (its origin remote); null from a daemon that predates P3. */
  repo: string | null
}

/**
 * Claim kinds beyond its lanes' modes a daemon says it can run (ADR 0053
 * amendment 2026-10-28): `fresh_eyes`, a first-time user test the console
 * queued; `fresh_eyes_persona`, it forwards the persona such a test plays
 * (ADR 0073); `screens_capture`, it found adb and an Android emulator and
 * takes Screens captures of phone apps (ADR 0079); `screens_web`, its mushi-ux
 * takes a website's signed-in pages in its own browser (ADR 0110);
 * `fix_together`, it fixes several queued reports in one pull request (ADR
 * 0111); `person_answer`, it puts a person's "Ask for changes" text from the
 * claim in the agent's prompt (2026-12-05); `local_infer`, its worker.json
 * names a local model server, so it runs the app's shadow runs (local models
 * P0, release 9); `continue_pr`, it continues a fix's open pull request with
 * what a person asked for, and keeps a text of up to 8,000 characters whole
 * (MB-007). A daemon that predates the list sends none and is offered none.
 */
// screens_explore (ADR 0137): its mushi-ux explores a website as a persona and writes a coverage map.
export const HOST_TAKES = ['fresh_eyes', 'fresh_eyes_persona', 'screens_capture', 'screens_web', 'fix_together', 'screens_branch', 'person_answer', 'local_infer', 'continue_pr', 'screens_explore'] as const
export type HostTake = (typeof HOST_TAKES)[number]
/** Abilities a database may not accept yet (work_hosts_takes_check): a heartbeat is then stored without them, never refused. */
export const NEWER_TAKES: readonly HostTake[] = ['local_infer', 'continue_pr', 'screens_explore']
/** What the daemon can do when the console asks (ADR 0048 amendment 2026-10-28): a closed list, stored in the host's status as `can`. */
export const HOST_CAN = ['cursor_login', 'lane_agent'] as const
export type HostCan = (typeof HOST_CAN)[number]

export interface Heartbeat {
  host: { hostId: string; hostname: string; platform: 'linux' | 'wsl2' | 'macos' | 'windows'; version: string | null; takes: HostTake[] }
  /** Numbers and words (cleanStatus), plus the host's checks, agent spaces and why it waits (work-telemetry.ts). */
  status: Record<string, unknown>
  lanes: HeartbeatLane[]
  /** Active claims the daemon is still working on: their leases are renewed. */
  claims: string[]
  /** The Cursor sign-in the console asked for, as the machine reports it. Never stored in `status` (the link is the owner's only). */
  cursorLogin: CursorLoginReport | null
}

const STATUS_NUMBERS = ['runs', 'prs', 'pushes', 'timeouts', 'errors', 'idle', 'agentMin', 'agents', 'maxAgents', 'memAvailableGb', 'ghRemaining', 'worktrees', 'branches', 'load1', 'cpus', 'stateSec']
const STATUS_WORDS: Record<string, readonly string[]> = {
  state: HOST_STATES,
  cursor: ['signed_in', 'signed_out', 'unknown', 'missing'],
  // The coding agent the lanes run (mushi work --agent): the console names its account. On a lane: the agent its runs use (ADR 0080).
  agent: ['cursor', 'claude'],
  // Why a lane runs the machine's default instead of the agent it asked for (ADR 0080).
  agentFallback: ['missing', 'signed_out', 'unavailable'],
}

/**
 * Keep only known status fields: numbers (finite, ≥ 0) and the words above,
 * plus `last` (≤ 160 printable characters, what lane-v4 printed as its last
 * moves). Unknown keys are dropped: this is telemetry, not control.
 */
export function cleanStatus(raw: unknown): Record<string, string | number> {
  const out: Record<string, string | number> = {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (STATUS_NUMBERS.includes(k) && typeof v === 'number' && Number.isFinite(v) && v >= 0) out[k] = Math.round(v * 10) / 10
    else if (STATUS_WORDS[k] && typeof v === 'string' && STATUS_WORDS[k]!.includes(v)) out[k] = v
    else if (k === 'last' && typeof v === 'string') out[k] = v.replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 160)
  }
  return out
}

export function parseHeartbeat(raw: unknown): Parsed<Heartbeat> {
  if (!raw || typeof raw !== 'object') return { ok: false, message: 'Send a JSON body.' }
  const b = raw as Record<string, unknown>
  const h = (b.host ?? {}) as Record<string, unknown>
  if (typeof h.hostId !== 'string' || !HOST_ID_RE.test(h.hostId)) return { ok: false, message: 'host.hostId must be the 64-hex sha256 of the machine id.' }
  const hostname = typeof h.hostname === 'string' ? h.hostname.replace(/[^A-Za-z0-9._-]/g, '').slice(0, 80) : ''
  if (!hostname) return { ok: false, message: 'host.hostname is required.' }
  if (!['linux', 'wsl2', 'macos', 'windows'].includes(String(h.platform))) return { ok: false, message: 'host.platform must be linux, wsl2, macos or windows.' }
  const version = typeof h.version === 'string' && /^[0-9A-Za-z.+-]{1,40}$/.test(h.version) ? h.version : null
  // Capability, not control: a kind this server does not know is dropped, so a newer daemon still registers.
  const takes = [...new Set((Array.isArray(h.takes) ? h.takes : []).filter((t): t is HostTake => typeof t === 'string' && (HOST_TAKES as readonly string[]).includes(t)))]
  const lanesRaw = Array.isArray(b.lanes) ? b.lanes : []
  if (lanesRaw.length > MAX_LANES_PER_HOST) return { ok: false, message: `At most ${MAX_LANES_PER_HOST} lanes per host.` }
  const lanes: HeartbeatLane[] = []
  const names = new Set<string>()
  for (const l of lanesRaw as Array<Record<string, unknown>>) {
    const name = typeof l?.name === 'string' ? l.name : ''
    if (!LANE_NAME_RE.test(name)) return { ok: false, message: `Lane name "${String(l?.name).slice(0, 40)}" must be 1-40 lowercase letters, digits, ".", "_" or "-".` }
    if (names.has(name)) return { ok: false, message: `Lane "${name}" is listed twice.` }
    names.add(name)
    if (typeof l.projectId !== 'string' || !UUID_RE.test(l.projectId)) return { ok: false, message: `Lane "${name}" needs a projectId.` }
    let initial: Partial<LaneConfig> = {}
    if (l.initial != null) {
      const p = parseLaneVerbs(l.initial, { partial: true })
      if (!p.ok) return { ok: false, message: `Lane "${name}": ${p.message}` }
      initial = p.value
    }
    if (l.repo != null && (typeof l.repo !== 'string' || !REPO_RE.test(l.repo))) return { ok: false, message: `Lane "${name}": repo must be owner/name.` }
    lanes.push({ name, projectId: l.projectId.toLowerCase(), status: { ...cleanStatus(l.status), ...cleanLaneTelemetry(l.status) }, initial, repo: typeof l.repo === 'string' ? l.repo.toLowerCase() : null })
  }
  const claims = (Array.isArray(b.claims) ? b.claims : []).filter((x): x is string => typeof x === 'string' && UUID_RE.test(x)).slice(0, 50)
  const can = [...new Set((Array.isArray(h.can) ? h.can : []).filter((t): t is HostCan => typeof t === 'string' && (HOST_CAN as readonly string[]).includes(t)))]
  const status = { ...cleanStatus(b.status), ...cleanHostTelemetry(b.status), ...(can.length ? { can } : {}) }
  const cursorLogin = parseCursorLoginReport((b.status as Record<string, unknown> | null | undefined)?.cursorLogin)
  return {
    ok: true,
    value: { host: { hostId: h.hostId, hostname, platform: h.platform as Heartbeat['host']['platform'], version, takes }, status, lanes, claims, cursorLogin },
  }
}

// ── What a lane may claim ───────────────────────────────────────────────────

/** How long a host counts as online after its last heartbeat (3 missed beats). */
export const HOST_ONLINE_MS = 3 * 60_000
export function hostOnline(lastHeartbeatAt: string | null | undefined, now: Date): boolean {
  if (!lastHeartbeatAt) return false
  const at = Date.parse(lastHeartbeatAt)
  return Number.isFinite(at) && now.getTime() - at <= HOST_ONLINE_MS
}

/** Why a lane takes nothing new right now, or null when it may claim. */
export function laneClaimBlock(cfg: LaneConfig, activeClaims: number, now: Date): string | null {
  if (cfg.paused) return 'The lane is paused.'
  if (cfg.drain) return 'The lane is draining: it finishes what runs and takes nothing new.'
  if (cfg.stop_at && Date.parse(cfg.stop_at) <= now.getTime()) return `The lane stopped at ${cfg.stop_at} (its stop date).`
  if (cfg.mode === 'followups') return 'The lane only works on review changes.'
  // conflicts, audit and skill claim through the same route; what they may take is decided there.
  if (activeClaims >= cfg.concurrency) return `The lane already runs ${activeClaims} of ${cfg.concurrency}.`
  return null
}

const SEVERITY_WEIGHT: Record<string, number> = { critical: 4, high: 3, medium: 2, low: 1 }

export interface WorkCandidate {
  id: string
  severity: string | null
  created_at: string
}

/** Worst first, then newest: the order `pickReports` (and spend-down, ADR 0023) uses. */
export function rankWorkCandidates<T extends WorkCandidate>(rows: readonly T[]): T[] {
  return [...rows].sort(
    (a, b) =>
      (SEVERITY_WEIGHT[(b.severity ?? '').toLowerCase()] ?? 0) - (SEVERITY_WEIGHT[(a.severity ?? '').toLowerCase()] ?? 0) ||
      b.created_at.localeCompare(a.created_at),
  )
}

/** At or above the lane's drain floor. No floor takes everything; an unknown severity only passes no floor. */
export function meetsSeverityFloor(severity: string | null, floor: MinSeverity | null | undefined): boolean {
  if (!floor) return true
  return (SEVERITY_WEIGHT[(severity ?? '').toLowerCase()] ?? 0) >= SEVERITY_WEIGHT[floor]!
}

/**
 * One claim per duplicate group (reports.report_group_id). Drop a ranked
 * candidate whose group is busy (another member is being fixed: an active
 * claim, a live run or an open PR), and keep only the first, worst-ranked
 * member of each remaining group, so two lanes, or one lane twice, never fix
 * the same bug in parallel. `rows` arrive ranked; reports in no group pass.
 */
export function onePerGroup<T extends { id: string; report_group_id?: string | null }>(rows: readonly T[], busyGroups: ReadonlySet<string>): T[] {
  const seen = new Set<string>()
  const out: T[] = []
  for (const r of rows) {
    const g = r.report_group_id
    if (g) {
      if (busyGroups.has(g) || seen.has(g)) continue
      seen.add(g)
    }
    out.push(r)
  }
  return out
}

export interface AttemptLite {
  report_id: string
  status: string | null
  agent: string | null
  pr_url: string | null
  pr_state: string | null
  merged_at: string | null
  error: string | null
  created_at: string | null
  /** The agent's no-PR answer (repeated-verdict.ts); absent on an older read. */
  failure_category?: string | null
}

/** The fix_attempts.agent value of a local run (`mushi work`, as submit_fix_result). */
export const LOCAL_AGENT = 'mcp'
/** Error prefixes of local runs that say nothing about the report: a stop, the reaper, an infra failure. */
export const WORK_STOPPED_PREFIX = 'mushi work stopped'
export const WORK_INFRA_PREFIX = 'mushi work infra:'
const REAPED_PREFIX = 'Reaped:'
const LOCAL_RETRY_COOLDOWN_MS = 7 * 86_400_000

/** A run or an open PR is live for the report (the CLI's hasLiveAttempt). */
export function hasLiveAttempt(attempts: readonly AttemptLite[]): boolean {
  return attempts.some(
    (a) =>
      !a.merged_at &&
      (a.status === 'queued' || a.status === 'running' || a.status === 'pending' || a.pr_state === 'open' || a.pr_state === 'draft' || (!!a.pr_url && !a.pr_state)),
  )
}

/**
 * A local run in the last 7 days ended without a PR: the same agent would
 * most likely end the same way. A stop, a reaped run or an infra failure
 * (the machine, not the report) starts no cooldown. The CLI's inLocalCooldown.
 */
export function inLocalCooldown(attempts: readonly AttemptLite[], now: Date): boolean {
  return attempts.some((a) => {
    if (a.agent !== LOCAL_AGENT || a.status !== 'failed' || a.pr_url || !a.created_at) return false
    if (a.error?.startsWith(WORK_STOPPED_PREFIX) || a.error?.startsWith(REAPED_PREFIX) || a.error?.startsWith(WORK_INFRA_PREFIX)) return false
    const at = Date.parse(a.created_at)
    return Number.isFinite(at) && now.getTime() - at < LOCAL_RETRY_COOLDOWN_MS
  })
}

/**
 * An idle lane whose reported state did not change is rewritten at most this
 * often. Every heartbeat (once a minute) used to rewrite every lane of the
 * machine, about 20 of them: 1,240 PATCHes an hour on 2026-10-31, each one a
 * logged API request.
 *
 * 15 min since 2026-11-30 (was 5): with every real change written at once,
 * the 5-min floor alone was the ~225 PATCHes an hour left (19 lanes x 12).
 * Nothing reads an idle lane's `last_seen_at`: machine liveness is
 * `work_hosts.last_heartbeat_at` (every beat), and the console uses the lane's
 * row age only to age runs in flight, which keep INFLIGHT_LANE_REFRESH_MS.
 */
export const IDLE_LANE_REFRESH_MS = 15 * 60_000

/**
 * A lane with runs in flight is written when a run's stage, log, model or the
 * set of runs changed, and otherwise at least this often. Every beat used to
 * write it, because each run's `ageSec` / `stageSec` tick: ~220 PATCHes an
 * hour on 2026-11-29 for a few busy lanes. The console adds the time since
 * the row was written (`last_seen_at`) to those durations (laneRuns), so they
 * stay live between writes.
 */
export const INFLIGHT_LANE_REFRESH_MS = 3 * 60_000

/**
 * Counters a lane's machine bumps on its own while nothing new happens:
 * `agentMin` (agent minutes so far) while an agent runs, `idle` (empty claim
 * polls) while it waits. Either one made every beat of a working or waiting
 * lane look changed: `work_lanes` PATCHes rose to 313 an hour (06:00 UTC,
 * 2026-11-29) with no run in flight. They are written on the
 * INFLIGHT_LANE_REFRESH_MS floor instead; the console does not show them.
 */
const TICKING_COUNTER_KEYS = ['agentMin', 'idle'] as const

/** The parts of a lane's reported status that tick by themselves and say nothing new. */
const TICKING_STATUS_KEYS = new Set<string>(['stateSec', ...TICKING_COUNTER_KEYS])
/** The same for each run in `status.inflight`. */
const TICKING_RUN_KEYS = new Set(['ageSec', 'stageSec'])

function stableValue(v: unknown, ticking: ReadonlySet<string>): unknown {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return v
  const out: Record<string, unknown> = {}
  for (const [k, x] of Object.entries(v as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b))) {
    if (!ticking.has(k)) out[k] = x
  }
  return out
}

function stableStatus(status: Record<string, unknown> | null | undefined): string {
  const out = stableValue(status ?? {}, TICKING_STATUS_KEYS) as Record<string, unknown>
  if (Array.isArray(out.inflight)) out.inflight = out.inflight.map((r) => stableValue(r, TICKING_RUN_KEYS))
  return JSON.stringify(out)
}

/**
 * Whether a heartbeat must write the lane row: when its state, counters, last
 * line, repo or a run's stage / log changed, or its row is older than
 * INFLIGHT_LANE_REFRESH_MS (runs in flight, or a ticking counter moved) or
 * IDLE_LANE_REFRESH_MS (nothing moved). Ticking durations and the
 * TICKING_COUNTER_KEYS alone never need a write before that floor.
 */
export function laneWriteNeeded(
  prev: { status: Record<string, unknown> | null; repo: string | null; last_seen_at: string | null },
  next: { status: Record<string, unknown> | null; repo?: string | null },
  now: Date,
): boolean {
  const inflight = (next.status as { inflight?: unknown } | null)?.inflight
  const busy = Array.isArray(inflight) && inflight.length > 0
  if (next.repo && next.repo !== prev.repo) return true
  const seen = prev.last_seen_at ? Date.parse(prev.last_seen_at) : NaN
  const countersMoved = TICKING_COUNTER_KEYS.some((k) => (prev.status?.[k] ?? null) !== (next.status?.[k] ?? null))
  const refresh = busy || countersMoved ? INFLIGHT_LANE_REFRESH_MS : IDLE_LANE_REFRESH_MS
  if (!Number.isFinite(seen) || now.getTime() - seen >= refresh) return true
  return stableStatus(prev.status) !== stableStatus(next.status)
}

/**
 * A claim that ended 'skipped' holds its report back this long. A skip means
 * the worker found the report already handled elsewhere (its branch has an
 * open or merged PR) or unusable; offering it again at once only repeats the
 * skip. 2026-10-31: two reports were re-claimed and skipped 401 times in an
 * hour, about every 15 s.
 */
export const SKIPPED_COOLDOWN_MS = 6 * 3_600_000

/** Reports with a claim that ended 'skipped' inside the cooldown. */
export function recentlySkipped(rows: ReadonlyArray<{ report_id: string | null; outcome: string | null; finished_at: string | null }>, now: Date): Set<string> {
  const out = new Set<string>()
  for (const r of rows) {
    if (!r.report_id || r.outcome !== 'skipped' || !r.finished_at) continue
    const at = Date.parse(r.finished_at)
    if (Number.isFinite(at) && now.getTime() - at < SKIPPED_COOLDOWN_MS) out.add(r.report_id)
  }
  return out
}

/**
 * Runs of one report that may fail on the machine (failure_kind 'infra', a
 * lease that ran out included) in REPORT_INFRA_WINDOW_MS before the ranked
 * list leaves it out. The lane backoff (laneInfraBackoff) does not hold one
 * bad report: it waits 30 min at most, and resets when another report runs
 * fine. A branch stuck in a worktree or a broken git object fails every run
 * of that report only: 2,197 claims of one report in 33 hours (2026-10-29),
 * 28 of another in two days (2026-11-16). A report that later opened a PR had
 * at most 5 such failures in the 24 hours before. A queued report is not
 * held: a person put it there, and a claim takes it off the queue.
 */
export const REPORT_INFRA_FAILURES_MAX = 8
export const REPORT_INFRA_WINDOW_MS = 24 * 3_600_000

/** Reports with REPORT_INFRA_FAILURES_MAX runs or more that ended infra inside the window. */
export function infraLoopingReports(rows: ReadonlyArray<{ report_id: string | null; failure_kind: string | null; finished_at: string | null; account_spent?: boolean | null }>, now: Date): Set<string> {
  const n = new Map<string, number>()
  for (const r of rows) {
    // ADR 0109: a run a spent Cursor account refused says nothing about the report.
    if (!r.report_id || r.failure_kind !== 'infra' || !r.finished_at || r.account_spent) continue
    const at = Date.parse(r.finished_at)
    if (Number.isFinite(at) && now.getTime() - at < REPORT_INFRA_WINDOW_MS) n.set(r.report_id, (n.get(r.report_id) ?? 0) + 1)
  }
  return new Set([...n].filter(([, k]) => k >= REPORT_INFRA_FAILURES_MAX).map(([id]) => id))
}

/** The agent account would not run at all (spent usage, a model its plan lacks). Mirrors the CLI daemon's AGENT_UNAVAILABLE. */
const AGENT_UNAVAILABLE = /ActionRequiredError|Increase limits|usage limit|out of (?:usage|credits)|Cannot use this model/i
const INFRA_BACKOFF_MS = 60_000
const INFRA_BACKOFF_MAX_MS = 30 * 60_000

/**
 * Why a lane gets nothing right now because its latest runs all failed on the
 * machine or the agent account, or null. One such failure still retries at
 * once (it is requeued at the front, once); from the second in a row the lane
 * waits 1, 2, 4 … 30 min after the newest. The worker backs off on its
 * own too; this holds older workers back (2026-10-31: three lanes on a spent
 * Cursor plan claimed and failed an audit every 14 s, 251 in an hour).
 * `recent` is the lane's finished claims, newest first.
 */
export function laneInfraBackoff(
  recent: ReadonlyArray<{ failure_kind: string | null; detail: string | null; finished_at: string | null; account_spent?: boolean | null }>,
  now: Date,
): string | null {
  // ADR 0109: a refusal by one of the worker's Cursor accounts set that account aside; the worker
  // already sends the next run to another, so it neither counts nor breaks the streak.
  const counted = recent.filter((r) => !r.account_spent)
  let streak = 0
  for (const r of counted) {
    if (r.failure_kind === 'infra' || AGENT_UNAVAILABLE.test(r.detail ?? '')) streak++
    else break
  }
  recent = counted
  const newest = recent[0]?.finished_at ? Date.parse(recent[0].finished_at) : NaN
  if (streak < 2 || !Number.isFinite(newest)) return null
  const until = newest + Math.min(INFRA_BACKOFF_MS * 2 ** (streak - 2), INFRA_BACKOFF_MAX_MS)
  if (now.getTime() >= until) return null
  const unavailable = AGENT_UNAVAILABLE.test(recent[0]?.detail ?? '')
  return `The last ${streak} run${streak === 1 ? '' : 's'} failed on ${unavailable ? 'the agent account (its plan refused to run)' : 'the machine'}; the lane waits until ${new Date(until).toISOString().slice(11, 16)} UTC before it takes more.`
}

/**
 * Try candidates in order until one insert wins. `tryClaim` inserts the claim
 * and answers 'won', 'taken' (23505: another claimer holds the report) or
 * throws on any other error. Two claimers racing over one list each end with
 * a different report, or none.
 */
export async function claimFirstFree<T extends { id: string }>(
  candidates: readonly T[],
  tryClaim: (candidate: T) => Promise<{ won: true; claimId: string } | { won: false }>,
): Promise<{ candidate: T; claimId: string } | null> {
  for (const candidate of candidates) {
    const r = await tryClaim(candidate)
    if (r.won) return { candidate, claimId: r.claimId }
  }
  return null
}

// ── How a claim ends ────────────────────────────────────────────────────────

/**
 * How a run ended. `pushed` and `refused` are conflict runs (ADR 0049: a merge
 * commit pushed, or the worker's own checks refused the agent's result);
 * `filed` is an audit run that filed at least one reproduced finding (ADR 0050);
 * `ran` is a first-time user test that finished and synced (ADR 0053 amendment);
 * `gone` is a fix run that found the report already fixed on the base branch
 * without an agent run, or with the fix named on it (work-recheck.ts in the
 * CLI): the server closes the report.
 */
export const CLAIM_OUTCOMES = ['pr_opened', 'no_change', 'verdict', 'timeout', 'skipped', 'stopped', 'failed', 'pushed', 'refused', 'filed', 'ran', 'gone'] as const
export type ClaimOutcome = (typeof CLAIM_OUTCOMES)[number]
export const FAILURE_KINDS = ['infra', 'code'] as const
export type FailureKind = (typeof FAILURE_KINDS)[number]

/** One automatic requeue per report in this window (ADR 0048); after that a person decides (/pipeline requeue). */
export const AUTO_REQUEUE_WINDOW_MS = 7 * 86_400_000

export interface ClaimDone {
  outcome: ClaimOutcome
  failureKind: FailureKind | null
  fixId: string | null
  prUrl: string | null
  detail: string | null
  /** A conflict run's pushed merge commit. */
  headAfter: string | null
  /**
   * ADR 0109: the worker's Cursor account the run billed, and whether that
   * account refused it as spent (then the report goes back to the front and
   * the run counts against neither the lane nor the report).
   */
  account: { id: string; spent: boolean } | null
  /**
   * ADR 0121: the coding agent and model that actually ran (CLI 0.46+). A
   * worker falls back to its own agent when the lane's cannot run; model null
   * is that agent's own default. Absent from older workers.
   */
  ranAs: { agent: string; model: string | null } | null
}

/** "<agent> default" when the agent ran its own default model: never a blank record. */
export function ranModelLabel(ranAs: { agent: string; model: string | null }): string {
  return ranAs.model ?? `${ranAs.agent} default`
}

export function parseClaimDone(raw: unknown): Parsed<ClaimDone> {
  if (!raw || typeof raw !== 'object') return { ok: false, message: 'Send a JSON body.' }
  const b = raw as Record<string, unknown>
  if (typeof b.outcome !== 'string' || !(CLAIM_OUTCOMES as readonly string[]).includes(b.outcome)) {
    return { ok: false, message: `outcome must be one of ${CLAIM_OUTCOMES.join(', ')}.` }
  }
  const failureKind = b.failureKind == null ? null : String(b.failureKind)
  if (failureKind !== null && !(FAILURE_KINDS as readonly string[]).includes(failureKind)) return { ok: false, message: 'failureKind must be infra, code or null.' }
  if (failureKind && b.outcome !== 'failed' && b.outcome !== 'timeout') return { ok: false, message: 'failureKind goes with a failed or timed-out run only.' }
  const fixId = typeof b.fixId === 'string' && UUID_RE.test(b.fixId) ? b.fixId : null
  const prUrl = typeof b.prUrl === 'string' && /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+$/.test(b.prUrl) ? b.prUrl : null
  if (b.outcome === 'pr_opened' && !prUrl) return { ok: false, message: 'A pr_opened outcome needs prUrl (https://github.com/<owner>/<repo>/pull/<n>).' }
  const headAfter = typeof b.headAfter === 'string' && /^[0-9a-f]{40}$/.test(b.headAfter) ? b.headAfter : null
  if (b.outcome === 'pushed' && !headAfter) return { ok: false, message: 'A pushed outcome needs headAfter, the 40-hex sha of the merge commit.' }
  if (b.outcome === 'gone' && (typeof b.detail !== 'string' || !b.detail.trim())) return { ok: false, message: 'A gone outcome needs detail: how the worker knows the report is already fixed.' }
  const detail = typeof b.detail === 'string' ? b.detail.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').slice(0, 1000) : null
  let account: ClaimDone['account'] = null
  if (b.account != null) {
    const a = b.account as Record<string, unknown>
    if (typeof a !== 'object' || typeof a.id !== 'string' || !/^[a-z0-9][a-z0-9-]{0,31}$/.test(a.id) || typeof a.spent !== 'boolean') return { ok: false, message: 'account must be { id, spent }.' }
    if (a.spent && b.outcome !== 'failed') return { ok: false, message: 'A spent account goes with a failed run only.' }
    account = { id: a.id, spent: a.spent }
  }
  let ranAs: ClaimDone['ranAs'] = null
  if (b.ranAs != null) {
    const r = b.ranAs as Record<string, unknown>
    const agentOk = typeof r === 'object' && typeof r.agent === 'string' && /^[a-z][a-z0-9_-]{0,39}$/.test(r.agent)
    const modelOk = r?.model === null || (typeof r?.model === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:?=&/-]{0,119}$/.test(r.model))
    if (!agentOk || !modelOk) return { ok: false, message: 'ranAs must be { agent, model } (model null for the agent default).' }
    ranAs = { agent: r.agent as string, model: (r.model as string | null) ?? null }
  }
  return { ok: true, value: { outcome: b.outcome as ClaimOutcome, failureKind: failureKind as FailureKind | null, fixId, prUrl, detail, headAfter, account, ranAs } }
}

/** True when this infra failure may put the report back in the queue on its own (no automatic requeue in the window). */
export function mayAutoRequeue(done: Pick<ClaimDone, 'failureKind'>, earlierAuto: ReadonlyArray<{ claimed_at: string }>, now: Date): boolean {
  if (done.failureKind !== 'infra') return false
  return !earlierAuto.some((c) => now.getTime() - Date.parse(c.claimed_at) < AUTO_REQUEUE_WINDOW_MS)
}

// ── Cursor accounts on a worker (ADR 0109) ──────────────────────────────────

/** A column this database does not have yet (the migration is not applied): read without it. */
export function missingColumn(e: { code?: string; message?: string } | null | undefined): boolean {
  return !!e && (e.code === '42703' || e.code === 'PGRST204' || /column .* does not exist|Could not find the .* column/i.test(e.message ?? ''))
}

/** A select with new columns, and the same select without them when the migration is not applied yet. */
export async function selectWithFallback<T>(query: (columns: string) => PromiseLike<{ data: T | null; error: { code?: string; message?: string } | null }>, columns: string, without: string): Promise<{ data: T | null; error: { code?: string; message?: string } | null }> {
  const first = await query(columns)
  return missingColumn(first.error) ? query(without) : first
}

export const ROUTING_CAP_MIN = 50
export const ROUTING_CAP_MAX = 100
const ROUTING_ACCOUNT_ID_RE = /^[a-z0-9][a-z0-9-]{0,31}$/

/** One account's settings, as stored (`work_hosts.account_routing`) and sent in the heartbeat answer. */
export interface AccountRoutingEntry {
  id: string
  priority: number
  enabled: boolean
  capFirst: number
  capOther: number
}

export interface AccountRouting {
  paused: boolean
  allowUnmetered: boolean
  accounts: AccountRoutingEntry[]
}

/**
 * The console's routing settings for one machine, checked field by field.
 * `known` is the account ids the machine reported: a setting for an id it
 * does not have is refused, so a typo never silently does nothing.
 */
export function parseAccountRoutingInput(raw: unknown, known: ReadonlySet<string>): Parsed<AccountRouting> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, message: 'Send { paused, allowUnmetered, accounts }.' }
  const d = raw as Record<string, unknown>
  if (typeof d.paused !== 'boolean') return { ok: false, message: 'paused must be true or false.' }
  if (typeof d.allowUnmetered !== 'boolean') return { ok: false, message: 'allowUnmetered must be true or false.' }
  if (!Array.isArray(d.accounts) || d.accounts.length > 8) return { ok: false, message: 'accounts must be a list of at most 8.' }
  const accounts: AccountRoutingEntry[] = []
  for (const a of d.accounts as Array<Record<string, unknown>>) {
    const id = typeof a?.id === 'string' ? a.id : ''
    if (!ROUTING_ACCOUNT_ID_RE.test(id)) return { ok: false, message: 'Each account needs its id.' }
    if (!known.has(id)) return { ok: false, message: `This machine has no Cursor account "${id}". Refresh the page; the machine reports its accounts every minute.` }
    if (accounts.some((x) => x.id === id)) return { ok: false, message: `The account "${id}" is listed twice.` }
    if (typeof a.priority !== 'number' || !Number.isInteger(a.priority) || a.priority < 1 || a.priority > 99) return { ok: false, message: `${id}: the order must be a whole number from 1 to 99.` }
    if (typeof a.enabled !== 'boolean') return { ok: false, message: `${id}: enabled must be true or false.` }
    for (const k of ['capFirst', 'capOther'] as const) {
      const v = a[k]
      if (typeof v !== 'number' || !Number.isFinite(v) || v < ROUTING_CAP_MIN || v > ROUTING_CAP_MAX) return { ok: false, message: `${id}: stop at a used percent from ${ROUTING_CAP_MIN} to ${ROUTING_CAP_MAX}.` }
    }
    accounts.push({ id, priority: a.priority, enabled: a.enabled, capFirst: Math.round((a.capFirst as number) * 10) / 10, capOther: Math.round((a.capOther as number) * 10) / 10 })
  }
  return { ok: true, value: { paused: d.paused, allowUnmetered: d.allowUnmetered, accounts } }
}

/** The stored settings as the heartbeat answer carries them; anything off-shape is null (the worker keeps its defaults). */
export function accountRoutingFrom(stored: unknown): AccountRouting | null {
  if (!stored || typeof stored !== 'object') return null
  const known = new Set(Array.isArray((stored as { accounts?: unknown }).accounts) ? ((stored as { accounts: Array<{ id?: unknown }> }).accounts.map((a) => String(a?.id ?? ''))) : [])
  const p = parseAccountRoutingInput(stored, known)
  return p.ok ? p.value : null
}
