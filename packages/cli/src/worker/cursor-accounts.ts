/**
 * FILE: packages/cli/src/worker/cursor-accounts.ts
 * PURPOSE: A worker with more than one Cursor account sends each new run to an
 *          account that still has included usage (ADR 0109, amending ADR 0048's
 *          one account per machine).
 *
 *          Each account is a Cursor user API key in this machine's own
 *          environment, named in worker.json (`cursorAccounts`). The key never
 *          leaves the machine: the server gets the account's id, its masked
 *          e-mail and its meter readings only. The console sets the policy
 *          (order, caps, stop, "use accounts without a meter"); the daemon
 *          applies it at claim time, so a switch never waits for runs in
 *          flight (the run that started on an account finishes on it).
 *
 *          The rules (one test each in cursor-accounts.test.ts):
 *            R1 an account takes a run when it is not stopped, its key is set,
 *               it is not spent, signed out or cooling down;
 *            R2 the run's pool comes from the model: a model in the account's
 *               own first-party list (Cursor's `autoBucketModels`) bills the
 *               first-party pool, any other named model bills Other;
 *            R3 headroom is the pool's cap minus its used percent; a full
 *               first-party pool spills into Other, so then Other must have room;
 *            R4 with on-demand billing on, the cap drops by a margin, and any
 *               rise in on-demand spend stops the account until its reset;
 *            R5 an account with no fresh reading is unknown: it runs only when
 *               the owner allows accounts without a meter, or when it is the
 *               machine's only account (the behaviour before ADR 0109);
 *            R6 order: the earliest reset first (credit that resets first is
 *               lost first), then the most headroom; an owner who sets their
 *               own order in the console puts it before both;
 *            R7 a usage refusal marks the account spent until a reading shows
 *               room again or its cycle ends; a sign-in refusal stops it until a
 *               reading proves the key; a rate limit cools it down briefly;
 *            R8 only new runs are routed;
 *            R9 when no account can take a run, the lane takes nothing and says
 *               why, with when the next one frees up.
 *
 *          The meter is Cursor's own dashboard call (the one its `/usage` and
 *          the cursor.com usage page read). Cursor does not document it, so a
 *          failed or odd answer is "unknown", never headroom, and the usage
 *          refusal stays the last word.
 */

import { cleanLine, maskEmail } from './telemetry.js'

/** Which included pool a run bills: Cursor's own models, or Other Models (third-party). */
export type Pool = 'first' | 'other'

/** One account in worker.json. The key itself stays in the environment variable it names. */
export interface CursorAccountConfig {
  /** A short name the console shows, e.g. "main" or "spare". */
  id: string
  /** The environment variable that holds this account's Cursor user API key. */
  keyEnv: string
  /** The account's e-mail, shown masked; optional. */
  email?: string
  /**
   * Read the account's usage meter: off unless set to true (ADR 0109). The
   * call is Cursor's own but undocumented, so it is read only when asked.
   * Off: the account's usage is always "unknown".
   */
  meter: boolean
}

/** One meter reading, as parsed from Cursor's answer. Percent values are 0..100+, null when Cursor did not send them. */
export interface UsageReading {
  at: number
  first: number | null
  other: number | null
  total: number | null
  /** When the included usage resets (billing cycle end), ms; null when not sent. */
  resetAt: number | null
  /** On-demand billing after the included usage: on or off, and what it has spent this cycle (cents). */
  onDemand: { enabled: boolean; spentCents: number } | null
  /** Model ids that bill the first-party pool, from the account itself; null when not sent. */
  firstModels: string[] | null
  plan: string | null
}

/** What the console set for one account (ADR 0109). */
interface AccountPolicy {
  id: string
  /** 1 first; equal numbers fall back to the earliest reset. */
  priority: number
  /** false = "Stop this account": it takes no new run. */
  enabled: boolean
  /** Stop sending runs at this used percent of each pool. */
  capFirst: number
  capOther: number
}

export interface RoutingPolicy {
  accounts: AccountPolicy[]
  /** Use an account whose usage cannot be read (only as a last resort). */
  allowUnmetered: boolean
  /** "Stop all accounts": no new Cursor run on this machine. */
  paused: boolean
}

