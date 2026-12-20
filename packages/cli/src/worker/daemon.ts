/**
 * FILE: packages/cli/src/worker/daemon.ts
 * PURPOSE: `mushi work --daemon`, the local worker (ADR 0048). It replaces the
 *          hand-made lane services of 2026-10-26 (lane-v4.sh, lanectl, a text
 *          file per queue) with one process per machine that the console can
 *          see and steer:
 *
 *            1. every 60 s a heartbeat registers the machine and its lanes,
 *               renews the leases it holds, and reads back each lane's
 *               settings (a closed set, worker/protocol.ts) and the host guards;
 *            2. the guards run here (worker/guards.ts): free memory, the
 *               GitHub API quota, the Cursor sign-in, one agent cap for the
 *               whole host, each lane's stop date;
 *            3. a lane runs review follow-ups first, then claims: a first-time
 *               user test the console queued for its app comes first
 *               (worker/fresh-eyes.ts, ADR 0053 amendment), then by its mode:
 *               `fix` a report (its queue first, then the ranked ones) and runs
 *               `mushi work`'s own workOne on it in its clone; `skill` only the
 *               skill-run rounds in its queue (ADR 0042 amendment); `conflicts`
 *               a merge-queue conflict of its clone's repository
 *               (worker/conflicts.ts, ADR 0049); `audit` one screen of a
 *               code-read audit (worker/audit.ts, ADR 0050);
 *            4. every outcome goes back (POST /v1/worker/claims/:id/done), with
 *               an infra/code split so a broken machine never counts against
 *               a report.
 *
 *          Pull-only: no port is opened, and nothing from the server becomes a
 *          command or a path. The agent gets neither the worker key nor any
 *          other credential. It runs in the sandbox (worker/sandbox.ts, ADR
 *          0087), with the repo code it touches; with no working sandbox and
 *          no explicit `"sandbox": "off"`, every lane stays out and the
 *          heartbeat says why. A key revoked in the console stops the daemon
 *          at its next heartbeat.
 */

import { existsSync, readFileSync } from 'node:fs'
import { availableParallelism, freemem, loadavg } from 'node:os'
import { apiCall, type ApiResult } from '../cli-shared.js'
import { loadConfig, type CliConfig } from '../config.js'
import { MushiCliError } from '../errors.js'
import { tryLoadWorkerKey } from '../keychain.js'
import { detectPlatform, hashHostId, nodeHostIO, readMachineId, type HostIO } from '../runner/host.js'
import { onInterrupt } from '../signals.js'
import { MUSHI_CLI_VERSION } from '../version.js'
import { AGENT_UNAVAILABLE, agentSpec, isClaudeModel, LOCAL_AGENTS, type AgentSignIn, type LocalAgent } from '../commands/work-agents.js'
import { wrongRepoMessage } from '../commands/work-repo.js'
import type { WhoamiData } from '../cli-types.js'
import {
  checkAgentSignIn,
  checkCursorSignIn,
  classifyFailure,
  followUpOne,
  hostGitRun,
  runProc,
  workOne,
  type Api,
  type CursorSignIn,
  type LocalFollowupCandidate,
  type ReportDetail,
  type WorkOutcome,
} from '../commands/work.js'
import { CURSOR_CONFIRM_GRACE_MS, hostGate, memAvailableGb, pastStop, type MachineReadings } from './guards.js'
import { auditPass } from './audit.js'
import { repoOfRemote, resolveConflict } from './conflicts.js'
import { runFreshEyesClaim } from './fresh-eyes.js'
import { findCaptureSetup, runCaptureClaim } from './capture.js'
import { CAPTURE_EXPLORE_TAKE, type BranchCaptureTarget, type CaptureTarget, type WebCaptureTarget } from './capture-protocol.js'
import { runWebCaptureClaim } from './web-capture.js'
import { runBranchCaptureClaim } from './branch-capture.js'
import { runInfer, type InferResult, type InferTarget } from './infer.js'
import { createCursorLogin, spawnCursorLogin, type CursorLogin } from './cursor-login.js'
import { createAccountRouter, type AccountRouter, type Choice, type Pool } from './cursor-accounts.js'
import { openSandbox, type RunFn, type Sandbox, type SandboxSetting, type SandboxState } from './sandbox.js'
import { BROWSER_INSTALL_COMMAND, captureBrowserCheck, type CaptureBrowserCheck } from './capture-browser.js'
import { createAgentWatch, fallbackLine, laneAgentFor, parseModelList, type AgentFallback, type AgentWatch } from './lane-agent.js'
import {
  cleanLine,
  cursorCheckResult,
  ghCheckResult,
  maskEmail,
  newRun,
  pushLog,
  runStatus,
  setStage,
  slotStatus,
  type CursorCheckResult,
  type GhCheckResult,
  type RunKind,
  type RunTrack,
} from './telemetry.js'
import {
  loadWorkerConfig,
  parseClaim,
  parseHeartbeatAnswer,
  WORKER_KEY_PATH,
  type FreshEyesTarget,
  type HostGuards,
  type LaneConfig,
  type LocalLane,
  type WorkerConfig,
} from './protocol.js'

/** Heartbeat period; the server's lease (45 min) outlives many missed beats. */
const HEARTBEAT_MS = 60_000
/** A lane with nothing to take asks again after this long (lane-v4 slept 900 s). */
const IDLE_MS = 15 * 60_000
/** After a transient error (network, a 5xx). */
const BACKOFF_MS = 2 * 60_000
/**
 * After runs the machine failed (infra), or the agent account refused, the
 * lane waits before it claims again: the first such failure retries at once
 * (the server requeues it at the front, once), then 1, 2, 4 … 30 min. Without it a spent
 * Cursor plan turned every lane into a 14-second claim-fail loop (2026-10-31:
 * 251 audit claims in an hour, all "Increase limits").
 */
const INFRA_BACKOFF_MS = 60_000
const INFRA_BACKOFF_MAX_MS = 30 * 60_000
/**
 * The agent account would not run (spent usage, signed out): every lane on
 * the machine shares it, so every lane waits this long before it claims
 * again, instead of claiming report after report into the same failure
 * (2026-11-07: both Cursor keys spent, lanes kept claiming).
 */
const AGENT_UNAVAILABLE_WAIT_MS = 30 * 60_000
const GH_CHECK_MS = 5 * 60_000
const CURSOR_CHECK_MS = 20 * 60_000

type Call = <T>(path: string, init?: RequestInit) => Promise<ApiResult<T>>

/** What the machine reads before each pass: the gate's inputs, and what the console shows about them. */
type HostReadings = Omit<MachineReadings, 'agents'> & {
  /** The account and gh checks as they really answered, with when (ms since epoch, this machine's clock). */
  checks?: {
    /**
     * `cursor-agent status`, and only that: the machine's own check on a Cursor
     * machine, or Cursor's check beside the default on a Claude Code machine
     * where cursor-agent is installed (`account`: the account the console named).
     */
    cursor?: AccountCheck & { account?: string }
    /** `claude auth status` on a Claude Code machine. Never filed under cursor. */
    claude?: AccountCheck
    gh?: { result: GhCheckResult; at: number; detail: string }
  }
  load1?: number | null
  cpus?: number | null
}

/** One agent's sign-in check as it really answered, with when (ms since epoch). */
type AccountCheck = { result: CursorCheckResult; at: number; detail: string }

/** @internal Exported for tests only. */
export interface DaemonDeps {
  call: Call
  workOne: typeof workOne
  followUpOne: typeof followUpOne
  readings: () => Promise<HostReadings>
  now: () => number
  log: (line: string) => void
  host: { hostId: string; hostname: string; platform: 'linux' | 'wsl2' | 'macos' | 'windows'; version: string }
  /** Called after a run ends, so the loop ticks again soon. */
  wake?: () => void
  /** P3 modes; default to the real runners. */
  resolveConflict?: typeof resolveConflict
  auditPass?: typeof auditPass
  /** owner/name of each lane's clone (its origin remote), by lane name; sent so conflict claims match the clone. */
  repos?: ReadonlyMap<string, string>
  /** The console asked for a new Cursor account check (heartbeat answer `recheckAccount`). */
  recheck?: () => void
  /** Lanes that could not start, with why (a clone that is not a git clone): registered, shown, never run. */
  notReady?: ReadonlyMap<string, string>
  /** The account the agents must run as; only its masked form leaves the machine. */
  cursorAccount?: string
  /** The console named another account (heartbeat answer `cursorAccount`): the readings expect it from now on. */
  setCursorAccount?: (account: string) => void
  /** "Switch account" from the console. Without it the daemon does not offer to switch (no `can: cursor_login`). */
  cursorLogin?: CursorLogin
  /** The machine's default coding agent (worker.json `agent`); default cursor. A lane may ask for another (ADR 0080). */
  agent?: LocalAgent
  /** The sign-in of the agents that are not the default, and Cursor's model list (lane-agent.ts). Without it they count as unclear (never blocked). */
  agentWatch?: AgentWatch
  /** Runs a first-time user test the console queued. Without it the daemon does not offer to take them. */
  freshEyes?: (t: FreshEyesTarget, o: { projectId: string; signal: AbortSignal; log: (line: string) => void }) => Promise<JobOutcome>
  /** Takes a Screens capture on this machine's emulator (ADR 0079). Without it the daemon does not offer to take them. */
  capture?: (t: CaptureTarget, o: { claimId: string; projectId: string; repoDir: string; signal: AbortSignal; log: (line: string) => void }) => Promise<JobOutcome>
  /** Takes a website's signed-in pages in this machine's browser (ADR 0110). Without it the daemon does not offer to take them. */
  webCapture?: (t: WebCaptureTarget, o: { projectId: string; repoDir: string; signal: AbortSignal; log: (line: string) => void }) => Promise<JobOutcome>
  /** Scores a fix's screens on its branch in the sandbox (ADR 0112). Only with the bubblewrap sandbox: the branch is AI-written code. */
  branchCapture?: (t: BranchCaptureTarget, o: { projectId: string; repoDir: string; signal: AbortSignal; log: (line: string) => void }) => Promise<JobOutcome>
  /** The browser web and branch captures need (capture-browser.ts), read each heartbeat: the console says when it is missing. */
  browserCheck?: () => CaptureBrowserCheck
  /**
   * Answers a shadow run on this machine's model server (local models P0,
   * worker.json `localModels`). Without it the daemon does not offer to take them.
   */
  infer?: (t: InferTarget, o: { signal?: AbortSignal }) => Promise<InferResult>
  /** Where agents and repo code run (ADR 0087). Without one no run starts: each fails at once as the machine's. */
  sandbox?: Sandbox
  /** What the heartbeat says about the sandbox: on, off on purpose, or none (and why). */
  sandboxStatus?: SandboxStatus
  /**
   * The machine's Cursor accounts (worker.json `cursorAccounts`, ADR 0109):
   * each new Cursor run goes to the account the router picks, on that
   * account's key. Without it every Cursor run uses the machine's one sign-in.
   */
  accounts?: AccountRouter
}

