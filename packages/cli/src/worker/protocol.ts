/**
 * FILE: packages/cli/src/worker/protocol.ts
 * PURPOSE: What a local worker (`mushi work --daemon`, ADR 0048) accepts from
 *          the server, and its own config file.
 *
 *          Control is pull-only and closed: a heartbeat answer carries, per
 *          lane, exactly paused, concurrency, model, mode, stop_at, drain and
 *          prune_own, and per host the guard numbers. This parser refuses
 *          anything else, so a compromised or confused server can never make
 *          the daemon run a command or touch a path it did not choose itself.
 *          It mirrors the server's `_shared/work-lanes.ts`.
 *
 *          The lanes and the clone each one works in live in a local file
 *          (~/.config/mushi/worker.json): the server never stores or sends a path.
 *
 *          A claim answer is parsed the same way (parseClaim): a fix claim
 *          carries a report, a conflict claim (ADR 0049) a PR of the lane's own
 *          repository with the head commit Mushi saw, an audit claim (ADR
 *          0050) only models and a count, a first-time user test (ADR 0053
 *          amendment) a start page, a goal in plain words and, for Mushi's
 *          own operator, test accounts; a Screens capture (ADR 0079) an app id,
 *          a build address and routes (worker/capture-protocol.ts); an upkeep
 *          job (ADR 0161) a commit and one entry of the app's own list.
 *          Anything else is refused.
 */

import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import { MushiCliError } from '../errors.js'
import { LOCAL_AGENTS, type LocalAgent } from '../commands/work-agents.js'
import { parseCaptureTarget, validateCaptureConfig, type CaptureConfig, type BranchCaptureTarget, type CaptureTarget, type WebCaptureTarget } from './capture-protocol.js'
import { parseAllowHosts, parsePassEnv, parseSandboxSetting, type SandboxSetting } from './sandbox.js'
import { parseJob } from '../upkeep/job.js'
import type { UpkeepTarget } from './upkeep.js'
import { parseCursorAccounts, type CursorAccountConfig, type RoutingPolicy } from './cursor-accounts.js'

/** fix and followups (ADR 0048); conflicts (ADR 0049), audit (ADR 0050) and skill (ADR 0042 amendment). */
const LANE_MODES = ['fix', 'followups', 'conflicts', 'audit', 'skill'] as const
type LaneMode = (typeof LANE_MODES)[number]
const LANE_VERBS = ['paused', 'concurrency', 'model', 'mode', 'stop_at', 'drain', 'prune_own'] as const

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

export const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/
/** owner/name of a GitHub repository. */
const REPO_RE = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/
/** A branch name git and GitHub both accept, and never an option or a path escape. */
const BRANCH_RE = /^(?!-)(?!.*\.\.)(?!.*\/\/)(?!.*@\{)[A-Za-z0-9._\/-]{1,200}(?<![./])$/
const SHA_RE = /^[0-9a-f]{40}$/
export const LANE_NAME_RE = /^[a-z0-9][a-z0-9._-]{0,39}$/
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

type Parsed<T> = { ok: true; value: T } | { ok: false; message: string }

/** @internal Exported for tests. Exactly the seven lane verbs, typed; anything else is refused. */
export function parseLaneVerbs(raw: unknown, opts: { partial?: boolean } = {}): Parsed<Partial<LaneConfig>> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, message: 'lane settings are not an object' }
  const out: Partial<LaneConfig> = {}
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    switch (key) {
      case 'paused':
      case 'drain':
      case 'prune_own':
        if (typeof value !== 'boolean') return { ok: false, message: `${key} is not true or false` }
        out[key] = value
        break
      case 'concurrency':
        if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 4) return { ok: false, message: 'concurrency is not 1 to 4' }
        out.concurrency = value
        break
      case 'model':
        if (value !== null && (typeof value !== 'string' || !MODEL_RE.test(value))) return { ok: false, message: 'model is not a model id' }
        out.model = value as string | null
        break
      case 'mode':
        if (typeof value !== 'string' || !(LANE_MODES as readonly string[]).includes(value)) return { ok: false, message: `mode is not one of ${LANE_MODES.join(', ')}` }
        out.mode = value as LaneMode
        break
      case 'stop_at':
        if (value !== null && (typeof value !== 'string' || !Number.isFinite(Date.parse(value)))) return { ok: false, message: 'stop_at is not a date' }
        out.stop_at = value as string | null
        break
      default:
        return { ok: false, message: `unknown lane setting "${key.slice(0, 40)}"` }
    }
  }
  if (!opts.partial && LANE_VERBS.some((v) => !(v in out))) return { ok: false, message: `lane settings miss ${LANE_VERBS.filter((v) => !(v in out)).join(', ')}` }
  return { ok: true, value: out }
}