const DEFAULT_CAP = 98
/** How often each account's meter is read. Cursor allows 20 calls a minute; this is one per 10 minutes. */
const READ_INTERVAL_MS = 10 * 60_000
/** @internal Exported for tests too. A reading older than this is unknown (three missed reads). */
export const STALE_MS = 3 * READ_INTERVAL_MS
/** Spent with no known reset: look again after this long. */
const SPENT_UNKNOWN_RESET_MS = 6 * 3_600_000
/** Signed out: the next successful reading clears it; until then at least this long. */
const SIGNED_OUT_MS = 30 * 60_000
/** A rate limit with no Retry-After. */
const RATE_COOL_MS = 60_000
/** On-demand on: per running agent, about what one run uses per hour (measured 2026-12-03, grok-4.7-xhigh). */
const PERCENT_PER_RUN_HOUR = 0.6
/** A spent account comes back when its pool has this much room again. */
const ROOM_TO_RETURN = 2

const ID_RE = /^[a-z0-9][a-z0-9-]{0,31}$/
const KEY_ENV_RE = /^CURSOR_API_KEY(?:_[A-Z0-9_]{1,40})?$/
const EMAIL_RE = /^[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}$/

/** worker.json `cursorAccounts`, checked field by field; a message says what is wrong. */
export function parseCursorAccounts(raw: unknown): { ok: true; value: CursorAccountConfig[] } | { ok: false; message: string } {
  if (raw === undefined || raw === null) return { ok: true, value: [] }
  if (!Array.isArray(raw)) return { ok: false, message: 'cursorAccounts must be a list of { id, keyEnv }' }
  if (raw.length > 8) return { ok: false, message: 'cursorAccounts: at most 8 accounts' }
  const out: CursorAccountConfig[] = []
  const ids = new Set<string>()
  const envs = new Set<string>()
  for (const [i, a] of (raw as unknown[]).entries()) {
    if (!a || typeof a !== 'object' || Array.isArray(a)) return { ok: false, message: `cursorAccounts[${i}] must be an object` }
    const o = a as Record<string, unknown>
    for (const k of Object.keys(o)) if (!['id', 'keyEnv', 'email', 'meter'].includes(k)) return { ok: false, message: `cursorAccounts[${i}]: unknown field "${k.slice(0, 30)}"` }
    if (typeof o.id !== 'string' || !ID_RE.test(o.id)) return { ok: false, message: `cursorAccounts[${i}].id must be 1-32 lowercase letters, digits or "-"` }
    if (typeof o.keyEnv !== 'string' || !KEY_ENV_RE.test(o.keyEnv)) return { ok: false, message: `cursorAccounts[${i}].keyEnv must be CURSOR_API_KEY or CURSOR_API_KEY_<NAME> (the variable that holds the key, never the key)` }
    if (o.email !== undefined && (typeof o.email !== 'string' || !EMAIL_RE.test(o.email))) return { ok: false, message: `cursorAccounts[${i}].email must be an e-mail address` }
    if (o.meter !== undefined && typeof o.meter !== 'boolean') return { ok: false, message: `cursorAccounts[${i}].meter must be true or false` }
    if (ids.has(o.id)) return { ok: false, message: `cursorAccounts: the id "${o.id}" is listed twice` }
    if (envs.has(o.keyEnv)) return { ok: false, message: `cursorAccounts: ${o.keyEnv} is listed twice (one key, one account)` }
    ids.add(o.id)
    envs.add(o.keyEnv)
    out.push({ id: o.id, keyEnv: o.keyEnv, ...(typeof o.email === 'string' ? { email: o.email.toLowerCase() } : {}), meter: o.meter === true })
  }
  return { ok: true, value: out }
}

/**
 * @internal Exported for tests too.
 * The policy before the console sets one: every account at the same place, so
 * the one whose included usage resets first is spent first (R6); nothing
 * stopped, the default caps, no unmetered accounts.
 */