/** The Cursor account a run bills (ADR 0109), and the pool and model it was chosen for. */
interface RunAccount {
  id: string
  pool: Pool
  model: string | null | undefined
}

/** The heartbeat's `sandbox` field (ADR 0087). */
interface SandboxStatus {
  state: SandboxState
  /** One plain line: what protects the machine, or why nothing does and how to fix it. */
  detail: string
}

/** @internal Exported for tests only. The problem a lane shows when the machine has no sandbox and no opt-out. */
export function noSandboxProblem(why: string, fix: string): string {
  return `No sandbox for coding agents on this machine (${why}), so this lane takes no work. ${fix}`
}

/** What a P3 run reports back (conflicts and audit). */
interface JobOutcome {
  result: string
  failureKind?: 'infra' | 'code'
  detail: string
  headAfter?: string
}

interface ClaimFromServer {
  id: string
  laneId: string
  model: string | null
  report: ReportDetail
  earlier: Array<{ createdAt: string | null; prUrl: string | null; verdict: string | null; summary: string | null; findings: Array<{ severity?: string; file?: string; issue?: string }>; note: string | null }>
}

interface LaneRuntime {
  local: LocalLane
  serverId: string | null
  config: LaneConfig | null
  /** The agent the console set for this lane (ADR 0080); null = the machine's default. */
  wantAgent: LocalAgent | null
  /** The console set this lane to "Captures only": no code runs on it, review follow-ups included. */
  capturesOnly: boolean
  /** The agent its next run uses, and why it is not the one it asked for. */
  runsOn: LocalAgent
  fallback: AgentFallback | null
  running: Map<string, AbortController>
  followup: boolean
  nextClaimAt: number
  nextFollowupAt: number
  /** Machine-side failures in a row; any other ending resets it. */
  infraStreak: number
  /** When this lane last got an agent space (a run, job or follow-up started); 0 = never. Drives fairOrder. */
  servedAt: number
  state: string
  /** The state the last heartbeat sent, and since when (for "waited 3 h for an agent space"). */
  seenState: string
  stateAt: number
  /** Runs in flight, by claim id (or `followup-<fix>`): stage, ages, model, last log lines. */
  tracks: Map<string, RunTrack>
  counters: { runs: number; prs: number; pushes: number; timeouts: number; errors: number; idle: number; agentMs: number }
  last: string
}

/**
 * @internal Exported for tests only. The order lanes ask for an agent space in
 * on each tick: the lane served longest ago first (never served first), config
 * order on ties. A fixed order let the first lanes in worker.json take every
 * freed space: on 2026-11-16, with 17 lanes and 2 agents, mushi-mushi ran 5
 * times in a row while glot.it, tsumagoi, yen-yen and HHTP waited 100 minutes.
 */
export function fairOrder<T extends { servedAt: number }>(lanes: readonly T[]): T[] {
  return lanes
    .map((lane, i) => ({ lane, i }))
    .sort((a, b) => a.lane.servedAt - b.lane.servedAt || a.i - b.i)
    .map((x) => x.lane)
}

/** @internal Exported for tests only. How long a lane waits after `streak` machine-side failures in a row. */
export function infraBackoffMs(streak: number): number {
  return streak <= 1 ? 0 : Math.min(INFRA_BACKOFF_MS * 2 ** (streak - 2), INFRA_BACKOFF_MAX_MS)
}

/** @internal Exported for tests only. A run the machine or the agent account failed, not the code. */
export function machineFailed(result: string, failureKind: 'infra' | 'code' | undefined, detail: string): boolean {
  return (result === 'failed' && failureKind === 'infra') || AGENT_UNAVAILABLE.test(detail)
}

/**
 * @internal Exported for tests only. The model a lane's run gets. Lane models
 * are set in the console for Cursor (grok-4.7-xhigh, gpt-5); handed to Claude
 * Code, every run would fail, so a claude worker uses only Claude model ids
 * and otherwise Claude Code's own default.
 */
export function modelFor(agent: LocalAgent, model: string | null | undefined): string | undefined {
  if (!model) return undefined
  // Claude Code's bare aliases are not Cursor ids: a lane that runs on Cursor uses Cursor's default (ADR 0080).
  if (agent === 'cursor') return /^(?:opus|sonnet|haiku|fable)$/i.test(model) ? undefined : model
  return !isClaudeModel(model) ? undefined : model
}

/** Heartbeats in a row on which the server must refuse the key before the worker stops for good. */
const KEY_REFUSALS_TO_STOP = 3

