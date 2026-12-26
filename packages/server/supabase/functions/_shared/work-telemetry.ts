/**
 * FILE: packages/server/supabase/functions/_shared/work-telemetry.ts
 * PURPOSE: What a local worker (ADR 0048) says about itself beyond lane-v4's
 *          counters, so the console can show WHY a lane is not working
 *          (ADR 0048 amendment 2026-10-28, worker visibility):
 *
 *            host   the Cursor account check (result, age, a masked detail),
 *                   the gh sign-in, load and cores, why the host waits, which
 *                   lane holds each agent space and in which stage, and lanes
 *                   that could not start (a clone that is not a git clone);
 *            lane   each run in flight: its claim, stage, ages, model and the
 *                   last few log lines.
 *
 *          Telemetry, never control: unknown keys are dropped, every string
 *          is cleaned again here (the daemon cleans first), and every list is
 *          capped. Ages are seconds measured on the machine, so a wrong clock
 *          there never makes a run look older or newer than it is.
 *
 *          A log line keeps no key, token, e-mail beyond a masked form, path
 *          (Mushi never stores a path, ADR 0048) or source line from a
 *          compiler's code frame; a line that still looks like a secret is
 *          replaced whole.
 */

import { scanForSecrets } from './secret-scan.ts'

export const RUN_STAGES = ['prepare', 'agent', 'commit', 'push', 'pr', 'run'] as const
export type RunStage = (typeof RUN_STAGES)[number]
export const RUN_KINDS = ['fix', 'conflict', 'audit', 'fresh_eyes', 'followup', 'capture', 'upkeep'] as const
export type RunKind = (typeof RUN_KINDS)[number]

export const CURSOR_CHECK_RESULTS = ['expected', 'other_account', 'signed_out', 'timed_out', 'missing', 'unclear'] as const
export type CursorCheckResult = (typeof CURSOR_CHECK_RESULTS)[number]
export const GH_CHECK_RESULTS = ['signed_in', 'signed_out', 'unknown'] as const
export type GhCheckResult = (typeof GH_CHECK_RESULTS)[number]

/** Lines of log kept per run, and characters per line. */
export const LOG_LINES_MAX = 4
export const LINE_MAX = 160
const RUNS_PER_LANE_MAX = 5
const SLOTS_MAX = 16
const NOT_READY_MAX = 20

export interface RunTelemetry {
  /** The claim id, or `followup-<first 8 hex of the fix id>` for a review follow-up (not a claim). */
  runId: string
  kind: RunKind
  reportId: string | null
  /** Seconds since the run started. */
  ageSec: number
  stage: RunStage
  /** Seconds since the current stage began. */
  stageSec: number
  model: string | null
  log: string[]
  /** The Cursor account the run bills (ADR 0109); absent on a machine with one account. */
  account?: string
}

export interface SlotTelemetry {
  lane: string
  runId: string
  kind: RunKind
  ageSec: number
  stage: RunStage
  stageSec: number
}

export interface HostChecks {
  /** `cursor-agent status` only: the default's check on a Cursor machine, or Cursor's beside it on a Claude Code machine. */
  cursor?: { result: CursorCheckResult; ageSec: number; detail: string; account: string | null }
  /** `claude auth status` on a Claude Code machine (CLI 2026-12-02 on; older CLIs filed it under cursor). */
  claude?: { result: CursorCheckResult; ageSec: number; detail: string }
  gh?: { result: GhCheckResult; ageSec: number; detail: string }
  /** Playwright's Chromium for web and fix-branch Screens captures (CLI 2026-12-05 on; sent only by a worker that takes them). */
  browser?: { result: 'ok' | 'missing'; detail: string }
  notReady?: Array<{ lane: string; problem: string }>
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const RUN_ID_RE = /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|followup-[0-9a-f]{8})$/i
const LANE_NAME_RE = /^[a-z0-9][a-z0-9._-]{0,39}$/
const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/
/** A masked account: some letters, then `***`, an @ and a masked domain. Never a whole address. */
const MASKED_ACCOUNT_RE = /^[A-Za-z0-9._+-]{0,3}\*{3}@[A-Za-z0-9.*-]{1,60}$/