export function defaultPolicy(accounts: readonly CursorAccountConfig[]): RoutingPolicy {
  return { accounts: accounts.map((a) => ({ id: a.id, priority: 1, enabled: true, capFirst: DEFAULT_CAP, capOther: DEFAULT_CAP })), allowUnmetered: false, paused: false }
}

// ── The meter ───────────────────────────────────────────────────────────────

const num = (v: unknown): number | null => {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v
  return typeof n === 'number' && Number.isFinite(n) ? n : null
}

/**
 * @internal Exported for tests too.
 * Cursor's GetCurrentPeriodUsage answer, read defensively. Legacy plans send
 * both pools (`autoPercentUsed` first-party, `apiPercentUsed` Other); unified
 * plans send only `totalPercentUsed` and `autoPercentUsed`. `spendLimitUsage`
 * is the on-demand budget: on when an individual or pooled limit is above 0.
 */
export function parseUsage(raw: unknown, at: number): UsageReading | null {
  if (!raw || typeof raw !== 'object') return null
  const d = raw as Record<string, unknown>
  const p = (d.planUsage && typeof d.planUsage === 'object' ? d.planUsage : null) as Record<string, unknown> | null
  if (!p) return null
  const first = num(p.autoPercentUsed)
  const other = num(p.apiPercentUsed)
  const total = num(p.totalPercentUsed)
  if (first === null && other === null && total === null) return null
  const s = (d.spendLimitUsage && typeof d.spendLimitUsage === 'object' ? d.spendLimitUsage : null) as Record<string, unknown> | null
  const limit = Math.max(num(s?.individualLimit) ?? 0, num(s?.pooledLimit) ?? 0)
  const spent = Math.max(num(s?.individualUsed) ?? 0, num(s?.totalSpend) ?? 0)
  const models = Array.isArray(d.autoBucketModels) ? (d.autoBucketModels as unknown[]).filter((m): m is string => typeof m === 'string' && m.length <= 80).slice(0, 200) : null
  const reset = num(d.billingCycleEnd)
  const plan = typeof (d.planName ?? (d.planInfo as { planName?: unknown } | undefined)?.planName) === 'string' ? String(d.planName ?? (d.planInfo as { planName: string }).planName).slice(0, 40) : null
  return {
    at,
    first,
    other,
    total,
    resetAt: reset !== null && reset > 0 ? reset : null,
    onDemand: s ? { enabled: limit > 0, spentCents: spent } : null,
    firstModels: models && models.length ? models : null,
    plan,
  }
}

type FetchFn = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal }) => Promise<{ status: number; json: () => Promise<unknown> }>

const CURSOR_API = 'https://api2.cursor.sh'

/** Why a meter read failed, in a word the console can show. Never the key or the token. */
export type ReadError = 'no_key' | 'refused' | 'rate_limited' | 'unavailable' | 'unreadable' | 'meter_off'

/**
 * @internal Exported for tests too.
 * One meter read for one key: exchange the user API key for a short access
 * token (cached by the caller), then ask for the current period's usage.
 */
export async function readUsage(
  key: string,
  o: { fetch: FetchFn; now: () => number; token?: { value: string; until: number } | null; timeoutMs?: number },
): Promise<{ ok: true; reading: UsageReading; token: { value: string; until: number } } | { ok: false; error: ReadError; retryAfterMs?: number }> {
  const signal = AbortSignal.timeout(o.timeoutMs ?? 20_000)
  const json = { 'Content-Type': 'application/json' }
  let token = o.token && o.token.until > o.now() ? o.token : null
  try {
    if (!token) {
      const ex = await o.fetch(`${CURSOR_API}/auth/exchange_user_api_key`, { method: 'POST', headers: { ...json, Authorization: `Bearer ${key}` }, body: '{}', signal })
      if (ex.status === 401 || ex.status === 403) return { ok: false, error: 'refused' }
      if (ex.status === 429) return { ok: false, error: 'rate_limited', retryAfterMs: RATE_COOL_MS }
      if (ex.status !== 200) return { ok: false, error: 'unavailable' }
      const body = (await ex.json()) as { accessToken?: unknown }
      if (typeof body?.accessToken !== 'string' || !body.accessToken) return { ok: false, error: 'unreadable' }
      token = { value: body.accessToken, until: o.now() + tokenLifeMs(body.accessToken) }
    }
    const r = await o.fetch(`${CURSOR_API}/aiserver.v1.DashboardService/GetCurrentPeriodUsage`, {
      method: 'POST',
      headers: { ...json, 'Connect-Protocol-Version': '1', Authorization: `Bearer ${token.value}` },
      body: '{}',
      signal,
    })
    if (r.status === 401 || r.status === 403) return { ok: false, error: 'refused' }
    if (r.status === 429) return { ok: false, error: 'rate_limited', retryAfterMs: RATE_COOL_MS }
    if (r.status !== 200) return { ok: false, error: 'unavailable' }
    const reading = parseUsage(await r.json(), o.now())
    return reading ? { ok: true, reading, token } : { ok: false, error: 'unreadable' }
  } catch {
    return { ok: false, error: 'unavailable' }
  }
}