/** @internal Exported for tests only. The local worker's state machine; `tick()` is one heartbeat and one pass over the lanes. */
export function createDaemon(cfg: WorkerConfig, deps: DaemonDeps) {
  const lanes: LaneRuntime[] = cfg.lanes.map((local) => ({
    local,
    serverId: null,
    config: null,
    wantAgent: null,
    capturesOnly: false,
    runsOn: deps.agent ?? 'cursor',
    fallback: null,
    running: new Map(),
    followup: false,
    nextClaimAt: 0,
    nextFollowupAt: 0,
    infraStreak: 0,
    servedAt: 0,
    state: deps.notReady?.has(local.name) ? 'not-ready' : 'starting',
    seenState: '',
    stateAt: deps.now(),
    tracks: new Map(),
    counters: { runs: 0, prs: 0, pushes: 0, timeouts: 0, errors: 0, idle: 0, agentMs: 0 },
    last: '',
  }))
  /**
   * Per app: no lane of this machine lists its follow-ups again before this
   * time, after one lane's list came back empty. Each lane listed on its own
   * before, so two lanes on one app (a fix lane and a followups lane) read the
   * same empty list twice every IDLE_MS: 48 lists an hour for 12 lanes on 7
   * apps (2026-11-30), each one two edge invocations. A list with work in it
   * is not shared: the lane that got it starts the round as before.
   */
  const followupsEmptyUntil = new Map<string, number>()
  let guards: HostGuards | null = null
  let hostState = 'starting'
  let hostSeenState = ''
  let hostStateAt = deps.now()
  let waitWhy: string | null = null
  let lastReadings: HostReadings | null = null
  let stopped: string | null = null
  /** The account the agents must run as: worker.json's, until the console names another. */
  let account = deps.cursorAccount
  const agent: LocalAgent = deps.agent ?? 'cursor'
  /** The sandbox every run gets; a run without one fails as the machine's (the lanes are kept out before that). */
  const box = (): Sandbox => {
    if (!deps.sandbox) throw new MushiCliError('E_INTERNAL', 'no sandbox on this machine; coding lanes take no work')
    return deps.sandbox
  }
  /** Run models the agent cannot use, said once each. */
  const model = (m: string | null | undefined, a: LocalAgent = agent): string | undefined => {
    const use = modelFor(a, m)
    if (m && !use) once(`model:${a}:${m}`, null, `the lane model ${m} is not a ${agentSpec(a).label} model; using ${agentSpec(a).label}'s default`)
    return use
  }
  /**
   * ADR 0109: the sandbox a run on this Cursor account gets (its key, nothing
   * else). Throws inside the run, so the claim fails as the machine's.
   */
  const boxFor = (acct: RunAccount | null): Sandbox => {
    const b = box()
    if (!acct) return b
    const key = deps.accounts?.keyFor(acct.id)
    if (!key) throw new MushiCliError('E_INTERNAL', `the Cursor account ${acct.id} has no key on this machine any more`)
    if (!b.forCursorKey) throw new MushiCliError('E_INTERNAL', 'this sandbox cannot run Cursor on a chosen account')
    return b.forCursorKey(key)
  }
  /** The account for a new Cursor run, or why none can take it. Null when the machine routes nothing (one sign-in, or not Cursor). */
  const chooseAccount = (runAgent: LocalAgent, runModel: string | null | undefined): { acct: RunAccount } | { wait: Extract<Choice, { ok: false }> } | null => {
    if (!deps.accounts || runAgent !== 'cursor') return null
    const ch = deps.accounts.choose(runModel)
    if (!ch.ok) return { wait: ch }
    accountWhy = null
    return { acct: { id: ch.id, pool: ch.pool, model: runModel } }
  }
  /** Why no account can take a run, last said (shown as the machine's wait reason when every lane waits for one). */
  let accountWhy: string | null = null
  /** A lane waits for an account: not a failure, so no backoff; it asks again when one frees up (at most IDLE_MS). */
  function accountWait(lane: LaneRuntime, now: number, wait: Extract<Choice, { ok: false }>): void {
    const at = wait.retryAt ?? now + IDLE_MS
    lane.nextClaimAt = Math.max(lane.nextClaimAt, Math.min(now + IDLE_MS, Math.max(now + 60_000, at)))
    if (!lane.running.size && !lane.followup) lane.state = 'account-wait'
    accountWhy = wait.why
    once(`account-wait:${lane.local.name}:${wait.why.replace(/\d/g, '')}`, lane, `waiting for a Cursor account: ${wait.why}`)
  }
  /**
   * A run on a chosen account ended with the account refusing: that account
   * is set aside (cursor-accounts.ts R7) and the next run goes to another.
   * True when the refusal belongs to the account, so the lanes do not wait and
   * the lane's machine-failure streak does not grow.
   */
  const accountRefused = (acct: RunAccount | null, unavailable: boolean, text: string): boolean => {
    if (!acct || !unavailable || !deps.accounts) return false
    deps.accounts.refused(acct.id, text, acct)
    return true
  }
  /** Per agent: no claims on it before this time (it ran out of usage or was signed out, ADR 0080). */
  const agentDownUntil = new Map<LocalAgent, number>()
  /** Each agent's sign-in: the machine's own from its readings, the others from the watch. Unclear never blocks. */
  const ready = (a: LocalAgent): AgentSignIn => (a === agent ? (lastReadings?.cursor ?? 'unknown') : (deps.agentWatch?.ready(a) ?? 'unknown'))
  const pick = (want: LocalAgent | null) => laneAgentFor(want, agent, ready, (a) => agentDownUntil.get(a) ?? 0, deps.now())
  /** The agent this lane's next run uses: the one it asked for, or the machine's default with the reason said once. */
  const laneAgent = (lane: LaneRuntime, want: LocalAgent | null = lane.wantAgent): LocalAgent => {
    const r = pick(want)
    if (r.fallback && want) once(`fallback:${lane.local.name}:${want}:${r.fallback}`, lane, fallbackLine(want, agent, r.fallback))
    lane.runsOn = r.agent
    lane.fallback = r.fallback
    return r.agent
  }
  const reported = new Set<string>()
  const pending = new Set<Promise<void>>()

  const agents = () => lanes.reduce((n, l) => n + l.running.size + (l.followup ? 1 : 0), 0)
  const say = (lane: LaneRuntime | null, line: string) => deps.log(`${new Date(deps.now()).toISOString().slice(11, 16)} ${lane ? lane.local.name : 'worker'}: ${line}`)
  const once = (key: string, lane: LaneRuntime | null, line: string) => {
    if (reported.has(key)) return
    reported.add(key)
    say(lane, line)
  }
  const api: Api = async <T>(path: string, init?: RequestInit) => {
    const r = await deps.call<T>(path, init)
    if (!r.ok) throw new MushiCliError('E_API_ERROR', `${path}: ${r.error.code} ${r.error.message}`)
    return r.data
  }
  const refusedByKey = (r: ApiResult<unknown>) => !r.ok && (r.httpStatus === 401 || (r.httpStatus === 403 && /REVOKED|INVALID_API_KEY|WORKER_KEY_REQUIRED|INSUFFICIENT_SCOPE/.test(r.error.code)))
  /** A 403 that names a revoke or a missing scope is a decision someone made in the console: stop at once. */
  const revokedForSure = (r: ApiResult<unknown>) => !r.ok && r.httpStatus === 403 && /REVOKED|WORKER_KEY_REQUIRED|INSUFFICIENT_SCOPE/.test(r.error.code)
  // A bare 401 can be the server failing to look the key up: on 2026-10-30 a
  // one-second gateway error answered INVALID_API_KEY, this worker stopped
  // for good and stayed offline 11 hours. It now stops only after the key is
  // refused on KEY_REFUSALS_TO_STOP heartbeats in a row.
  let keyRefusals = 0
  /** The first meter reads are awaited, so the first claims already know which account has room. */
  let firstAccountRead = true

  function stopAll(why: string): void {
    stopped = why
    for (const l of lanes) for (const ac of l.running.values()) ac.abort()
    say(null, `stopping: ${why}`)
  }

  /** Seconds a lane's state has lasted, as of this heartbeat. */
  function stateSec(lane: LaneRuntime, now: number): number {
    if (lane.state !== lane.seenState) {
      lane.seenState = lane.state
      lane.stateAt = now
    }
    return Math.round((now - lane.stateAt) / 1000)
  }

  /** What the console shows about the machine beyond lane-v4's counters (worker/telemetry.ts). */
  function hostTelemetry(now: number) {
    if (hostState !== hostSeenState) {
      hostSeenState = hostState
      hostStateAt = now
    }
    const c = lastReadings?.checks
    const age = (at: number) => Math.max(0, Math.round((now - at) / 1000))
    const notReady = [...(deps.notReady ?? new Map<string, string>())].map(([lane, problem]) => ({ lane, problem: cleanLine(problem) ?? 'it could not start' }))
    return {
      stateSec: Math.round((now - hostStateAt) / 1000),
      ...(lastReadings?.load1 != null ? { load1: Math.round(lastReadings.load1 * 10) / 10 } : {}),
      ...(lastReadings?.cpus ? { cpus: lastReadings.cpus } : {}),
      ...(waitWhy ? { waitWhy } : {}),
      checks: {
        // Each agent's check under its own name: a Claude Code sign-in never reads as the Cursor account.
        ...(c?.cursor
          ? {
              cursor: {
                result: c.cursor.result,
                ageSec: age(c.cursor.at),
                detail: cleanLine(c.cursor.detail) ?? '',
                account: agent === 'cursor' ? (account ? maskEmail(account) : null) : c.cursor.account ? maskEmail(c.cursor.account) : null,
              },
            }
          : {}),
        ...(c?.claude ? { claude: { result: c.claude.result, ageSec: age(c.claude.at), detail: cleanLine(c.claude.detail) ?? '' } } : {}),
        ...(c?.gh ? { gh: { result: c.gh.result, ageSec: age(c.gh.at), detail: cleanLine(c.gh.detail) ?? '' } } : {}),
        // Web and fix-branch Screens captures need Playwright's Chromium on this machine (2026-12-05, overseas-ci).
        ...browserReport(),
        ...(notReady.length ? { notReady } : {}),
      },
      // Which lane holds each agent space, and in which stage.
      slots: lanes.flatMap((l) => [...l.tracks.values()].map((t) => slotStatus(l.local.name, t, now))),
    }
  }

  /** The capture browser check for the heartbeat; a check that throws sends nothing (missing is not failing). */
  function browserReport(): { browser?: CaptureBrowserCheck } {
    if (!deps.browserCheck) return {}
    try {
      const b = deps.browserCheck()
      return { browser: { result: b.result, detail: cleanLine(b.detail) ?? '' } }
    } catch {
      return {}
    }
  }

  /** The run folders' size for the heartbeat, in GB to one decimal (measured off the heartbeat path). */
  function sandboxDisk(): { diskGb?: number; diskCapGb?: number } {
    const d = deps.sandbox?.disk?.()
    if (!d) return {}
    return { diskGb: Math.round((d.bytes / 1024 ** 3) * 10) / 10, diskCapGb: Math.round((d.capBytes / 1024 ** 3) * 10) / 10 }
  }

  function heartbeatBody() {
    const now = deps.now()
    return {
      // `takes`: the claim kinds beyond the lanes' modes this daemon runs (a closed list on the server).
      // `can`: what this daemon does when the console asks (a closed list on the server).
      // `lane_agent`: this daemon runs the agent each lane asks for (ADR 0080).
      // fix_together: this CLI fixes several queued reports in one pull request (ADR 0111).
      // continue_pr: it continues an open pull request with what a person asked for, and keeps a long text whole (MB-007).
      host: { ...deps.host, takes: [...(deps.freshEyes ? ['fresh_eyes', 'fresh_eyes_persona'] : []), ...(deps.capture ? ['screens_capture'] : []), ...(deps.webCapture ? ['screens_web', CAPTURE_EXPLORE_TAKE] : []), ...(deps.branchCapture ? ['screens_branch'] : []), ...(deps.infer ? ['local_infer'] : []), 'fix_together', 'person_answer', 'continue_pr'], can: [...(deps.cursorLogin ? ['cursor_login'] : []), 'lane_agent'] },
      status: {
        state: hostState,
        // Which coding agent the lanes run, so the console names its account (not always Cursor).
        agent: deps.agent ?? 'cursor',
        agents: agents(),
        ...(guards ? { maxAgents: guards.max_agents } : {}),
        ...(lastReadings?.memAvailableGb != null ? { memAvailableGb: lastReadings.memAvailableGb } : {}),
        ...(lastReadings?.ghRemaining != null ? { ghRemaining: lastReadings.ghRemaining } : {}),
        ...(lastReadings ? { cursor: lastReadings.cursor } : {}),
        ...hostTelemetry(now),
        // The other agents' sign-in and the Cursor account's models, so the console offers what this machine runs (ADR 0080).
        ...(deps.agentWatch ? deps.agentWatch.report(now) : {}),
        // The switch the console asked for, with its approve link while that is the step: the server keeps it for the owner only.
        ...(deps.cursorLogin?.report() ? { cursorLogin: deps.cursorLogin.report() } : {}),
        // Where the agents run (ADR 0087): the console shows it in plain words.
        ...(deps.sandboxStatus ? { sandbox: { state: deps.sandboxStatus.state, detail: cleanLine(deps.sandboxStatus.detail) ?? '', ...sandboxDisk() } } : {}),
        // ADR 0109: each Cursor account's meter and state (ids and masked e-mails, never a key).
        ...(deps.accounts ? { accounts: deps.accounts.report() } : {}),
      },
      lanes: lanes.map((l) => {
        const { agentMs, ...counts } = l.counters
        return {
          name: l.local.name,
          projectId: l.local.projectId,
          status: { state: l.state, ...counts, agentMin: Math.round(agentMs / 60_000), last: cleanLine(l.last) ?? '', stateSec: stateSec(l, now), inflight: [...l.tracks.values()].map((t) => runStatus(t, now)), agent: l.runsOn, ...(l.fallback ? { agentFallback: l.fallback } : {}) },
          ...(l.local.initial ? { initial: l.local.initial } : {}),
          ...(deps.repos?.get(l.local.name) ? { repo: deps.repos.get(l.local.name) } : {}),
        }
      }),
      claims: lanes.flatMap((l) => [...l.running.keys()]),
    }
  }

  /** Count machine-side failures in a row and hold the lane's next claim back accordingly. */
  function afterRun(lane: LaneRuntime, failedOnMachine: boolean, agentDown = false, runAgent: LocalAgent = agent): void {
    if (agentDown) {
      // One account serves every lane on that agent: all of them wait, not just this one. A lane
      // that asked for another agent than the machine's default runs on the default meanwhile.
      const until = deps.now() + AGENT_UNAVAILABLE_WAIT_MS
      agentDownUntil.set(runAgent, until)
      for (const l of lanes) {
        if (pick(l.wantAgent).agent !== runAgent) continue
        l.nextClaimAt = Math.max(l.nextClaimAt, until)
        l.nextFollowupAt = Math.max(l.nextFollowupAt, until)
      }
      say(lane, `  the ${agentSpec(runAgent).label} agent could not run (out of usage or signed out): no lane claims for ${AGENT_UNAVAILABLE_WAIT_MS / 60_000} min`)
    }
    if (!failedOnMachine) {
      lane.infraStreak = 0
      return
    }
    lane.infraStreak++
    const wait = infraBackoffMs(lane.infraStreak)
    if (wait === 0) return
    lane.nextClaimAt = Math.max(lane.nextClaimAt, deps.now() + wait)
    say(lane, `  the machine or the agent account failed ${lane.infraStreak} time${lane.infraStreak === 1 ? '' : 's'} in a row: next claim in ${Math.round(wait / 60_000)} min`)
  }

  function startRun(lane: LaneRuntime, claim: ClaimFromServer, runAgent: LocalAgent = agent, acct: RunAccount | null = null): void {
    const ac = new AbortController()
    lane.running.set(claim.id, ac)
    lane.state = 'working'
    const t0 = deps.now()
    lane.servedAt = t0
    const runModel = model(claim.model ?? lane.config?.model, runAgent)
    const track = newRun(claim.id, 'fix', { reportId: claim.report.id, model: runModel, now: t0, stage: 'prepare' })
    if (acct) {
      track.account = acct.id
      deps.accounts?.begin(acct.id)
    }
    lane.tracks.set(claim.id, track)
    say(lane, `claimed ${claim.report.id.slice(0, 8)}: ${(claim.report.summary ?? '').slice(0, 80)}${acct ? ` (on Cursor account ${acct.id})` : ''}`)
    const run = (async () => {
      let out: WorkOutcome
      try {
        out = await deps.workOne(api, claim.report, {
          repoDir: lane.local.repoDir,
          agent: runAgent,
          model: runModel,
          log: (l) => {
            pushLog(track, l)
            say(lane, l.trim())
          },
          earlier: claim.earlier,
          signal: ac.signal,
          onStage: (stage) => setStage(track, stage, deps.now()),
          sandbox: boxFor(acct),
          identity: { hostId: deps.host.hostId, laneId: claim.laneId, model: runModel ?? null },
        })
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        out = { reportId: claim.report.id, result: 'failed', failureKind: classifyFailure(message, 'prepare'), outcome: `failed: ${message}` }
      }
      lane.counters.runs++
      lane.counters.agentMs += deps.now() - t0
      if (out.result === 'pr_opened') lane.counters.prs++
      if (out.result === 'timeout') lane.counters.timeouts++
      if (out.result === 'failed') lane.counters.errors++
      lane.last = `${claim.report.id.slice(0, 8)} → ${out.outcome}`.slice(0, 160)
      say(lane, `  → ${out.outcome}${out.prUrl ? ` ${out.prUrl}` : ''}`)
      const spent = accountRefused(acct, out.agentUnavailable === true, out.outcome)
      afterRun(lane, !spent && machineFailed(out.result, out.failureKind, out.outcome), !spent && out.agentUnavailable === true, runAgent)
      const done = await deps.call<{ requeued: boolean }>(`/v1/worker/claims/${claim.id}/done`, {
        method: 'POST',
        body: JSON.stringify({
          outcome: out.result,
          failureKind: out.result === 'failed' ? (out.failureKind ?? 'code') : null,
          fixId: out.fixId ?? null,
          prUrl: out.prUrl ?? null,
          // `gone`: the server closes the report with this as its team note.
          detail: (out.result === 'gone' && out.note ? out.note : out.outcome).slice(0, 1000),
          // ADR 0109: the account that paid, and whether it was spent (then the report goes back, uncounted).
          ...(acct ? { account: { id: acct.id, spent } } : {}),
          // ADR 0121: the agent and model that actually ran, which a fallback can make differ from the lane's.
          ranAs: { agent: runAgent, model: runModel ?? null },
        }),
      })
      if (!done.ok) say(lane, `  outcome not recorded: ${done.error.code} ${done.error.message}`)
      else if (done.data.requeued) say(lane, '  the machine failed, not the code: back at the front of the queue (once)')
    })()
      .catch((err: unknown) => say(lane, `  run error: ${err instanceof Error ? err.message : String(err)}`))
      .finally(() => {
        if (acct) deps.accounts?.end(acct.id)
        lane.running.delete(claim.id)
        lane.tracks.delete(claim.id)
        pending.delete(run)
        deps.wake?.()
      })
    pending.add(run)
  }

  /** A conflict or audit run: the same lease, counters and done call as a fix run. */
  /** Shadow runs go to the model server one at a time, whichever lane claimed them. */
  let inferChain: Promise<void> = Promise.resolve()

  /**
   * Answer one shadow run with the local model and post the answer. It is only
   * compared on the server; it never ends a claim, so `done` is not called.
   */
  function runInferJob(lane: LaneRuntime, jobId: string, t: InferTarget): void {
    const ask = deps.infer
    if (!ask) return
    say(lane, `local model shadow run: ${t.task} on ${t.model}`)
    const run1 = inferChain.then(async () => {
      try {
        const r = await ask(t, {})
        const posted = await deps.call<unknown>(`/v1/worker/infer/${jobId}/result`, { method: 'POST', body: JSON.stringify(r) })
        if (!posted.ok) say(lane, `  → shadow answer not stored: ${posted.error.code}`)
        else say(lane, `  → shadow ${r.error ? `answer not usable: ${r.error}` : 'answered'} (${r.latencyMs} ms)`)
      } catch (err) {
        say(lane, `  → shadow run failed: ${err instanceof Error ? err.message : String(err)}`.slice(0, 160))
      } finally {
        deps.wake?.()
      }
    })
    inferChain = run1
    pending.add(run1)
    void run1.finally(() => pending.delete(run1))
  }

  function startJob(
    lane: LaneRuntime,
    claimId: string,
    kind: RunKind,
    label: string,
    job: (signal: AbortSignal, log: (line: string) => void) => Promise<JobOutcome>,
    runAgent: LocalAgent = agent,
    acct: RunAccount | null = null,
    /** An agent run (conflict, audit): the agent and model that ran, sent with the outcome (ADR 0121). */
    ranAs: { agent: LocalAgent; model: string | null } | null = null,
  ): void {
    const ac = new AbortController()
    lane.running.set(claimId, ac)
    lane.state = 'working'
    const t0 = deps.now()
    lane.servedAt = t0
    const track = newRun(claimId, kind, { model: lane.config?.model ?? null, now: t0 })
    if (acct) {
      track.account = acct.id
      deps.accounts?.begin(acct.id)
    }
    lane.tracks.set(claimId, track)
    const log = (l: string) => {
      pushLog(track, l)
      say(lane, l.trim())
    }
    say(lane, label)
    const run = (async () => {
      let out: JobOutcome
      try {
        out = await job(ac.signal, log)
      } catch (err) {
        out = { result: 'failed', failureKind: 'infra', detail: err instanceof Error ? err.message : String(err) }
      }
      lane.counters.runs++
      lane.counters.agentMs += deps.now() - t0
      if (out.result === 'pushed') lane.counters.pushes++
      if (out.result === 'timeout') lane.counters.timeouts++
      if (out.result === 'failed') lane.counters.errors++
      lane.last = `${out.result}: ${out.detail}`.slice(0, 160)
      say(lane, `  → ${out.result}: ${out.detail}`)
      const unavailable = out.result === 'failed' && AGENT_UNAVAILABLE.test(out.detail)
      const spent = accountRefused(acct, unavailable, out.detail)
      afterRun(lane, !spent && machineFailed(out.result, out.failureKind, out.detail), !spent && unavailable, runAgent)
      const done = await deps.call<{ requeued: boolean }>(`/v1/worker/claims/${claimId}/done`, {
        method: 'POST',
        body: JSON.stringify({
          outcome: out.result,
          failureKind: out.result === 'failed' || out.result === 'timeout' ? (out.failureKind ?? 'code') : null,
          detail: out.detail.slice(0, 1000),
          ...(out.headAfter ? { headAfter: out.headAfter } : {}),
          ...(acct ? { account: { id: acct.id, spent } } : {}),
          ...(ranAs ? { ranAs } : {}),
        }),
      })
      if (!done.ok) say(lane, `  outcome not recorded: ${done.error.code} ${done.error.message}`)
    })()
      .catch((err: unknown) => say(lane, `  run error: ${err instanceof Error ? err.message : String(err)}`))
      .finally(() => {
        if (acct) deps.accounts?.end(acct.id)
        lane.running.delete(claimId)
        lane.tracks.delete(claimId)
        pending.delete(run)
        deps.wake?.()
      })
    pending.add(run)
  }

  /** Hand a claim back the lane cannot use (a kind it did not ask for, or one this CLI cannot read). */
  async function giveBack(lane: LaneRuntime, claimId: string | null, why: string): Promise<void> {
    once(`giveback:${lane.local.name}:${why}`, lane, `claim refused: ${why}`)
    if (claimId) {
      await deps.call(`/v1/worker/claims/${claimId}/done`, { method: 'POST', body: JSON.stringify({ outcome: 'skipped', failureKind: null, detail: `The worker could not use this claim: ${why}`.slice(0, 1000) }) })
    }
  }

  function startFollowup(lane: LaneRuntime, f: LocalFollowupCandidate, runAgent: LocalAgent = laneAgent(lane), acct: RunAccount | null = null): void {
    lane.followup = true
    const t0 = deps.now()
    lane.servedAt = t0
    // A follow-up holds an agent space like a claim does, so the console sees it too.
    const runId = `followup-${f.fixId.replace(/-/g, '').slice(0, 8).toLowerCase()}`
    const track = newRun(runId, 'followup', { model: lane.config?.model ?? null, now: t0, stage: 'prepare' })
    if (acct) {
      track.account = acct.id
      deps.accounts?.begin(acct.id)
    }
    lane.tracks.set(runId, track)
    say(lane, `follow-up ${f.prUrl ?? f.fixId}${acct ? ` (on Cursor account ${acct.id})` : ''}`)
    const followUpModel = model(lane.config?.model, runAgent)
    const run = Promise.resolve()
      .then(() =>
        deps.followUpOne(api, f, {
          repoDir: lane.local.repoDir,
          agent: runAgent,
          model: followUpModel,
          log: (l) => {
            pushLog(track, l)
            say(lane, l.trim())
          },
          onStage: (stage) => setStage(track, stage, deps.now()),
          sandbox: boxFor(acct),
          identity: { hostId: deps.host.hostId, laneId: lane.serverId, model: followUpModel ?? null },
        }),
      )
      .then((r) => {
        lane.counters.runs++
        if (/^pushed /.test(r.outcome)) lane.counters.pushes++
        if (/^failed/.test(r.outcome)) lane.counters.errors++
        lane.last = `follow-up → ${r.outcome}`.slice(0, 160)
        say(lane, `  → ${r.outcome}`)
        if (r.agentUnavailable && !accountRefused(acct, true, r.outcome)) afterRun(lane, true, true, runAgent)
      })
      .catch((err: unknown) => {
        lane.counters.errors++
        say(lane, `  follow-up error: ${err instanceof Error ? err.message : String(err)}`)
      })
      .finally(() => {
        if (acct) deps.accounts?.end(acct.id)
        lane.counters.agentMs += deps.now() - t0
        lane.followup = false
        lane.tracks.delete(runId)
        pending.delete(run)
        deps.wake?.()
      })
    pending.add(run)
  }

  async function laneStep(lane: LaneRuntime, now: number, g: HostGuards): Promise<void> {
    const c = lane.config
    if (deps.notReady?.has(lane.local.name)) {
      lane.state = 'not-ready'
      return
    }
    if (!lane.serverId || !c) {
      lane.state = 'stopped'
      return
    }
    if (pastStop(c.stop_at, now)) {
      lane.state = 'stopped'
      once(`stop:${lane.local.name}:${c.stop_at}`, lane, `past its stop date ${c.stop_at}; takes nothing new`)
      return
    }
    if (c.paused) {
      lane.state = lane.running.size ? 'working' : 'paused'
      return
    }
    if (c.drain) {
      lane.state = lane.running.size || lane.followup ? 'draining' : 'paused'
      return
    }
    // Follow-ups first, as lane-v4 did: they finish PRs already open. Conflict
    // and audit lanes open no PRs of their own, so they take none; nor does a
    // "Captures only" lane, which runs no code at all (2026-12-05).
    const takesFollowups = !lane.capturesOnly && (c.mode === 'fix' || c.mode === 'followups' || c.mode === 'skill')
    const appFollowupsAt = followupsEmptyUntil.get(lane.local.projectId) ?? 0
    if (takesFollowups && now >= lane.nextFollowupAt && now >= appFollowupsAt && !lane.followup && agents() < g.max_agents) {
      // ADR 0109: a follow-up runs on a Cursor account too; with none free it waits like a claim.
      const fuAgent = laneAgent(lane)
      const fuAccount = chooseAccount(fuAgent, model(c.model, fuAgent))
      // This machine and lane (release 5): the server judges their sandbox, not every machine of the key.
      const whoAsks = `?hostId=${encodeURIComponent(deps.host.hostId)}&laneId=${encodeURIComponent(lane.serverId)}`
      const listed = fuAccount && 'wait' in fuAccount ? null : await deps.call<{ fixes: LocalFollowupCandidate[] }>(`/v1/admin/projects/${lane.local.projectId}/local-followups${whoAsks}`)
      if (!listed) lane.nextFollowupAt = now + Math.min(IDLE_MS, 5 * 60_000)
      else if (listed.ok && listed.data.fixes.length > 0) startFollowup(lane, listed.data.fixes[0]!, fuAgent, fuAccount && 'acct' in fuAccount ? fuAccount.acct : null)
      else {
        lane.nextFollowupAt = now + (listed.ok ? IDLE_MS : BACKOFF_MS)
        if (listed.ok) followupsEmptyUntil.set(lane.local.projectId, lane.nextFollowupAt)
        if (!listed.ok) say(lane, `follow-ups not read: ${listed.error.code} ${listed.error.message}`)
      }
    }
    if (c.mode === 'followups') {
      lane.state = lane.followup ? 'working' : 'idle'
      return
    }
    while (!stopped && lane.running.size < c.concurrency && agents() < g.max_agents && now >= lane.nextClaimAt) {
      // ADR 0109: with Cursor accounts, claim nothing that no account could run (no claim, no failure).
      const preAgent = pick(lane.wantAgent).agent
      const pre = chooseAccount(preAgent, model(c.model, preAgent))
      if (pre && 'wait' in pre) {
        accountWait(lane, now, pre.wait)
        return
      }
      const r = await deps.call<{ claim: unknown; reason?: string }>('/v1/worker/claim', { method: 'POST', body: JSON.stringify({ laneId: lane.serverId }) })
      if (refusedByKey(r)) {
        if (revokedForSure(r)) stopAll(`the server refused this worker's key (${(r as { error: { code: string } }).error.code}); it was revoked or lost access`)
        else {
          // The heartbeat decides whether the key is really gone; this lane waits.
          lane.nextClaimAt = now + BACKOFF_MS
          lane.state = 'backoff'
          say(lane, `claim refused (${(r as { error: { code: string } }).error.code}); the next heartbeat checks the key again`)
        }
        return
      }
      if (!r.ok) {
        lane.counters.errors++
        lane.nextClaimAt = now + BACKOFF_MS
        lane.state = 'backoff'
        say(lane, `claim failed: ${r.error.code} ${r.error.message}`)
        return
      }
      if (!r.data.claim) {
        lane.counters.idle++
        lane.nextClaimAt = now + IDLE_MS
        if (!lane.running.size && !lane.followup) lane.state = 'idle'
        return
      }
      lane.counters.idle = 0
      const parsed = parseClaim(r.data.claim)
      const claimId = typeof (r.data.claim as { id?: unknown }).id === 'string' ? ((r.data.claim as { id: string }).id) : null
      if (!parsed.ok) {
        await giveBack(lane, claimId, parsed.message)
        lane.nextClaimAt = now + BACKOFF_MS
        return
      }
      const k = parsed.value
      // The claim names the lane's agent as the server saw it; the heartbeat's is the fallback (ADR 0080).
      const runAgent = laneAgent(lane, k.agent ?? lane.wantAgent)
      const jobModel = model(k.model ?? lane.config?.model, runAgent)
      // The claim may name another agent or model than the lane's: choose its account again (agent-run kinds only).
      const usesAgent = (k.kind === 'fix' && (c.mode === 'fix' || c.mode === 'skill')) || (k.kind === 'conflict' && c.mode === 'conflicts') || (k.kind === 'audit' && c.mode === 'audit')
      const routed = usesAgent ? chooseAccount(runAgent, jobModel) : null
      if (routed && 'wait' in routed) {
        await giveBack(lane, k.id, routed.wait.why)
        accountWait(lane, now, routed.wait)
        return
      }
      const acct = routed && 'acct' in routed ? routed.acct : null
      if (k.kind === 'fix' && k.continues && (c.mode === 'fix' || c.mode === 'skill')) {
        const t = k.continues
        startJob(lane, k.id, 'followup', `changes a person asked for on ${t.prUrl ?? t.branch}`, async (signal, log) => {
          const r = await deps.followUpOne(api, { fixId: t.fixId, prUrl: t.prUrl }, { repoDir: lane.local.repoDir, agent: runAgent, model: jobModel, log, signal, sandbox: boxFor(acct), earlier: [] }, t)
          if (r.headAfter) return { result: 'pushed', detail: r.outcome, headAfter: r.headAfter }
          if (/^failed/.test(r.outcome)) return { result: 'failed', failureKind: r.agentUnavailable ? 'infra' : 'code', detail: r.outcome }
          return { result: /^stopped/.test(r.outcome) ? 'stopped' : 'no_change', detail: r.outcome }
        }, runAgent, acct, { agent: runAgent, model: jobModel ?? null })
      } else if (k.kind === 'fix' && (c.mode === 'fix' || c.mode === 'skill')) {
        startRun(lane, k.raw as unknown as ClaimFromServer, runAgent, acct)
      } else if (k.kind === 'conflict' && c.mode === 'conflicts') {
        const t = k.conflict
        startJob(lane, k.id, 'conflict', `conflict ${t.repo}#${t.prNumber} (${t.headRef} at ${t.headSha.slice(0, 7)})`, (signal, log) =>
          (deps.resolveConflict ?? resolveConflict)(t, { repoDir: lane.local.repoDir, agent: runAgent, model: jobModel, log, signal, sandbox: boxFor(acct) }),
        runAgent, acct, { agent: runAgent, model: jobModel ?? null })
      } else if (k.kind === 'audit' && c.mode === 'audit') {
        startJob(lane, k.id, 'audit', `audit pass (${k.audit.findingsLeft} finding(s) left this hour)`, (signal, log) =>
          (deps.auditPass ?? auditPass)(api, k.id, { repoDir: lane.local.repoDir, laneName: lane.local.name, agent: runAgent, model: jobModel, reviewModel: model(k.audit.reviewModel, runAgent) ?? null, recheck: k.audit.recheck, propose: k.audit.propose, log, signal, sandbox: boxFor(acct) }),
        runAgent, acct, { agent: runAgent, model: jobModel ?? null })
      } else if (k.kind === 'fresh_eyes' && deps.freshEyes) {
        // Any lane of the app runs it: the test needs no clone. Never log the target (it can hold passwords).
        const run = deps.freshEyes
        const t = k.freshEyes
        startJob(lane, k.id, 'fresh_eyes', `first-time user test ${t.runId}`, (signal, log) => run(t, { projectId: lane.local.projectId, signal, log }))
      } else if (k.kind === 'capture' && k.capture.platform === 'web' && deps.webCapture) {
        // Any lane of the app takes it in this machine's browser. Never log the target (it can hold a password).
        const run = deps.webCapture
        const t = k.capture
        // An explore claim (ADR 0137) reads the code's routes from this lane's clone; they never leave the machine.
        startJob(lane, k.id, 'capture', t.explore ? `Screens explore ${t.runId}: up to ${t.explore.budget.maxStates} states` : `Screens signed-in pages ${t.runId}: ${t.pages.length} page(s)`, (signal, log) => run(t, { projectId: lane.local.projectId, repoDir: lane.local.repoDir, signal, log }))
      } else if (k.kind === 'capture' && k.capture.platform === 'branch' && deps.branchCapture) {
        // The lane's clone serves the fix's base and head in the sandbox. Never log the target (it can hold a password).
        const run = deps.branchCapture
        const t = k.capture
        startJob(lane, k.id, 'capture', `fix screens ${t.runId}: ${t.pages.length} page(s) of ${t.repo} at ${t.headSha.slice(0, 7)}`, (signal, log) => run(t, { projectId: lane.local.projectId, repoDir: lane.local.repoDir, signal, log }))
      } else if (k.kind === 'capture' && k.capture.platform === 'android' && deps.capture) {
        // Any lane of the app takes it on this machine's emulator. Never log the build address.
        const run = deps.capture
        const t = k.capture
        startJob(lane, k.id, 'capture', `Screens capture ${t.runId}: ${t.pages.length} screen(s) of ${t.appId}`, (signal, log) => run(t, { claimId: k.id, projectId: lane.local.projectId, repoDir: lane.local.repoDir, signal, log }))
      } else if (k.kind === 'infer' && deps.infer) {
        // A shadow run (local models P0): no agent, no clone, no agent slot. Never log the prompt.
        runInferJob(lane, k.id, k.infer)
      } else {
        await giveBack(lane, k.id, `a ${k.kind} claim for a lane in ${c.mode} mode`)
        lane.nextClaimAt = now + BACKOFF_MS
        return
      }
    }
    if (lane.running.size || lane.followup) lane.state = 'working'
    else if (agents() >= g.max_agents) lane.state = 'slot-wait'
  }

  async function tick(): Promise<void> {
    if (stopped) return
    const hb = await deps.call<unknown>('/v1/worker/heartbeat', { method: 'POST', body: JSON.stringify(heartbeatBody()) })
    if (refusedByKey(hb)) {
      const code = (hb as { error: { code: string } }).error.code
      keyRefusals++
      if (revokedForSure(hb) || keyRefusals >= KEY_REFUSALS_TO_STOP) {
        stopAll(`the server refused this worker's key (${code}) ${keyRefusals > 1 ? `${keyRefusals} times in a row` : ''}; it was revoked or lost access`.replace(/\s+;/, ';'))
        return
      }
      hostState = 'backoff'
      say(null, `the server refused this worker's key (${code}); checking again before stopping (${keyRefusals} of ${KEY_REFUSALS_TO_STOP})`)
      return
    }
    if (hb.ok) keyRefusals = 0
    if (!hb.ok) {
      hostState = 'backoff'
      say(null, `heartbeat failed: ${hb.error.code} ${hb.error.message}`)
      return
    }
    const parsed = parseHeartbeatAnswer(hb.data)
    if ('error' in parsed) {
      hostState = 'backoff'
      say(null, `heartbeat answer refused: ${parsed.error}`)
      return
    }
    const { answer, bad } = parsed
    for (const b of bad) once(`bad:${b}`, null, `lane settings refused (it stays idle): ${b}`)
    for (const r of answer.refused) once(`refused:${r.name}:${r.reason}`, null, `lane ${r.name} not registered: ${r.reason}`)
    guards = answer.guards
    if (answer.recheckAccount) deps.recheck?.()
    if (answer.cursorAccount && answer.cursorAccount !== account) {
      account = answer.cursorAccount
      deps.setCursorAccount?.(answer.cursorAccount)
      say(null, `the console set the Cursor account to ${maskEmail(answer.cursorAccount)}`)
    }
    if (answer.cursorLogin && account) deps.cursorLogin?.start(answer.cursorLogin.requestId, account)
    // ADR 0109: the console's order, caps and stops; then read the meters that are due (the first read is awaited).
    if (deps.accounts) {
      deps.accounts.setPolicy(answer.accountRouting)
      const reads = deps.accounts.poll()
      if (firstAccountRead) await reads
      firstAccountRead = false
    }
    for (const l of lanes) {
      const server = answer.lanes.find((s) => s.name === l.local.name && s.projectId === l.local.projectId)
      l.serverId = server?.id ?? null
      l.config = server?.config ?? null
      l.wantAgent = server?.agent ?? null
      l.capturesOnly = server?.capturesOnly === true
    }
    // A first-time user test waits for these lanes' app: ask now, not after the idle wait.
    for (const l of lanes) if (l.serverId && answer.wake.includes(l.serverId)) l.nextClaimAt = 0
    for (const id of answer.lost) {
      for (const l of lanes) {
        const ac = l.running.get(id)
        if (ac) {
          say(l, `lost the lease on claim ${id.slice(0, 8)}; stopping its agent`)
          ac.abort()
        }
      }
    }
    lastReadings = await deps.readings()
    deps.agentWatch?.poll(ready)
    // Which agent each lane runs, so the console shows a fallback before any claim.
    for (const l of lanes) laneAgent(l)
    // A switch of the Cursor account takes nothing new; the runs in flight finish first.
    if (deps.cursorLogin?.busy()) {
      if (hostState !== 'switching-account') say(null, 'waiting: switching the Cursor account (asked from the console)')
      hostState = 'switching-account'
      waitWhy = 'Switching the Cursor account (asked from the console)'
      for (const l of lanes) if (!l.running.size && !l.followup && !deps.notReady?.has(l.local.name)) l.state = 'switching-account'
      return
    }
    const gate = hostGate(guards, { ...lastReadings, agents: agents() })
    if (!gate.ok) {
      if (hostState !== gate.state) say(null, `waiting: ${gate.why}`)
      hostState = gate.state
      waitWhy = cleanLine(gate.why)
      for (const l of lanes) if (!l.running.size && !l.followup && !deps.notReady?.has(l.local.name)) l.state = gate.state
      return
    }
    waitWhy = null
    hostState = 'working'
    const now = deps.now()
    for (const l of fairOrder(lanes)) {
      if (stopped) break
      await laneStep(l, now, guards)
    }
    const resting = (st: string) => st === 'idle' || st === 'paused' || st === 'stopped' || st === 'not-ready'
    if (lanes.every((l) => resting(l.state))) hostState = 'idle'
    else if (accountWhy && lanes.every((l) => resting(l.state) || l.state === 'account-wait')) {
      // Every lane that wants work waits for a Cursor account: say why once, for the machine.
      hostState = 'account-wait'
      waitWhy = cleanLine(accountWhy)
    }
  }

  /** Stop taking work; the claims still running are told "stopped" (their fix rows close through workOne). */
  async function shutdown(signal: string): Promise<void> {
    stopped = stopped ?? `stopped by ${signal}`
    const open = lanes.flatMap((l) => [...l.running.keys()])
    await Promise.allSettled(
      open.map((id) =>
        deps.call(`/v1/worker/claims/${id}/done`, { method: 'POST', body: JSON.stringify({ outcome: 'stopped', failureKind: null, detail: `The worker stopped (${signal}) before the run finished.` }) }),
      ),
    )
  }

  return {
    tick,
    shutdown,
    /** Agents running now (a switch of the Cursor account waits for them). */
    agents,
    stopAll,
    get stopped() {
      return stopped
    },
    get hostState() {
      return hostState
    },
    lanes,
    /** Runs still in flight, for a clean exit and for tests. */
    settle: () => Promise.allSettled([...pending]),
  }
}