/** A compiler's or linter's code frame quotes the file: `  12 | const x`, `> 12 | …`, tsc's `12   const x`. */
const SOURCE_LINE = /^\s*(?:>\s*)?\d+\s*\|/
const TSC_SOURCE_LINE = /^\s*\d+\s{2,}\S/
const URL_CREDENTIALS = /\b(https?:\/\/)[^\s/@]+@/gi
/** A Cursor sign-in link signs the machine in for whoever opens it: shown only on the owner's switch dialog (cursor-login.ts). */
const CURSOR_LINK = /\bhttps?:\/\/(?:www\.)?cursor\.com\/(\S*)/gi
const hideLoginLink = (link: string, rest: string): string => (/login|auth/i.test(rest) ? '[sign-in link hidden]' : link)
const BEARER = /\b(bearer\s+)\S+/gi
const AUTH_WORD = /\b((?:token|authorization|password|passwd|secret|api[_-]?key)\s*[:=]\s*)(?!bearer\b)\S+/gi
/** An address with what stands before it in its word (group 1), or a word without one: each word is read once. */
const EMAIL = /(?=[A-Za-z0-9._%+-]+@[A-Za-z0-9][A-Za-z0-9-]*(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}\b)([A-Za-z0-9._%+-]*?)\b([A-Za-z0-9])[A-Za-z0-9._%+-]*@([A-Za-z0-9])[A-Za-z0-9-]*(?:\.[A-Za-z0-9-]+)*\.([A-Za-z]{2,})\b|[A-Za-z0-9._%+-]+/g
/** An absolute path (POSIX, home-relative or a Windows drive) at the start of a word: only its last part is kept. */
const ABS_PATH = /(^|[\s'"(=,])((?:~|[A-Za-z]:)?(?:[\\/][^\s\\/'"()<>,;]+){2,})/g
/** A long run of key-like characters (a token, a hash) carries nothing a person reads. */
const LONG_TOKEN = /\b[A-Za-z0-9+/_-]{40,}={0,2}/g

/** Mask an e-mail address to `s***@g***.com`. */
export function maskEmail(text: string): string {
  return text.replace(EMAIL, (word, before: string | undefined, a: string, d: string, tld: string) => (before === undefined ? word : `${before}${a}***@${d}***.${tld}`))
}

/**
 * One log line, safe to store and show: no control characters, no
 * credentials in a URL, no `token=…`, e-mails masked, absolute paths cut to
 * their last part, long key-like strings removed, at most LINE_MAX
 * characters. Returns null for a line that quotes source code; a line that
 * still matches a secret pattern is replaced whole.
 */
export function cleanLogLine(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const one = raw.replace(/[\u0000-\u001f\u007f]+/g, ' ')
  if (SOURCE_LINE.test(one) || TSC_SOURCE_LINE.test(one)) return null
  let s = one
    .replace(CURSOR_LINK, hideLoginLink)
    .replace(URL_CREDENTIALS, '$1')
    .replace(BEARER, '$1[hidden]')
    .replace(AUTH_WORD, '$1[hidden]')
  s = maskEmail(s)
    .replace(ABS_PATH, (_m, lead: string, path: string) => `${lead}…/${path.split(/[\\/]/).filter(Boolean).pop() ?? ''}`)
    .replace(LONG_TOKEN, '[hidden]')
    .replace(/\s+/g, ' ')
    .trim()
  if (!s) return null
  if (scanForSecrets(s)) return '[a line was hidden: it looked like a key or token]'
  return s.length > LINE_MAX ? `${s.slice(0, LINE_MAX - 1)}…` : s
}

function seconds(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.min(Math.round(v), 400 * 86_400) : null
}

function oneOf<T extends string>(list: readonly T[], v: unknown): T | null {
  return typeof v === 'string' && (list as readonly string[]).includes(v) ? (v as T) : null
}

function cleanRun(raw: unknown): RunTelemetry | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  const runId = typeof r.runId === 'string' && RUN_ID_RE.test(r.runId) ? r.runId.toLowerCase() : null
  const kind = oneOf(RUN_KINDS, r.kind)
  const ageSec = seconds(r.ageSec)
  if (!runId || !kind || ageSec === null) return null
  const stage = oneOf(RUN_STAGES, r.stage) ?? 'run'
  const log = (Array.isArray(r.log) ? r.log : [])
    .slice(-LOG_LINES_MAX * 3)
    .map(cleanLogLine)
    .filter((l): l is string => !!l)
    .slice(-LOG_LINES_MAX)
  return {
    runId,
    kind,
    reportId: typeof r.reportId === 'string' && UUID_RE.test(r.reportId) ? r.reportId.toLowerCase() : null,
    ageSec,
    stage,
    stageSec: Math.min(seconds(r.stageSec) ?? ageSec, ageSec),
    model: typeof r.model === 'string' && MODEL_RE.test(r.model) ? r.model : null,
    log,
    ...(typeof r.account === 'string' && ACCOUNT_ID_RE.test(r.account) ? { account: r.account } : {}),
  }
}

/** A lane's runs in flight, cleaned and capped. */
export function cleanRuns(raw: unknown): RunTelemetry[] {
  if (!Array.isArray(raw)) return []
  return raw.slice(0, RUNS_PER_LANE_MAX).map(cleanRun).filter((r): r is RunTelemetry => !!r)
}

/** Which lane holds each of the host's agent spaces. */
export function cleanSlots(raw: unknown): SlotTelemetry[] {
  if (!Array.isArray(raw)) return []
  const out: SlotTelemetry[] = []
  for (const x of raw.slice(0, SLOTS_MAX)) {
    if (!x || typeof x !== 'object') continue
    const s = x as Record<string, unknown>
    const lane = typeof s.lane === 'string' && LANE_NAME_RE.test(s.lane) ? s.lane : null
    const runId = typeof s.runId === 'string' && RUN_ID_RE.test(s.runId) ? s.runId.toLowerCase() : null
    const kind = oneOf(RUN_KINDS, s.kind)
    const ageSec = seconds(s.ageSec)
    if (!lane || !runId || !kind || ageSec === null) continue
    out.push({ lane, runId, kind, ageSec, stage: oneOf(RUN_STAGES, s.stage) ?? 'run', stageSec: Math.min(seconds(s.stageSec) ?? ageSec, ageSec) })
  }
  return out
}

/**
 * The host's checks: each agent's sign-in under its own name, gh, and lanes
 * that could not start. `agent` is the machine's default (status.agent): a
 * CLI from before 2026-12-02 filed a Claude Code machine's `claude auth
 * status` under `cursor`, with no account; it is moved to `claude`, so the
 * console never reads a Claude sign-in as the Cursor account.
 */
export function cleanChecks(raw: unknown, agent?: unknown): HostChecks {
  const out: HostChecks = {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out
  const c = raw as Record<string, unknown>
  const cur = c.cursor as Record<string, unknown> | undefined
  const curResult = oneOf(CURSOR_CHECK_RESULTS, cur?.result)
  const curAge = seconds(cur?.ageSec)
  if (cur && curResult && curAge !== null) {
    const account = typeof cur.account === 'string' && MASKED_ACCOUNT_RE.test(cur.account) ? cur.account : null
    out.cursor = { result: curResult, ageSec: curAge, detail: cleanLogLine(cur.detail) ?? '', account }
  }
  const cl = c.claude as Record<string, unknown> | undefined
  const clResult = oneOf(CURSOR_CHECK_RESULTS, cl?.result)
  const clAge = seconds(cl?.ageSec)
  if (cl && clResult && clAge !== null) out.claude = { result: clResult, ageSec: clAge, detail: cleanLogLine(cl.detail) ?? '' }
  if (agent === 'claude' && !out.claude && out.cursor && out.cursor.account === null) {
    const { account: _none, ...claude } = out.cursor
    out.claude = claude
    delete out.cursor
  }
  const gh = c.gh as Record<string, unknown> | undefined
  const ghResult = oneOf(GH_CHECK_RESULTS, gh?.result)
  const ghAge = seconds(gh?.ageSec)
  if (gh && ghResult && ghAge !== null) out.gh = { result: ghResult, ageSec: ghAge, detail: cleanLogLine(gh.detail) ?? '' }
  const br = c.browser as Record<string, unknown> | undefined
  const brResult = oneOf(['ok', 'missing'] as const, br?.result)
  if (br && brResult) out.browser = { result: brResult, detail: cleanLogLine(br.detail) ?? '' }
  if (Array.isArray(c.notReady)) {
    const notReady = (c.notReady as unknown[])
      .slice(0, NOT_READY_MAX)
      .map((x) => {
        const n = (x ?? {}) as Record<string, unknown>
        const lane = typeof n.lane === 'string' && LANE_NAME_RE.test(n.lane) ? n.lane : null
        const problem = cleanLogLine(n.problem)
        return lane && problem ? { lane, problem } : null
      })
      .filter((x): x is { lane: string; problem: string } => !!x)
    if (notReady.length) out.notReady = notReady
  }
  return out
}

/** The structured parts of a host's status (beside cleanStatus's flat numbers and words). */
export function cleanHostTelemetry(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const s = raw as Record<string, unknown>
  const out: Record<string, unknown> = {}
  const checks = cleanChecks(s.checks, s.agent)
  if (Object.keys(checks).length) out.checks = checks
  const slots = cleanSlots(s.slots)
  if (Array.isArray(s.slots)) out.slots = slots
  const why = cleanLogLine(s.waitWhy)
  if (why) out.waitWhy = why
  const agentChecks = cleanAgentChecks(s.agentChecks)
  if (Object.keys(agentChecks).length) out.agentChecks = agentChecks
  const models = cleanAgentModels(s.models)
  if (Object.keys(models).length) out.models = models
  const sandbox = cleanSandbox(s.sandbox)
  if (sandbox) out.sandbox = sandbox
  if (Array.isArray(s.accounts)) out.accounts = cleanAccounts(s.accounts)
  return out
}

// ── Cursor accounts on a worker (ADR 0109) ──────────────────────────────────

/** What a worker says about each of its Cursor accounts (worker/cursor-accounts.ts accountTelemetry). */
export const ACCOUNT_STATES = ['ready', 'spent', 'stopped', 'signed_out', 'cooling', 'on_demand', 'unknown', 'no_key'] as const
export const ACCOUNT_READ_ERRORS = ['no_key', 'refused', 'rate_limited', 'unavailable', 'unreadable', 'meter_off'] as const
export const ACCOUNT_ID_RE = /^[a-z0-9][a-z0-9-]{0,31}$/
export const ACCOUNTS_MAX = 8

export interface AccountTelemetry {
  id: string
  /** Masked (a***@e***.com) or null; a full address is dropped. */
  email: string | null
  state: (typeof ACCOUNT_STATES)[number]
  /** Used percent of Cursor's own models, Other Models, and the combined meter (unified plans send only that). */
  first: number | null
  other: number | null
  total: number | null
  /** When the included usage resets (ISO). */
  resetAt: string | null
  onDemand: { enabled: boolean; spentCents: number } | null
  plan: string | null
  readAgeSec: number | null
  readError: (typeof ACCOUNT_READ_ERRORS)[number] | null
  running: number
}

function percent(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1000 ? Math.round(v * 10) / 10 : null
}

/** The heartbeat's `status.accounts`, closed field by field: never a key, never a full e-mail. */
export function cleanAccounts(raw: unknown): AccountTelemetry[] {
  if (!Array.isArray(raw)) return []
  const out: AccountTelemetry[] = []
  for (const x of raw.slice(0, ACCOUNTS_MAX)) {
    if (!x || typeof x !== 'object' || Array.isArray(x)) continue
    const a = x as Record<string, unknown>
    const id = typeof a.id === 'string' && ACCOUNT_ID_RE.test(a.id) ? a.id : null
    const state = oneOf(ACCOUNT_STATES, a.state)
    if (!id || !state || out.some((o) => o.id === id)) continue
    const reset = typeof a.resetAt === 'string' ? Date.parse(a.resetAt) : NaN
    const od = a.onDemand as Record<string, unknown> | null | undefined
    out.push({
      id,
      email: typeof a.email === 'string' && MASKED_ACCOUNT_RE.test(a.email) ? a.email : null,
      state,
      first: percent(a.first),
      other: percent(a.other),
      total: percent(a.total),
      resetAt: Number.isFinite(reset) ? new Date(reset).toISOString() : null,
      onDemand: od && typeof od === 'object' && typeof od.enabled === 'boolean' ? { enabled: od.enabled, spentCents: Math.min(Math.max(0, Math.round(Number(od.spentCents) || 0)), 100_000_000) } : null,
      plan: typeof a.plan === 'string' && /^[A-Za-z0-9 +._-]{1,40}$/.test(a.plan) ? a.plan : null,
      readAgeSec: seconds(a.readAgeSec),
      readError: oneOf(ACCOUNT_READ_ERRORS, a.readError),
      running: Math.min(seconds(a.running) ?? 0, 100),
    })
  }
  return out
}

/** Where a machine's coding agents run (ADR 0087): the bubblewrap sandbox, off on purpose, or none (its lanes take no work). */
export const SANDBOX_STATES = ['bwrap', 'off', 'none'] as const

/** A run-folder size in GB from the heartbeat: 0 to 100,000, one decimal; null otherwise. */
function diskGb(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 100_000 ? Math.round(v * 10) / 10 : null
}

/**
 * The heartbeat's `status.sandbox`: a closed word, one cleaned line, and the
 * run folders' size and cap in GB when the worker sends them (CLI 2026-12-04);
 * null when missing or malformed (an older worker).
 */
export function cleanSandbox(raw: unknown): { state: (typeof SANDBOX_STATES)[number]; detail: string; diskGb?: number; diskCapGb?: number } | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const v = raw as Record<string, unknown>
  const state = oneOf(SANDBOX_STATES, v.state)
  if (!state) return null
  const used = diskGb(v.diskGb)
  const cap = diskGb(v.diskCapGb)
  return { state, detail: cleanLogLine(v.detail) ?? '', ...(used !== null ? { diskGb: used } : {}), ...(used !== null && cap !== null ? { diskCapGb: cap } : {}) }
}

const AGENTS = ['cursor', 'claude'] as const
const SIGN_IN_WORDS = ['signed_in', 'signed_out', 'unknown', 'missing'] as const
const MODELS_MAX = 80

/**
 * The sign-in of the agents that are not the machine's default (ADR 0080): a
 * word and an age per agent, so the console says "Cursor is not installed on k"
 * or "signed out" before anyone picks it for an app.
 */
export function cleanAgentChecks(raw: unknown): Partial<Record<(typeof AGENTS)[number], { result: (typeof SIGN_IN_WORDS)[number]; ageSec: number }>> {
  const out: Partial<Record<(typeof AGENTS)[number], { result: (typeof SIGN_IN_WORDS)[number]; ageSec: number }>> = {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out
  for (const a of AGENTS) {
    const v = (raw as Record<string, unknown>)[a] as Record<string, unknown> | undefined
    const result = oneOf(SIGN_IN_WORDS, v?.result)
    const ageSec = seconds(v?.ageSec)
    if (result && ageSec !== null) out[a] = { result, ageSec }
  }
  return out
}

/** The model ids each agent's account offers on the machine (`cursor-agent models`), checked and capped (ADR 0080). */
export function cleanAgentModels(raw: unknown): Partial<Record<(typeof AGENTS)[number], string[]>> {
  const out: Partial<Record<(typeof AGENTS)[number], string[]>> = {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out
  for (const a of AGENTS) {
    const list = (raw as Record<string, unknown>)[a]
    if (!Array.isArray(list)) continue
    const ids = [...new Set(list.filter((m): m is string => typeof m === 'string' && MODEL_RE.test(m)))].slice(0, MODELS_MAX)
    if (ids.length) out[a] = ids
  }
  return out
}

/** The structured parts of a lane's status. */
export function cleanLaneTelemetry(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const s = raw as Record<string, unknown>
  return Array.isArray(s.inflight) ? { inflight: cleanRuns(s.inflight) } : {}
}