/** How long an access token is used: its own expiry less a minute, else 30 minutes. */
function tokenLifeMs(jwt: string, now = Date.now()): number {
  try {
    const payload = JSON.parse(Buffer.from(jwt.split('.')[1] ?? '', 'base64url').toString('utf8')) as { exp?: unknown }
    if (typeof payload.exp === 'number') return Math.max(0, Math.min(payload.exp * 1000 - now - 60_000, 6 * 3_600_000))
  } catch {
    // Not a JWT we can read.
  }
  return 30 * 60_000
}

// ── Refusals ────────────────────────────────────────────────────────────────

export type RefusalKind = 'usage' | 'signin' | 'model' | 'rate' | 'other'

/** @internal Exported for tests too. What kind of "the agent account could not run" a run's text shows (see AGENT_UNAVAILABLE in work-agents.ts). */
export function refusalKind(text: string): RefusalKind {
  if (/\b429\b|Too Many Requests|rate.?limit(?:ed)?\b/i.test(text) && !/usage limit/i.test(text)) return 'rate'
  if (/Authentication required|Invalid API key|run \/login|OAuth token|agent login/i.test(text)) return 'signin'
  if (/Cannot use this model|issue with the selected model/i.test(text)) return 'model'
  if (/usage limit|Increase limits|out of (?:extra )?(?:usage|credits)|You've (?:hit|reached) your|You're out of usage|(?:spend|usage) limit reached|limit reached|credit balance|ActionRequiredError/i.test(text)) return 'usage'
  return 'other'
}

// ── The router ──────────────────────────────────────────────────────────────

/** What the router knows about one account. */
export interface AccountState {
  reading: UsageReading | null
  readError: ReadError | null
  readAt: number | null
  /** R7: spent (usage refusal) until this time, or until a reading shows room again. */
  spentUntil: number
  spentPool: Pool | null
  /** R7: signed out until a reading proves the key, at least until this time. */
  signedOutUntil: number
  /** R7: rate limited until this time. */
  coolUntil: number
  /** Models this account's plan refused, until its reset. */
  modelBlocked: Map<string, number>
  /** R4: on-demand spend at the first reading of this cycle, by cycle end. */
  onDemandBase: { resetAt: number | null; cents: number } | null
  /** R4: on-demand spend rose this cycle: stopped until this time. */
  onDemandUntil: number
  running: number
}

/** @internal Exported for tests too. */
export function newAccountState(): AccountState {
  return { reading: null, readError: null, readAt: null, spentUntil: 0, spentPool: null, signedOutUntil: 0, coolUntil: 0, modelBlocked: new Map(), onDemandBase: null, onDemandUntil: 0, running: 0 }
}

/** @internal Exported for tests too. R2: the pool a model bills on an account (null/auto = Cursor's own Auto, first-party). */
export function poolFor(model: string | null | undefined, reading: UsageReading | null): Pool {
  const m = (model ?? '').trim().toLowerCase()
  if (!m || m === 'auto') return 'first'
  const list = reading?.firstModels?.map((x) => x.toLowerCase())
  if (list) return list.some((x) => x === m || m.startsWith(`${x}-`) || x.startsWith(`${m}-`)) ? 'first' : 'other'
  // No list read yet: Cursor's own model families (the docs' first-party pool).
  return /^(?:composer|cursor-|grok-|auto\b)/.test(m) ? 'first' : 'other'
}