// ── The process ─────────────────────────────────────────────────────────────

/** @internal Exported for tests. This machine's id, hashed (the same value ci_runner_hosts uses); Windows reads MachineGuid. */
export function workerHostId(io: HostIO): string | null {
  if (io.platform === 'win32') {
    const out = io.exec('reg', ['query', 'HKLM\\SOFTWARE\\Microsoft\\Cryptography', '/v', 'MachineGuid'])
    const guid = out?.match(/MachineGuid\s+REG_SZ\s+([0-9a-fA-F-]{36})/)?.[1]
    return guid ? hashHostId(guid) : null
  }
  const raw = readMachineId(io)
  return raw ? hashHostId(raw) : null
}

/**
 * The worker key: MUSHI_WORKER_KEY, the OS keychain, then the 0600 file.
 * Never the CLI's own key: that one can merge pull requests.
 */
export function readWorkerKey(cliKey: string | undefined): string {
  const fromEnv = process.env['MUSHI_WORKER_KEY']?.trim()
  const key = fromEnv || tryLoadWorkerKey() || (existsSync(WORKER_KEY_PATH) ? readFileSync(WORKER_KEY_PATH, 'utf8').trim() : '')
  if (!key) throw new MushiCliError('E_AUTH_MISSING', 'No worker key (MUSHI_WORKER_KEY, the keychain, or ~/.config/mushi/worker.key).', 'mushi worker install')
  return assertWorkerKey(key, cliKey)
}