const GUARD_RANGE: Record<keyof HostGuards, [number, number]> = { max_agents: [1, 16], min_free_mem_gb: [0, 256], gh_floor: [0, 5000] }

/** @internal Exported for tests. The three host guards, nothing else. */
export function parseHostGuards(raw: unknown): Parsed<HostGuards> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, message: 'host guards are not an object' }
  const out: Partial<HostGuards> = {}
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const range = GUARD_RANGE[key as keyof HostGuards]
    if (!range) return { ok: false, message: `unknown host setting "${key.slice(0, 40)}"` }
    if (typeof value !== 'number' || !Number.isInteger(value) || value < range[0] || value > range[1]) return { ok: false, message: `${key} is out of range` }
    out[key as keyof HostGuards] = value
  }
  if (Object.keys(GUARD_RANGE).some((k) => !(k in out))) return { ok: false, message: 'host guards are incomplete' }
  return { ok: true, value: out as HostGuards }
}

interface ServerLane {
  id: string
  name: string
  projectId: string
  config: LaneConfig
  /** The coding agent the console set for this lane (ADR 0080), beside `config` so a daemon that predates it ignores it; null = the machine's default. */
  agent: LocalAgent | null
  /**
   * The console set this lane's Takes to "Captures only": it runs no code, so it takes no review
   * follow-ups (2026-12-05). Beside `config` like `agent`; a server that predates it sends nothing = false.
   */
  capturesOnly: boolean
}

/** A lane's or a claim's agent from the server: one of LOCAL_AGENTS, else null (the machine's default). */
function parseLaneAgent(raw: unknown): LocalAgent | null {
  return typeof raw === 'string' && (LOCAL_AGENTS as readonly string[]).includes(raw) ? (raw as LocalAgent) : null
}

export interface HeartbeatAnswer {
  hostId: string
  guards: HostGuards
  lanes: ServerLane[]
  refused: Array<{ name: string; reason: string }>
  renewed: string[]
  lost: string[]
  /** Lane ids whose app has a first-time user test waiting: ask for work now. */
  wake: string[]
  /** The console asked for a new Cursor account check (ADR 0048 amendment 2026-10-28). Only `true` counts. */
  recheckAccount: boolean
  /** The Cursor account the machine's owner set in the console; it overrides the local worker.json. */
  cursorAccount: string | null
  /** A "Switch account" the console asked for, while it is open. */
  cursorLogin: { requestId: string } | null
  /**
   * The console's order, caps and stops for this machine's Cursor accounts
   * (ADR 0109); null = none set (config order, default caps). Applies only
   * to the accounts worker.json lists; an unknown id is ignored.
   */
  accountRouting: RoutingPolicy | null
}

const ROUTING_ID_RE = /^[a-z0-9][a-z0-9-]{0,31}$/

/** @internal Exported for tests only. The heartbeat's `accountRouting`, closed: anything off-shape is null (the defaults apply). */
export function parseAccountRouting(raw: unknown): RoutingPolicy | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const d = raw as Record<string, unknown>
  if (typeof d.paused !== 'boolean' || typeof d.allowUnmetered !== 'boolean' || !Array.isArray(d.accounts) || d.accounts.length > 8) return null
  const cap = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v >= 50 && v <= 100
  const accounts: RoutingPolicy['accounts'] = []
  for (const a of d.accounts as Array<Record<string, unknown>>) {
    if (!a || typeof a !== 'object') return null
    if (typeof a.id !== 'string' || !ROUTING_ID_RE.test(a.id)) return null
    if (typeof a.priority !== 'number' || !Number.isInteger(a.priority) || a.priority < 1 || a.priority > 99) return null
    if (typeof a.enabled !== 'boolean' || !cap(a.capFirst) || !cap(a.capOther)) return null
    if (accounts.some((x) => x.id === a.id)) return null
    accounts.push({ id: a.id, priority: a.priority, enabled: a.enabled, capFirst: a.capFirst as number, capOther: a.capOther as number })
  }
  return { paused: d.paused, allowUnmetered: d.allowUnmetered, accounts }
}