export type Choice =
  | { ok: true; id: string; pool: Pool; metered: boolean; why: string }
  | { ok: false; why: string; retryAt: number | null }

interface Candidate {
  id: string
  priority: number
  resetAt: number | null
  headroom: number
  pool: Pool
  metered: boolean
}

/**
 * @internal Exported for tests too.
 * R1–R9 for one new run. `keys` says which accounts have their key set on
 * this machine. Pure: the caller passes the time.
 */
export function routeAccount(
  i: { accounts: readonly CursorAccountConfig[]; states: ReadonlyMap<string, AccountState>; policy: RoutingPolicy; keys: ReadonlySet<string>; model: string | null | undefined },
  now: number,
): Choice {
  if (!i.accounts.length) return { ok: false, why: 'No Cursor account is set up on this machine.', retryAt: null }
  if (i.policy.paused) return { ok: false, why: 'Every Cursor account on this machine is stopped in the console.', retryAt: null }
  const known: Candidate[] = []
  const unknown: Candidate[] = []
  const blocked: string[] = []
  let nextFree: number | null = null
  const later = (t: number) => {
    if (t > now && (nextFree === null || t < nextFree)) nextFree = t
  }
  for (const acct of i.accounts) {
    const pol = i.policy.accounts.find((p) => p.id === acct.id) ?? { id: acct.id, priority: 99, enabled: true, capFirst: DEFAULT_CAP, capOther: DEFAULT_CAP }
    const st = i.states.get(acct.id) ?? newAccountState()
    // R1
    if (!pol.enabled) {
      blocked.push(`${acct.id} is stopped`)
      continue
    }
    if (!i.keys.has(acct.id)) {
      blocked.push(`${acct.id} has no key on this machine (${acct.keyEnv} is empty)`)
      continue
    }
    if (st.signedOutUntil > now) {
      blocked.push(`${acct.id} refused its key`)
      later(st.signedOutUntil)
      continue
    }
    if (st.coolUntil > now) {
      blocked.push(`${acct.id} is rate limited`)
      later(st.coolUntil)
      continue
    }
    if (st.onDemandUntil > now) {
      blocked.push(`${acct.id} started billing on-demand`)
      later(st.onDemandUntil)
      continue
    }
    const r = st.reading && now - st.reading.at <= STALE_MS ? st.reading : null
    const pool = poolFor(i.model, r)
    const m = (i.model ?? '').toLowerCase()
    const modelUntil = m ? (st.modelBlocked.get(m) ?? 0) : 0
    if (modelUntil > now) {
      blocked.push(`${acct.id}'s plan refused ${i.model}`)
      later(modelUntil)
      continue
    }
    // R7: spent in the pool this run would bill (a refusal names the pool of the run it ended).
    const spentFor = (p: Pool) => st.spentUntil > now && (st.spentPool === null || st.spentPool === p)
    const spent = () => {
      blocked.push(`${acct.id} is spent`)
      later(st.spentUntil)
    }
    if (!r) {
      if (spentFor(pool)) spent()
      else unknown.push({ id: acct.id, priority: pol.priority, resetAt: null, headroom: 0, pool, metered: false })
      continue
    }
    // R4: on-demand on → the cap drops by what the running agents may use before the next reading.
    const margin = r.onDemand?.enabled ? Math.max(1, PERCENT_PER_RUN_HOUR * (READ_INTERVAL_MS / 3_600_000) * (st.running + 1)) : 0
    const capFirst = pol.capFirst - margin
    const capOther = pol.capOther - margin
    // R3; a unified plan has one meter (total) for both pools.
    const usedFirst = r.first ?? r.total
    const usedOther = r.other ?? r.total
    let headroom: number | null = null
    let billed: Pool = pool
    if (pool === 'first' && usedFirst !== null) {
      if (usedFirst < capFirst) headroom = capFirst - usedFirst
      else if (usedOther !== null && usedOther < capOther) {
        headroom = capOther - usedOther
        billed = 'other'
      }
    } else if (pool === 'other' && usedOther !== null && usedOther < capOther) headroom = capOther - usedOther
    if (headroom === null) {
      if (spentFor(pool)) spent()
      else if ((pool === 'first' ? usedFirst : usedOther) === null) {
        unknown.push({ id: acct.id, priority: pol.priority, resetAt: r.resetAt, headroom: 0, pool, metered: false })
      } else {
        blocked.push(`${acct.id} is at its cap`)
        if (r.resetAt) later(r.resetAt)
      }
      continue
    }
    if (spentFor(billed)) {
      spent()
      continue
    }
    known.push({ id: acct.id, priority: pol.priority, resetAt: r.resetAt, headroom, pool: billed, metered: true })
  }
  // R6
  const order = (a: Candidate, b: Candidate) =>
    a.priority - b.priority || (a.resetAt ?? Infinity) - (b.resetAt ?? Infinity) || b.headroom - a.headroom || a.id.localeCompare(b.id)
  known.sort(order)
  const best = known[0]
  if (best) {
    const until = best.resetAt ? `, resets ${new Date(best.resetAt).toISOString().slice(0, 16).replace('T', ' ')} UTC` : ''
    return { ok: true, id: best.id, pool: best.pool, metered: true, why: `${best.id}: ${Math.floor(best.headroom)} points left in ${best.pool === 'first' ? "Cursor's own models" : 'Other Models'}${until}` }
  }
  // R5
  unknown.sort(order)
  const fallback = unknown[0]
  if (fallback && (i.policy.allowUnmetered || i.accounts.length === 1)) {
    return { ok: true, id: fallback.id, pool: fallback.pool, metered: false, why: `${fallback.id}: usage unknown (no fresh meter reading)` }
  }
  // R9
  const meterOff = new Set(i.accounts.filter((a) => !a.meter).map((a) => a.id))
  const parts = [...blocked, ...unknown.map((u) => (meterOff.has(u.id) ? `${u.id}'s usage meter is off (set "meter": true in worker.json to route by remaining credit)` : `${u.id}'s usage is unknown`))]
  const next = nextFree as number | null
  return {
    ok: false,
    why: `No Cursor account can take a run: ${parts.join('; ') || 'none is set up'}.${next ? ` Next one frees up ${new Date(next).toISOString().slice(0, 16).replace('T', ' ')} UTC.` : ''}${unknown.length && !i.policy.allowUnmetered ? ' Accounts with unknown usage run only if you allow them in the console.' : ''}`,
    retryAt: next,
  }
}