/** A Mushi key that is not the CLI's own. */
export function assertWorkerKey(key: string, cliKey: string | undefined): string {
  if (!/^mushi_[A-Za-z0-9_-]{8,128}$/.test(key)) throw new MushiCliError('E_INVALID_INPUT', 'The worker key does not look like a Mushi key (mushi_…).', 'mushi worker install')
  if (cliKey && key === cliKey) {
    throw new MushiCliError(
      'E_INVALID_INPUT',
      'The worker key is your CLI key. A worker key (worker:run) can only take reports and record their fixes; the CLI key can merge pull requests, so it never runs the daemon.',
      'mushi worker install (it creates a worker key)',
    )
  }
  return key
}

/**
 * @internal Exported for tests only. The sign-in, narrowed to one account when the worker config names it: a
 * clear "signed in" as anyone else counts as signed out (lane-v4 spent only
 * the worker account's credits this way). An unclear answer stays unclear.
 */
export function cursorStateFor(s: { state: CursorSignIn; output: string }, account: string | undefined): CursorSignIn {
  if (!account || s.state !== 'signed_in') return s.state
  return s.output.toLowerCase().includes(account.toLowerCase()) ? 'signed_in' : 'signed_out'
}

/**
 * @internal Exported for tests only. The machine's readings before each pass,
 * and the checks behind them as they really answered. The Cursor account check
 * runs in the background after the first one (it can take up to 3 minutes
 * under load and must not hold the heartbeat); `recheck()` starts one at the
 * next reading (the console's "Re-check the account").
 */