const ACCOUNT_RE = /^[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}$/

/**
 * The heartbeat answer, checked field by
 * field. A lane whose settings fail the closed parser is dropped (it stays
 * idle) and named in `bad`; unknown top-level fields are ignored, never used.
 */
export function parseHeartbeatAnswer(raw: unknown): { answer: HeartbeatAnswer; bad: string[] } | { error: string } {
  if (!raw || typeof raw !== 'object') return { error: 'the heartbeat answer is not an object' }
  const d = raw as Record<string, unknown>
  const guards = parseHostGuards(d.guards)
  if (!guards.ok) return { error: guards.message }
  const lanes: ServerLane[] = []
  const bad: string[] = []
  for (const l of Array.isArray(d.lanes) ? (d.lanes as Array<Record<string, unknown>>) : []) {
    const name = typeof l?.name === 'string' && LANE_NAME_RE.test(l.name) ? l.name : null
    const cfg = parseLaneVerbs(l?.config)
    if (!name || typeof l.id !== 'string' || !UUID_RE.test(l.id) || typeof l.projectId !== 'string' || !UUID_RE.test(l.projectId) || !cfg.ok) {
      bad.push(`${name ?? '?'}: ${cfg.ok ? 'bad lane id' : cfg.message}`)
      continue
    }
    lanes.push({ id: l.id, name, projectId: l.projectId, config: cfg.value as LaneConfig, agent: parseLaneAgent(l.agent), capturesOnly: l.capturesOnly === true })
  }
  const ids = (x: unknown) => (Array.isArray(x) ? x.filter((v): v is string => typeof v === 'string' && UUID_RE.test(v)) : [])
  const refused = (Array.isArray(d.refused) ? (d.refused as Array<Record<string, unknown>>) : [])
    .filter((r) => typeof r?.name === 'string')
    .map((r) => ({ name: String(r.name).slice(0, 40), reason: String(r.reason ?? '').slice(0, 300) }))
  return {
    answer: { hostId: typeof d.hostId === 'string' ? d.hostId : '', guards: guards.value, lanes, refused, renewed: ids(d.renewed), lost: ids(d.lost), wake: ids(d.wake),
      recheckAccount: d.recheckAccount === true,
      cursorAccount: typeof d.cursorAccount === 'string' && d.cursorAccount.length <= 254 && ACCOUNT_RE.test(d.cursorAccount) ? d.cursorAccount.toLowerCase() : null,
      cursorLogin: d.cursorLogin && typeof (d.cursorLogin as { requestId?: unknown }).requestId === 'string' && UUID_RE.test((d.cursorLogin as { requestId: string }).requestId) ? { requestId: (d.cursorLogin as { requestId: string }).requestId } : null,
      accountRouting: parseAccountRouting(d.accountRouting),
    },
    bad,
  }
}

// ── Claims ──────────────────────────────────────────────────────────────────

export interface ConflictTarget {
  queueId: string
  repo: string
  prNumber: number
  headRef: string
  headSha: string
  prUrl: string | null
}

/** A first-time user test the console queued (ADR 0053 amendment 2026-10-28). */
export interface FreshEyesTarget {
  /** The console's run id; the run syncs into that row. */
  runId: string
  url: string
  goal: string
  sessions: number
  /** Plain words that mean the visitor made it, or null. */
  successText: string | null
  dryRun: boolean
  /** One test account per session, when the app opted in and its owner or admin started the test (ADR 0073). Never logged (the user id may be). */
  accounts: Array<{ email: string; password: string; name: string; userId?: string }>
  /** Who the visitors are (ADR 0073); sent only to a daemon that says it forwards one (`fresh_eyes_persona`). */
  persona?: FreshEyesPersonaTarget
}