/** @internal Exported for tests too. R4 + the "spent" exit of R7: what a new reading changes for an account. */
export function applyReading(st: AccountState, reading: UsageReading, policy: AccountPolicy | undefined, now: number): void {
  st.reading = reading
  st.readAt = now
  st.readError = null
  // A reading proves the key works.
  st.signedOutUntil = 0
  // A new cycle (or the first reading): note on-demand spend as it stands.
  if (!st.onDemandBase || st.onDemandBase.resetAt !== reading.resetAt) {
    st.onDemandBase = { resetAt: reading.resetAt, cents: reading.onDemand?.spentCents ?? 0 }
    st.onDemandUntil = 0
    st.modelBlocked.clear()
  } else if ((reading.onDemand?.spentCents ?? 0) > st.onDemandBase.cents) {
    st.onDemandUntil = reading.resetAt ?? now + SPENT_UNKNOWN_RESET_MS
  }
  if (st.spentUntil > now) {
    const capFirst = policy?.capFirst ?? DEFAULT_CAP
    const capOther = policy?.capOther ?? DEFAULT_CAP
    const used = st.spentPool === 'other' ? (reading.other ?? reading.total) : (reading.first ?? reading.total)
    const cap = st.spentPool === 'other' ? capOther : capFirst
    if (used !== null && used <= cap - ROOM_TO_RETURN) {
      st.spentUntil = 0
      st.spentPool = null
    }
  }
  if (reading.resetAt && reading.resetAt <= now) st.spentUntil = 0
}