export function createHostReadings(o: {
  cursorAccount?: string
  /** The machine's default agent, whose check `checkCursor` runs (default cursor): it is filed under that agent's name. */
  agent?: LocalAgent
  /** On a Claude Code machine: Cursor's own last check (cursor-agent), reported beside the default's. */
  otherCursor?: () => (AccountCheck & { account?: string }) | undefined
  now: () => number
  log: (line: string) => void
  run?: typeof runProc
  checkCursor?: () => ReturnType<typeof checkCursorSignIn>
  memGb?: () => number
  load?: () => number
  cpus?: () => number
}) {
  const run = o.run ?? runProc
  const checkCursor = o.checkCursor ?? (() => checkCursorSignIn())
  let acct = o.cursorAccount
  const own: 'cursor' | 'claude' = o.agent === 'claude' ? 'claude' : 'cursor'
  const st = {
    ghAt: -Infinity,
    gh: null as number | null,
    cursorAt: -Infinity,
    cursor: 'unknown' as CursorSignIn,
    confirmedAt: null as number | null,
    first: true,
    asked: false,
    running: null as Promise<void> | null,
    checks: {} as NonNullable<HostReadings['checks']>,
  }
  const cursorCheck = (): Promise<void> => {
    if (st.running) return st.running
    st.cursorAt = o.now()
    st.running = checkCursor()
      .then((s) => {
        const at = o.now()
        st.cursor = cursorStateFor(s, acct)
        if (s.state === 'signed_in' && st.cursor === 'signed_out') o.log(`worker: the Cursor CLI is signed in, but not as ${acct ? maskEmail(acct) : 'the expected account'}; taking nothing new.`)
        if (st.cursor === 'signed_in') st.confirmedAt = at
        st.checks[own] = { result: cursorCheckResult(s, acct), at, detail: s.detail }
      })
      .catch((err: unknown) => {
        st.checks[own] = { result: 'unclear', at: o.now(), detail: err instanceof Error ? err.message : String(err) }
      })
      .finally(() => {
        st.running = null
      })
    return st.running
  }
  return {
    recheck(): void {
      st.asked = true
    },
    /** The console named another account: expect it, and check again at once. */
    setAccount(account: string): void {
      if (account === acct) return
      acct = account
      st.confirmedAt = null
      st.asked = true
    },
    async read(): Promise<HostReadings> {
      const now = o.now()
      if (now - st.ghAt >= GH_CHECK_MS) {
        const r = await run('gh', ['api', 'rate_limit', '--jq', '.resources.core.remaining'], { timeoutMs: 30_000 })
        // A hung or failed call is unknown, not an empty quota.
        st.gh = r.code === 0 && /^\d+$/.test(r.stdout.trim()) ? Number(r.stdout.trim()) : null
        st.ghAt = now
        const result = ghCheckResult(r)
        st.checks.gh = { result, at: o.now(), detail: result === 'signed_in' ? 'signed in' : r.timedOut ? 'gh did not answer in 30 s' : r.stderr.trim().split('\n')[0] ?? '' }
      }
      if (st.asked || now - st.cursorAt >= CURSOR_CHECK_MS) {
        st.asked = false
        const p = cursorCheck()
        // The first check is awaited, as before: nothing is claimed before the account is known.
        if (st.first) await p
      }
      st.first = false
      // A status call that timed out under load still counts as signed in for 2 h after the last confirmation.
      const t = o.now()
      const cursor = st.cursor === 'unknown' && st.confirmedAt !== null && t - st.confirmedAt < CURSOR_CONFIRM_GRACE_MS ? 'signed_in' : st.cursor
      const otherCursor = own === 'cursor' ? undefined : o.otherCursor?.()
      return {
        memAvailableGb: o.memGb ? o.memGb() : (memAvailableGb(process.platform === 'linux' ? nodeHostIO.readFile('/proc/meminfo') : null) ?? Math.floor(freemem() / 1024 ** 3)),
        ghRemaining: st.gh,
        gh: st.checks.gh?.result,
        cursor,
        checks: { ...st.checks, ...(otherCursor ? { cursor: otherCursor } : {}) },
        load1: (o.load ?? (() => loadavg()[0]!))(),
        cpus: (o.cpus ?? availableParallelism)(),
      }
    },
  }
}