interface FreshEyesPersonaTarget {
  name: string
  brief: string
  locale: string
  device: 'desktop' | 'mobile' | 'tablet'
  needs: string[]
  steps: number
}

const PERSONA_NEEDS = ['screen_reader', 'low_vision', 'keyboard_only', 'reduced_motion', 'color_blind', 'motor', 'plain_language']

function parsePersonaTarget(raw: unknown): Parsed<FreshEyesPersonaTarget | undefined> {
  if (raw == null) return { ok: true, value: undefined }
  const p = raw as Record<string, unknown>
  const name = plainText(p.name, 60)
  const brief = plainText(p.brief, 600)
  if (!name || !brief) return { ok: false, message: 'the test claim\'s persona is not plain text' }
  if (typeof p.locale !== 'string' || p.locale.length > 35 || !/^[a-z]{2,3}(-[A-Za-z0-9]{2,8}){0,3}$/.test(p.locale)) return { ok: false, message: 'the test claim\'s persona language is malformed' }
  if (p.device !== 'desktop' && p.device !== 'mobile' && p.device !== 'tablet') return { ok: false, message: 'the test claim\'s persona device is malformed' }
  const needs = Array.isArray(p.needs) ? p.needs : []
  if (needs.some((n) => typeof n !== 'string' || !PERSONA_NEEDS.includes(n))) return { ok: false, message: 'the test claim\'s persona needs are malformed' }
  if (typeof p.steps !== 'number' || !Number.isInteger(p.steps) || p.steps < 5 || p.steps > 80) return { ok: false, message: 'the test claim\'s persona step cap is not 5 to 80' }
  return { ok: true, value: { name, brief, locale: p.locale, device: p.device, needs: [...new Set(needs as string[])], steps: p.steps } }
}

/** `agent`: the lane's agent when the claim was made (ADR 0080); null = the machine's default or a server that predates it. */
type ParsedClaim = { agent: LocalAgent | null } & (
  | { kind: 'fix'; id: string; model: string | null; raw: Record<string, unknown>; continues?: { fixId: string; prUrl: string | null; branch: string; headSha: string; prompt: string } }
  | { kind: 'conflict'; id: string; model: string | null; conflict: ConflictTarget }
  | { kind: 'audit'; id: string; model: string | null; audit: { reviewModel: string | null; findingsLeft: number; recheck: boolean; propose: boolean } }
  | { kind: 'fresh_eyes'; id: string; model: string | null; freshEyes: FreshEyesTarget }
  | { kind: 'capture'; id: string; model: string | null; capture: CaptureTarget | WebCaptureTarget | BranchCaptureTarget }
  | { kind: 'upkeep'; id: string; model: string | null; upkeep: UpkeepTarget }
)

const RUN_ID_RE = /^[0-9]{8}-[0-9]{6}-[a-z0-9]{4}$/
const CONTROL_RE = /[\u0000-\u001f\u007f]/

/** Plain text from the server: no control characters, never read as an option. */
function plainText(raw: unknown, max: number): string | null {
  if (typeof raw !== 'string' || !raw.trim() || raw.length > max || CONTROL_RE.test(raw) || raw.trim().startsWith('-')) return null
  return raw.trim()
}