/** @internal Exported for tests too. R7: a run on this account ended with a refusal. */
export function applyRefusal(st: AccountState, kind: RefusalKind, o: { pool: Pool; model: string | null | undefined; now: number; retryAfterMs?: number }): void {
  if (kind === 'usage') {
    st.spentUntil = st.reading?.resetAt && st.reading.resetAt > o.now ? st.reading.resetAt : o.now + SPENT_UNKNOWN_RESET_MS
    st.spentPool = o.pool
  } else if (kind === 'signin') {
    st.signedOutUntil = o.now + SIGNED_OUT_MS
  } else if (kind === 'model' && o.model) {
    st.modelBlocked.set(o.model.toLowerCase(), st.reading?.resetAt && st.reading.resetAt > o.now ? st.reading.resetAt : o.now + SPENT_UNKNOWN_RESET_MS)
  } else if (kind === 'rate') {
    st.coolUntil = o.now + (o.retryAfterMs ?? RATE_COOL_MS)
  }
}

/** One account as the heartbeat sends it (worker/protocol.ts → the server's cleanAccounts). No key, no token. */
export interface AccountTelemetry {
  id: string
  email: string | null
  state: 'ready' | 'spent' | 'stopped' | 'signed_out' | 'cooling' | 'on_demand' | 'unknown' | 'no_key'
  first: number | null
  other: number | null
  total: number | null
  resetAt: string | null
  onDemand: { enabled: boolean; spentCents: number } | null
  plan: string | null
  readAgeSec: number | null
  readError: ReadError | null
  running: number
}

const pct = (n: number | null) => (n === null ? null : Math.round(n * 10) / 10)

function accountTelemetry(acct: CursorAccountConfig, st: AccountState, pol: AccountPolicy | undefined, hasKey: boolean, now: number): AccountTelemetry {
  const r = st.reading
  const fresh = r && now - r.at <= STALE_MS
  const state: AccountTelemetry['state'] = !hasKey
    ? 'no_key'
    : pol && !pol.enabled
      ? 'stopped'
      : st.signedOutUntil > now
        ? 'signed_out'
        : st.onDemandUntil > now
          ? 'on_demand'
          : st.spentUntil > now
            ? 'spent'
            : st.coolUntil > now
              ? 'cooling'
              : fresh
                ? 'ready'
                : 'unknown'
  return {
    id: acct.id,
    email: acct.email ? maskEmail(acct.email) : null,
    state,
    first: pct(r?.first ?? null),
    other: pct(r?.other ?? null),
    total: pct(r?.total ?? null),
    resetAt: r?.resetAt ? new Date(r.resetAt).toISOString() : null,
    onDemand: r?.onDemand ?? null,
    plan: r?.plan ? (cleanLine(r.plan) ?? null) : null,
    readAgeSec: st.readAt === null ? null : Math.max(0, Math.round((now - st.readAt) / 1000)),
    readError: st.readError,
    running: st.running,
  }
}

/**
 * The daemon's account router: the states, the meter reads, the policy from
 * the console, and the key for a chosen account. Keys are read from the
 * environment when used and never kept anywhere else.
 */