/** @internal Exported for tests only. How to stop the daemon where it runs: Windows has no systemctl. */
export function stopHint(platform: NodeJS.Platform): string {
  if (platform === 'linux') return 'Stop with Ctrl-C or systemctl --user stop mushi-worker.'
  if (platform === 'win32') return 'Stop with Ctrl-C, or end its node.exe in Task Manager; `mushi worker revoke` removes it.'
  return 'Stop with Ctrl-C.'
}

export async function runDaemon(opts: { configPath?: string; agent?: LocalAgent; anyRepo?: boolean; sandbox?: SandboxSetting; cursorApiKey?: boolean } = {}): Promise<void> {
  const cfg = loadWorkerConfig(opts.configPath)
  // `mushi work --daemon --agent` wins over worker.json's `agent`.
  const agent: LocalAgent = opts.agent ?? cfg.agent ?? 'cursor'
  // Where agents and repo code run (ADR 0087), proved by its canary before any lane starts.
  const cursorApiKey = opts.cursorApiKey ?? cfg.cursorApiKey ?? false
  const opened = await openSandbox({
    setting: opts.sandbox ?? cfg.sandbox ?? 'auto',
    run: runProc,
    allowHosts: cfg.sandboxAllowHosts ?? [],
    passEnv: cfg.sandboxPassEnv ?? [],
    cursorApiKey,
    log: (l) => process.stdout.write(`worker: ${l}\n`),
  })
  const sandbox = opened.ok ? opened.sandbox : undefined
  // C2: say once why a machine without the sandbox may sit idle (the server holds the rest).
  if (sandbox?.state === 'off') process.stdout.write('worker: sandbox off: this machine takes only low-risk reports (no security report, no report that names no file, no code-read audit).\n')
  // ADR 0109: more than one Cursor account, each on its own key; each new Cursor run goes to one with room.
  const accounts = cfg.cursorAccounts?.length
    ? createAccountRouter({
        accounts: cfg.cursorAccounts,
        env: process.env,
        fetch: (url, init) => fetch(url, init),
        now: () => Date.now(),
        log: (l) => process.stdout.write(`${l}\n`),
      })
    : undefined
  if (accounts) {
    const missing = cfg.cursorAccounts!.filter((a) => !accounts.keyFor(a.id))
    process.stdout.write(`worker: ${cfg.cursorAccounts!.length} Cursor account(s); each new Cursor run goes to one with included usage left (ADR 0109).${missing.length ? ` No key set for: ${missing.map((a) => `${a.id} (${a.keyEnv})`).join(', ')}.` : ''}\n`)
  }
  const sandboxStatus: SandboxStatus = opened.ok ? { state: opened.sandbox.state, detail: opened.sandbox.summary } : { state: 'none', detail: `${opened.why}. ${opened.fix}` }
  process.stdout.write(`worker: sandbox: ${sandboxStatus.state === 'none' ? `none (${sandboxStatus.detail}); no lane takes work` : sandboxStatus.detail}\n`)
  // An agent's own commands (sign-in check, model list, Cursor login) run where its runs do: the sandbox keeps a sign-in of its own.
  // With Cursor accounts (ADR 0109), Cursor's own commands run on the key of the account next in line.
  const toolRun = (a: LocalAgent): RunFn => {
    if (a === 'cursor' && accounts && sandbox?.forCursorKey) {
      const ch = accounts.choose(null)
      const key = (ch.ok ? accounts.keyFor(ch.id) : null) ?? cfg.cursorAccounts!.map((x) => accounts.keyFor(x.id)).find(Boolean) ?? null
      if (key) return sandbox.forCursorKey(key).agentTool('cursor')
    }
    return sandbox ? sandbox.agentTool(a) : runProc
  }
  const cursorKeyCheck = cursorApiKey || !!accounts
  // A Cursor account and "Switch account" are Cursor's: a Claude Code worker checks `claude auth status` for its own lanes.
  const cursorAccount = agent === 'cursor' ? cfg.cursorAccount : undefined
  // ADR 0080: a lane may ask for Cursor on a Claude Code machine. Where cursor-agent is installed the
  // console can sign it in ("Use Cursor credits on this worker"), whatever the default.
  const cursorProbe = agent === 'cursor' ? null : await runProc('cursor-agent', ['--version'], { timeoutMs: 30_000 })
  const cursorInstalled = agent === 'cursor' || (cursorProbe !== null && !(cursorProbe.code === null && /\bENOENT\b/.test(cursorProbe.stderr)))
  let otherCursorAccount = agent === 'cursor' ? undefined : cfg.cursorAccount
  /** Cursor's own last check on a Claude Code machine, as it answered, for the heartbeat's `checks.cursor`. */
  let otherCursorCheck: (AccountCheck & { account?: string }) | undefined
  const agentWatch = createAgentWatch({
    checked: LOCAL_AGENTS.filter((a) => a !== agent),
    listed: cursorInstalled ? ['cursor'] : [],
    // Cursor on a Claude Code machine is narrowed to the account the console named, as on a Cursor machine.
    check: async (a) => {
      const s = await checkAgentSignIn(a, toolRun(a), undefined, { cursorApiKey: cursorKeyCheck })
      if (a === 'cursor' && cursorInstalled) {
        otherCursorCheck = { result: cursorCheckResult(s, otherCursorAccount), at: Date.now(), detail: s.detail, ...(otherCursorAccount ? { account: otherCursorAccount } : {}) }
      }
      return a === 'cursor' ? { ...s, state: cursorStateFor(s, otherCursorAccount) } : s
    },
    listModels: async () => {
      const r = await toolRun('cursor')('cursor-agent', ['models'], { timeoutMs: 60_000 })
      return r.code === 0 ? parseModelList(r.stdout) : null
    },
    now: () => Date.now(),
  })
  const cli = loadConfig()
  const key = readWorkerKey(cli.apiKey)
  const endpoint = cfg.endpoint ?? process.env['MUSHI_API_ENDPOINT'] ?? cli.endpoint
  if (!endpoint) throw new MushiCliError('E_INVALID_INPUT', 'No API endpoint: set "endpoint" in the worker config or run mushi login.', 'mushi worker install')
  const hostId = workerHostId(nodeHostIO)
  if (!hostId) throw new MushiCliError('E_INVALID_INPUT', 'Could not read a machine id on this host.', 'Linux and WSL2 need /etc/machine-id; Windows reads MachineGuid.')
  const platform = detectPlatform(nodeHostIO)

  // A machine that is not ready still starts and says so: the console shows it
  // (gh signed out waits on the gate; a lane whose clone is broken stays out).
  const gh = await runProc('gh', ['auth', 'status'], { timeoutMs: 30_000 })
  if (gh.code !== 0) process.stdout.write('worker: gh is not signed in on this machine; lanes take nothing until it is (run: gh auth login).\n')
  const repos = new Map<string, string>()
  const notReady = new Map<string, string>()
  const origins = new Map<string, string>()
  for (const lane of cfg.lanes) {
    const g = await hostGitRun('git', ['rev-parse', '--git-dir'], { cwd: lane.repoDir, timeoutMs: 30_000 })
    if (g.code !== 0) {
      process.stdout.write(`worker: lane ${lane.name}: ${lane.repoDir} is not a git clone; the lane stays out until it is (git clone <repo> ${lane.repoDir}, then restart).\n`)
      notReady.set(lane.name, 'Its folder on this machine is not a git clone (git rev-parse failed); clone the repo there and restart the worker')
      continue
    }
    // Which repository the clone is: conflict claims (ADR 0049) offer only its PRs.
    const origin = await hostGitRun('git', ['remote', 'get-url', 'origin'], { cwd: lane.repoDir, timeoutMs: 30_000 })
    const repo = origin.code === 0 ? repoOfRemote(origin.stdout) : null
    if (repo) repos.set(lane.name, repo)
    if (origin.code === 0 && origin.stdout.trim()) origins.set(lane.name, origin.stdout.trim())
  }
  // No sandbox and no explicit opt-out: every lane stays out, and the console says why and how to fix it.
  if (!opened.ok) for (const lane of cfg.lanes) if (!notReady.has(lane.name)) notReady.set(lane.name, noSandboxProblem(opened.why, opened.fix))

  const conf: CliConfig = { apiKey: key, endpoint }
  // A lane whose clone is not a repo the key's project is linked to stays out:
  // it would fix that project's reports in another app's repo (2026-11-11).
  // whoami answers for the key's own project only, so other lanes are not checked.
  if (!opts.anyRepo) {
    const who = await apiCall<WhoamiData>('/v1/sync/whoami', conf, {}, { timeoutMs: 30_000 })
    if (who.ok) {
      for (const lane of cfg.lanes) {
        if (notReady.has(lane.name) || lane.projectId !== who.data.project_id) continue
        const problem = wrongRepoMessage({
          projectName: who.data.project_name,
          projectId: who.data.project_id,
          repoUrls: who.data.repo_urls,
          origin: origins.get(lane.name) ?? null,
          repoDir: lane.repoDir,
        })
        if (!problem) continue
        process.stdout.write(`worker: lane ${lane.name}: ${problem.message} The lane stays out until it is fixed (or restart with --any-repo).\n`)
        notReady.set(lane.name, `Its clone is not a repo ${who.data.project_name || 'this project'} is linked to (${who.data.repo_urls!.join(', ')}); point the lane at a clone of one, or restart the worker with --any-repo`)
      }
    }
  }
  // Screens captures (ADR 0079): only with adb and an emulator this machine can start. Paths only, never a command line.
  const capture = findCaptureSetup(cfg.capture)
  process.stdout.write(capture.ok ? `worker: Screens captures on this machine (adb, AVD ${capture.setup.avd ?? 'started by its task'}).\n` : `worker: no Screens captures on this machine: ${capture.why}.\n`)
  // Web and fix-branch captures fail at once without Playwright's Chromium: say so at start, with the fix.
  const browser = captureBrowserCheck()
  if (browser.result === 'missing') process.stdout.write(`worker: web and fix-branch Screens captures will fail: ${browser.detail}. Install it as this user: ${BROWSER_INSTALL_COMMAND}\n`)
  let wake: () => void = () => undefined
  const readings = createHostReadings({
    ...(cursorAccount ? { cursorAccount } : {}),
    // The readings' sign-in gate holds whichever agent runs, checked where its runs happen; its check is filed under that agent's name.
    agent,
    checkCursor: () => checkAgentSignIn(agent, toolRun(agent), undefined, { cursorApiKey: cursorKeyCheck }),
    ...(agent === 'cursor' ? {} : { otherCursor: () => otherCursorCheck }),
    now: () => Date.now(),
    log: (l) => process.stdout.write(`${l}\n`),
  })
  // "Switch account" from the console. It counts the daemon's runs, which exist once the daemon does.
  const live = { agents: () => 0 }
  const cursorLogin = createCursorLogin({
    // In the sandbox the sign-in is the sandbox's own (ADR 0087).
    ...(sandbox?.state === 'bwrap'
      ? {
          logout: () => toolRun('cursor')('cursor-agent', ['logout'], { timeoutMs: 60_000 }),
          status: () => toolRun('cursor')('cursor-agent', ['status'], { timeoutMs: 120_000 }),
          login: () => spawnCursorLogin(sandbox.agentSpawn('cursor', 'cursor-agent', ['login'])),
        }
      : {}),
    now: () => Date.now(),
    log: (l) => process.stdout.write(`${l}\n`),
    activeRuns: () => live.agents(),
    onSignedIn: (a) => {
      if (agent === 'cursor') {
        readings.setAccount(a)
        readings.recheck()
      } else {
        otherCursorAccount = a
        agentWatch.recheck()
      }
    },
  })
  const daemon = createDaemon(cfg, {
    call: (path, init) => apiCall(path, conf, init, { timeoutMs: 30_000 }),
    workOne,
    followUpOne,
    readings: () => readings.read(),
    recheck: () => {
      readings.recheck()
      agentWatch.recheck()
    },
    notReady,
    ...(cursorAccount ? { cursorAccount } : {}),
    agent,
    agentWatch,
    // With Cursor accounts each one is a key: no sign-in switch (ADR 0109); the console sets their order instead.
    ...(accounts ? { accounts } : {}),
    ...(accounts
      ? {}
      : agent === 'cursor'
      ? { setCursorAccount: (a: string) => readings.setAccount(a), cursorLogin }
      : cursorInstalled
        ? {
            setCursorAccount: (a: string) => {
              otherCursorAccount = a
              agentWatch.recheck()
            },
            cursorLogin,
          }
        : {}),
    now: () => Date.now(),
    log: (l) => process.stdout.write(`${l}\n`),
    host: { hostId, hostname: nodeHostIO.hostname.split('.')[0]!.slice(0, 80) || 'host', platform, version: MUSHI_CLI_VERSION },
    ...(sandbox ? { sandbox } : {}),
    sandboxStatus,
    wake: () => wake(),
    repos,
    freshEyes: (t, o) => runFreshEyesClaim(t, { ...o, apiKey: key, endpoint }),
    // A website's signed-in pages (ADR 0110) need the same mushi-ux a first-time user test does.
    webCapture: (t, o) => runWebCaptureClaim(t, { ...o, apiKey: key, endpoint }),
    browserCheck: () => captureBrowserCheck(),
    // Shadow runs on this machine's own model server (local models P0); only with worker.json localModels.
    ...(cfg.localModels ? { infer: (t: InferTarget, o: { signal?: AbortSignal }) => runInfer(t, cfg.localModels!, o) } : {}),
    // A fix's branch screens (ADR 0112): only inside bubblewrap, where the branch's code meets no secret.
    ...(sandbox?.state === 'bwrap' ? { branchCapture: (t: BranchCaptureTarget, o: { projectId: string; repoDir: string; signal: AbortSignal; log: (line: string) => void }) => runBranchCaptureClaim(t, { ...o, apiKey: key, endpoint, sandbox }) } : {}),
    ...(capture.ok
      ? {
          capture: (t: CaptureTarget, o: { claimId: string; projectId: string; repoDir: string; signal: AbortSignal; log: (line: string) => void }) =>
            runCaptureClaim(t, {
              ...o,
              apiKey: key,
              endpoint,
              setup: capture.setup,
              freshApkUrl: async () => {
                const r = await apiCall<{ apkUrl: string }>(`/v1/worker/claims/${o.claimId}/apk`, conf, { method: 'POST', body: '{}' }, { timeoutMs: 30_000 })
                return r.ok ? r.data.apkUrl : null
              },
            }),
        }
      : {}),
  })
  live.agents = daemon.agents
  onInterrupt((signal) => daemon.shutdown(signal))
  process.stdout.write(`mushi worker: ${cfg.lanes.length} lane(s) on ${platform}, agent ${agentSpec(agent).label} (${agentSpec(agent).bin})${agent !== 'cursor' && cursorInstalled ? '; cursor-agent is installed too, for lanes the console sets to Cursor' : ''}; heartbeat every ${HEARTBEAT_MS / 1000} s. ${stopHint(process.platform)}\n`)

  while (!daemon.stopped) {
    await daemon.tick().catch((err: unknown) => process.stdout.write(`worker: tick failed: ${err instanceof Error ? err.message : String(err)}\n`))
    if (daemon.stopped) break
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, HEARTBEAT_MS)
      // A finished run ticks again in 5 s instead of waiting for the next beat.
      wake = () => {
        clearTimeout(timer)
        setTimeout(resolve, 5_000)
      }
    })
    wake = () => undefined
  }
  await daemon.settle()
  await sandbox?.close()
  if (daemon.stopped && !daemon.stopped.startsWith('stopped by')) {
    throw new MushiCliError('E_AUTH_MISSING', `The worker stopped: ${daemon.stopped}.`, 'Set it up again with mushi worker install, or check the Workers tab on /pipeline.')
  }
}