function parseFreshEyesTarget(raw: unknown): Parsed<FreshEyesTarget> {
  const t = (raw ?? {}) as Record<string, unknown>
  if (typeof t.runId !== 'string' || !RUN_ID_RE.test(t.runId)) return { ok: false, message: 'the test claim has no run id' }
  let url: URL
  try {
    url = new URL(String(t.url))
  } catch {
    return { ok: false, message: 'the test claim\'s start page is not a web address' }
  }
  if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password || String(t.url).length > 500) return { ok: false, message: 'the test claim\'s start page is not an http(s) address' }
  const goal = plainText(t.goal, 300)
  if (!goal) return { ok: false, message: 'the test claim\'s goal is not plain text' }
  if (typeof t.sessions !== 'number' || !Number.isInteger(t.sessions) || t.sessions < 1 || t.sessions > 5) return { ok: false, message: 'the test claim\'s visitors are not 1 to 5' }
  const successText = t.successText == null ? null : plainText(t.successText, 120)
  if (t.successText != null && !successText) return { ok: false, message: 'the test claim\'s success words are not plain text' }
  if (typeof t.dryRun !== 'boolean') return { ok: false, message: 'the test claim\'s dryRun is not true or false' }
  const accounts: FreshEyesTarget['accounts'] = []
  for (const a of Array.isArray(t.accounts) ? (t.accounts as Array<Record<string, unknown>>) : []) {
    if (typeof a?.email !== 'string' || !/^[^\s@]{1,100}@[^\s@]{1,200}$/.test(a.email) || typeof a.password !== 'string' || a.password.length < 12 || a.password.length > 200 || CONTROL_RE.test(a.password)) {
      return { ok: false, message: 'a test account in the claim is malformed' }
    }
    const userId = typeof a.userId === 'string' && UUID_RE.test(a.userId) ? a.userId : undefined
    accounts.push({ email: a.email, password: a.password, name: plainText(a.name, 80) ?? 'Test visitor', ...(userId ? { userId } : {}) })
  }
  if (accounts.length > t.sessions || (t.dryRun && accounts.length)) return { ok: false, message: 'the test claim carries more accounts than it may use' }
  const persona = parsePersonaTarget(t.persona)
  if (!persona.ok) return persona
  return { ok: true, value: { runId: t.runId, url: url.toString(), goal, sessions: t.sessions, successText, dryRun: t.dryRun, accounts, ...(persona.value ? { persona: persona.value } : {}) } }
}

/** An upkeep job (ADR 0161). Its branch and the agent's text are made here from the job, never taken from the server. */
function parseUpkeepTarget(raw: unknown): Parsed<UpkeepTarget> {
  const t = (raw ?? {}) as Record<string, unknown>
  if (typeof t.id !== 'string' || !UUID_RE.test(t.id) || typeof t.holdId !== 'string' || !UUID_RE.test(t.holdId)) return { ok: false, message: 'the upkeep claim has no job or no hold' }
  if (typeof t.number !== 'number' || !Number.isInteger(t.number) || t.number < 1) return { ok: false, message: 'the upkeep claim\'s job number is not a number' }
  if (typeof t.heldUntil !== 'string' || !Number.isFinite(Date.parse(t.heldUntil))) return { ok: false, message: 'the upkeep claim does not say until when the job is held' }
  const commit = t.commit ?? undefined
  if (commit !== undefined && (typeof commit !== 'string' || !/^[0-9a-f]{40}$/.test(commit))) return { ok: false, message: 'the upkeep claim\'s commit is not a full commit' }
  try {
    return { ok: true, value: { ...(commit ? { commit } : {}), jobId: t.id, number: t.number, holdId: t.holdId, heldUntil: t.heldUntil, job: parseJob(JSON.stringify(t.job ?? null)) } }
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) }
  }
}

/**
 * A claim answer, checked by kind. A fix claim's
 * report goes on to `workOne` as it always did (a claim without `kind` is a fix
 * claim from a server that predates P3). A conflict claim names a PR of the
 * lane's repository and the head Mushi saw; its branch is checked so it can
 * never be read as a git option or reach outside refs/heads.
 */