export function createAccountRouter(o: {
  accounts: readonly CursorAccountConfig[]
  env: NodeJS.ProcessEnv
  fetch: FetchFn
  now: () => number
  log: (line: string) => void
  intervalMs?: number
}) {
  const states = new Map<string, AccountState>(o.accounts.map((a) => [a.id, { ...newAccountState(), readError: a.meter ? null : 'meter_off' }]))
  const tokens = new Map<string, { value: string; until: number }>()
  const nextRead = new Map<string, number>()
  let policy = defaultPolicy(o.accounts)
  let reading: Promise<void> | null = null
  const interval = o.intervalMs ?? READ_INTERVAL_MS
  const keyOf = (id: string): string | null => {
    const a = o.accounts.find((x) => x.id === id)
    const v = a ? o.env[a.keyEnv]?.trim() : undefined
    return v ? v : null
  }
  const keys = () => new Set(o.accounts.filter((a) => keyOf(a.id)).map((a) => a.id))
  const pol = (id: string) => policy.accounts.find((p) => p.id === id)

  async function readOne(a: CursorAccountConfig): Promise<void> {
    const st = states.get(a.id)!
    const key = keyOf(a.id)
    const now = o.now()
    if (!key) {
      st.readError = 'no_key'
      nextRead.set(a.id, now + interval)
      return
    }
    const r = await readUsage(key, { fetch: o.fetch, now: o.now, token: tokens.get(a.id) ?? null })
    if (r.ok) {
      tokens.set(a.id, r.token)
      const before = st.spentUntil > o.now()
      applyReading(st, r.reading, pol(a.id), o.now())
      if (before && st.spentUntil <= o.now()) o.log(`worker: Cursor account ${a.id} has room again; it takes new runs`)
      nextRead.set(a.id, o.now() + interval)
      return
    }
    tokens.delete(a.id)
    st.readError = r.error
    if (r.error === 'refused') st.signedOutUntil = Math.max(st.signedOutUntil, o.now() + SIGNED_OUT_MS)
    nextRead.set(a.id, o.now() + (r.error === 'rate_limited' ? (r.retryAfterMs ?? RATE_COOL_MS) : interval))
  }

  return {
    /** Read every meter that is due (accounts with `meter: false` are never read). Overlapping calls share one pass. */
    poll(): Promise<void> {
      if (reading) return reading
      const now = o.now()
      const due = o.accounts.filter((a) => a.meter && (nextRead.get(a.id) ?? 0) <= now)
      if (!due.length) return Promise.resolve()
      reading = Promise.allSettled(due.map((a) => readOne(a)))
        .then(() => undefined)
        .finally(() => {
          reading = null
        })
      return reading
    },
    /** Read this account's meter at the next poll (after a refusal). */
    readSoon(id: string): void {
      nextRead.set(id, 0)
    },
    choose(model: string | null | undefined): Choice {
      return routeAccount({ accounts: o.accounts, states, policy, keys: keys(), model }, o.now())
    },
    /** The key for a run on this account, read from the environment now. */
    keyFor: keyOf,
    begin(id: string): void {
      const st = states.get(id)
      if (st) st.running++
    },
    end(id: string): void {
      const st = states.get(id)
      if (st) st.running = Math.max(0, st.running - 1)
    },
    /**
     * A run on `id` ended with the account refusing (AGENT_UNAVAILABLE). Returns what kind it was. A
     * refusal whose words were cut off counts as spent: the next reading clears it if the pool has room.
     */
    refused(id: string, detail: string, run: { pool: Pool; model: string | null | undefined }): RefusalKind {
      const st = states.get(id)
      const seen = refusalKind(detail)
      const kind: RefusalKind = seen === 'other' ? 'usage' : seen
      if (!st) return kind
      applyRefusal(st, kind, { ...run, now: o.now() })
      nextRead.set(id, 0)
      o.log(`worker: Cursor account ${id} ${kind === 'usage' ? 'is out of included usage' : kind === 'signin' ? 'refused its key' : kind === 'model' ? `refused the model ${run.model ?? ''}` : kind === 'rate' ? 'is rate limited' : 'could not run'}; new runs go to the next account`)
      return kind
    },
    /** The console's policy from the heartbeat answer; unknown account ids are ignored, missing ones keep their defaults. */
    setPolicy(p: RoutingPolicy | null): void {
      const base = defaultPolicy(o.accounts)
      if (!p) {
        policy = base
        return
      }
      policy = {
        allowUnmetered: p.allowUnmetered,
        paused: p.paused,
        accounts: base.accounts.map((d) => p.accounts.find((x) => x.id === d.id) ?? d),
      }
    },
    policy: () => policy,
    report(): AccountTelemetry[] {
      const now = o.now()
      const k = keys()
      return o.accounts.map((a) => accountTelemetry(a, states.get(a.id)!, pol(a.id), k.has(a.id), now))
    },
    /** For tests. */
    state: (id: string) => states.get(id),
  }
}

export type AccountRouter = ReturnType<typeof createAccountRouter>