export function parseClaim(raw: unknown): Parsed<ParsedClaim> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, message: 'the claim is not an object' }
  const c = raw as Record<string, unknown>
  if (typeof c.id !== 'string' || !UUID_RE.test(c.id)) return { ok: false, message: 'the claim has no id' }
  const model = c.model == null ? null : typeof c.model === 'string' && MODEL_RE.test(c.model) ? c.model : undefined
  if (model === undefined) return { ok: false, message: 'the claim\'s model is not a model id' }
  const kind = c.kind ?? 'fix'
  const agent = parseLaneAgent(c.agent)
  if (kind === 'fix') {
    const report = c.report as Record<string, unknown> | undefined
    if (!report || typeof report.id !== 'string' || !UUID_RE.test(report.id)) return { ok: false, message: 'the fix claim has no report' }
    if (c.continue == null) return { ok: true, value: { agent, kind: 'fix', id: c.id, model, raw: c } }
    // What a person asked to change in an open pull request (MB-007): its branch, its commit and the prompt.
    const t = c.continue as Record<string, unknown>
    if (typeof t.fixId !== 'string' || !UUID_RE.test(t.fixId)) return { ok: false, message: 'the claim to continue a pull request has no fix' }
    if (typeof t.branch !== 'string' || !BRANCH_RE.test(t.branch)) return { ok: false, message: 'the branch to continue is not a branch name' }
    if (typeof t.headSha !== 'string' || !SHA_RE.test(t.headSha)) return { ok: false, message: 'the head to continue is not a commit' }
    if (typeof t.prompt !== 'string' || !t.prompt.trim()) return { ok: false, message: 'the claim to continue a pull request has no prompt' }
    const url = typeof t.prUrl === 'string' && /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+$/.test(t.prUrl) ? t.prUrl : null
    return { ok: true, value: { agent, kind: 'fix', id: c.id, model, raw: c, continues: { fixId: t.fixId, prUrl: url, branch: t.branch, headSha: t.headSha, prompt: t.prompt } } }
  }
  if (kind === 'conflict') {
    const t = (c.conflict ?? {}) as Record<string, unknown>
    if (typeof t.queueId !== 'string' || !UUID_RE.test(t.queueId)) return { ok: false, message: 'the conflict claim has no queue row' }
    if (typeof t.repo !== 'string' || !REPO_RE.test(t.repo)) return { ok: false, message: 'the conflict claim\'s repo is not owner/name' }
    if (typeof t.prNumber !== 'number' || !Number.isInteger(t.prNumber) || t.prNumber < 1) return { ok: false, message: 'the conflict claim\'s PR number is not a number' }
    if (typeof t.headRef !== 'string' || !BRANCH_RE.test(t.headRef)) return { ok: false, message: 'the conflict claim\'s branch is not a plain branch name' }
    if (typeof t.headSha !== 'string' || !SHA_RE.test(t.headSha)) return { ok: false, message: 'the conflict claim\'s head is not a commit sha' }
    const prUrl = typeof t.prUrl === 'string' && /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+$/.test(t.prUrl) ? t.prUrl : null
    return { ok: true, value: { agent, kind: 'conflict', id: c.id, model, conflict: { queueId: t.queueId, repo: t.repo, prNumber: t.prNumber, headRef: t.headRef, headSha: t.headSha, prUrl } } }
  }
  if (kind === 'audit') {
    const a = (c.audit ?? {}) as Record<string, unknown>
    const reviewModel = a.reviewModel == null ? null : typeof a.reviewModel === 'string' && MODEL_RE.test(a.reviewModel) ? a.reviewModel : undefined
    if (reviewModel === undefined) return { ok: false, message: 'the audit claim\'s review model is not a model id' }
    const left = typeof a.findingsLeft === 'number' && Number.isInteger(a.findingsLeft) && a.findingsLeft >= 0 ? a.findingsLeft : 0
    // ADR 0063: a server older than the open cap sends neither: no recheck, propose as before.
    const recheck = a.recheck === true
    const propose = a.propose !== false
    return { ok: true, value: { agent, kind: 'audit', id: c.id, model, audit: { reviewModel, findingsLeft: left, recheck, propose } } }
  }
  if (kind === 'fresh_eyes') {
    const t = parseFreshEyesTarget(c.freshEyes)
    if (!t.ok) return t
    return { ok: true, value: { agent, kind: 'fresh_eyes', id: c.id, model, freshEyes: t.value } }
  }
  if (kind === 'capture') {
    const t = parseCaptureTarget(c.capture)
    if (!t.ok) return t
    return { ok: true, value: { agent, kind: 'capture', id: c.id, model, capture: t.value } }
  }
  if (kind === 'upkeep') {
    const t = parseUpkeepTarget(c.upkeep)
    if (!t.ok) return t
    return { ok: true, value: { agent, kind: 'upkeep', id: c.id, model, upkeep: t.value } }
  }
  return { ok: false, message: `unknown claim kind "${String(kind).slice(0, 20)}"` }
}

// ── The local config ────────────────────────────────────────────────────────

export interface LocalLane {
  name: string
  projectId: string
  /** The clone this lane works in (only worktrees are created in it). Never sent to the server. */
  repoDir: string
  /** Settings proposed when the lane first registers (the server keeps what the console sets after). */
  initial?: Partial<LaneConfig>
}

export interface WorkerConfig {
  version: 1
  /** API endpoint; defaults to the CLI's. */
  endpoint?: string
  /**
   * The Cursor account the agents must run as (as `cursor-agent status`
   * prints it). When set, a CLI signed in as anyone else counts as signed
   * out, so another account's credits are never spent. Local only.
   */
  cursorAccount?: string
  /**
   * The machine's default coding agent: `cursor` (default) or `claude`
   * (Claude Code). A lane runs it unless the console set that lane's own
   * agent (ADR 0080, `work_lanes.agent`), which the heartbeat carries beside
   * the lane's settings. Cursor's account settings and "Switch account" work
   * whenever cursor-agent is installed, whatever the default.
   */
  agent?: LocalAgent
  /** Screens captures on this machine's Android emulator (ADR 0079): adb, the AVD, the task that starts it. Local only. */
  capture?: CaptureConfig
  /**
   * Where coding agents and the repo code they touch run (ADR 0087): `auto`
   * (default) is the bubblewrap sandbox, and coding lanes take no work
   * without one; `off` runs them as this user, on purpose. Local only; the
   * heartbeat reports the result and the console shows it.
   */
  sandbox?: SandboxSetting
  /** More hosts the sandbox may reach (a private registry), beside Mushi's list. */
  sandboxAllowHosts?: string[]
  /** Names of variables repo code may see in the sandbox (a private registry token). Mushi's own credentials are refused. */
  sandboxPassEnv?: string[]
  /** Hand CURSOR_API_KEY (from the worker's environment) to Cursor runs. Off unless set: the key is never given to an agent otherwise. */
  cursorApiKey?: boolean
  /**
   * More than one Cursor account (ADR 0109): each new Cursor run goes to an
   * account with included usage left, in the order the console sets. Each
   * entry names the environment variable holding that account's user API key
   * (`keyEnv`), never the key. Local only; the heartbeat sends ids, masked
   * e-mails and meter readings.
   */
  cursorAccounts?: CursorAccountConfig[]
  lanes: LocalLane[]
}

export const WORKER_CONFIG_PATH = join(process.env['XDG_CONFIG_HOME'] || join(homedir(), '.config'), 'mushi', 'worker.json')
export const WORKER_KEY_PATH = join(process.env['XDG_CONFIG_HOME'] || join(homedir(), '.config'), 'mushi', 'worker.key')

/** Check a worker config; two lanes on one clone are refused (their git work would collide). */
export function validateWorkerConfig(raw: unknown): WorkerConfig {
  const fail = (m: string): never => {
    throw new MushiCliError('E_INVALID_INPUT', `Worker config: ${m}`, 'npx mushi-mushi worker install --help')
  }
  if (!raw || typeof raw !== 'object') fail('not a JSON object')
  const c = raw as Record<string, unknown>
  if (c.version !== 1) fail('version must be 1')
  if (c.endpoint !== undefined && (typeof c.endpoint !== 'string' || !/^https?:\/\//.test(c.endpoint))) fail('endpoint must be an http(s) URL')
  if (c.cursorAccount !== undefined && (typeof c.cursorAccount !== 'string' || !/^[^\s@]{1,100}@[^\s@]{1,100}$/.test(c.cursorAccount))) fail('cursorAccount must be the account\'s email address')
  if (c.agent !== undefined && (typeof c.agent !== 'string' || !(LOCAL_AGENTS as readonly string[]).includes(c.agent))) fail(`agent must be one of ${LOCAL_AGENTS.join(', ')}`)
  if (c.cursorApiKey !== undefined && typeof c.cursorApiKey !== 'boolean') fail('cursorApiKey must be true or false')
  const accounts = parseCursorAccounts(c.cursorAccounts)
  if (!accounts.ok) fail(accounts.message)
  const cursorAccounts = (accounts as { value: CursorAccountConfig[] }).value
  if (cursorAccounts.length && c.cursorAccount !== undefined) fail('use either cursorAccount (one signed-in account) or cursorAccounts (one API key per account), not both; put each e-mail in cursorAccounts[].email')
  let sandbox: SandboxSetting | undefined
  let allowHosts: string[] = []
  let passEnv: string[] = []
  try {
    sandbox = c.sandbox === undefined ? undefined : parseSandboxSetting(c.sandbox, 'sandbox')
    allowHosts = parseAllowHosts(c.sandboxAllowHosts)
    passEnv = parsePassEnv(c.sandboxPassEnv)
  } catch (err) {
    fail(err instanceof Error ? err.message : String(err))
  }
  if (!Array.isArray(c.lanes) || c.lanes.length === 0) fail('list at least one lane')
  if ((c.lanes as unknown[]).length > 20) fail('at most 20 lanes')
  const names = new Set<string>()
  const clones = new Map<string, string>()
  const lanes: LocalLane[] = []
  for (const l of c.lanes as Array<Record<string, unknown>>) {
    const name = String(l?.name ?? '')
    if (!LANE_NAME_RE.test(name)) fail(`lane name "${name.slice(0, 40)}" must be 1-40 lowercase letters, digits, ".", "_" or "-"`)
    if (names.has(name)) fail(`lane "${name}" is listed twice`)
    names.add(name)
    if (typeof l.projectId !== 'string' || !UUID_RE.test(l.projectId)) fail(`lane "${name}" needs projectId (the app id)`)
    if (typeof l.repoDir !== 'string' || !isAbsolute(l.repoDir)) fail(`lane "${name}" needs repoDir, an absolute path to a clone`)
    const repoDir = resolve(l.repoDir as string)
    const other = clones.get(repoDir)
    if (other) fail(`lanes "${other}" and "${name}" use the same clone ${repoDir}; give each lane its own clone`)
    clones.set(repoDir, name)
    let initial: Partial<LaneConfig> | undefined
    if (l.initial !== undefined) {
      const p = parseLaneVerbs(l.initial, { partial: true })
      if (!p.ok) fail(`lane "${name}" initial: ${p.message}`)
      initial = (p as { value: Partial<LaneConfig> }).value
    }
    lanes.push({ name, projectId: (l.projectId as string).toLowerCase(), repoDir, ...(initial ? { initial } : {}) })
  }
  return {
    version: 1,
    ...(typeof c.endpoint === 'string' ? { endpoint: c.endpoint } : {}),
    ...(typeof c.cursorAccount === 'string' ? { cursorAccount: c.cursorAccount } : {}),
    ...(typeof c.agent === 'string' ? { agent: c.agent as LocalAgent } : {}),
    ...(c.capture !== undefined ? { capture: validateCaptureConfig(c.capture, fail, isAbsolute) } : {}),
    ...(sandbox ? { sandbox } : {}),
    ...(allowHosts.length ? { sandboxAllowHosts: allowHosts } : {}),
    ...(passEnv.length ? { sandboxPassEnv: passEnv } : {}),
    ...(c.cursorApiKey === true ? { cursorApiKey: true } : {}),
    ...(cursorAccounts.length ? { cursorAccounts } : {}),
    lanes,
  }
}

export function loadWorkerConfig(path = WORKER_CONFIG_PATH): WorkerConfig {
  if (!existsSync(path)) throw new MushiCliError('E_FILE_NOT_FOUND', `No worker config at ${path}.`, 'npx mushi-mushi worker install')
  let raw: unknown
  try {
    raw = JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    throw new MushiCliError('E_INVALID_INPUT', `${path} is not valid JSON.`)
  }
  return validateWorkerConfig(raw)
}
