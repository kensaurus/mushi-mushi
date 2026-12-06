/**
 * Load guard for runs against the LIVE console (any non-localhost backend).
 *
 * On 2026-12-05 the first CI run of this suite sent about 200 console API calls a minute for
 * 18 minutes (a cold console boot per test, about 24 calls each), all from a US runner, so each
 * call ran on a US edge and made about 10 database round trips across the Pacific. Real users'
 * calls then timed out during a database stall. So a live run now:
 *
 *   - pins every edge function call to the database's region (`x-region`, FUNCTION_REGION);
 *   - spends from a token bucket: at most E2E_LIVE_RPS backend requests a second on average
 *     (capped at MAX_LIVE_RPS, 0.7; bursts up to E2E_LIVE_BURST), E2E_LIVE_BUDGET in total
 *     (600 by default). A spent budget aborts the run;
 *   - probes `/health/ready` (one cheap database read) before each test. Its first three
 *     answers are the baseline; when the median of the last three is over twice the baseline
 *     (and 800 ms slower), or any probe or page call answers 5xx, the run aborts;
 *   - once aborted, every later test fails at once, before it opens a page or sends anything.
 *
 * The state lives in a file per runner process, because Playwright starts a new worker after a
 * failed test and module state would reset the budget.
 *
 * A local stack (localhost) is not guarded. Before any of this, prod-guard.ts refuses a production
 * run outright unless E2E_ALLOW_PROD=1 and the live /health says it is safe.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { APIRequestContext } from '@playwright/test'

const LOCAL = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/

function supabaseUrl(): string {
  return (process.env.VITE_SUPABASE_URL ?? process.env.SUPABASE_URL ?? '').replace(/\/$/, '')
}

function num(name: string, fallback: number): number {
  const v = Number(process.env[name])
  return Number.isFinite(v) && v > 0 ? v : fallback
}

/** True when the suite talks to a real (non-local) backend. */
export function isLive(): boolean {
  const url = supabaseUrl()
  return !!url && !LOCAL.test(url)
}

/** The most backend requests a second a live run may average, whatever E2E_LIVE_RPS says (T1). */
const MAX_LIVE_RPS = 0.7

function limits() {
  return {
    rps: Math.min(num('E2E_LIVE_RPS', MAX_LIVE_RPS), MAX_LIVE_RPS),
    burst: num('E2E_LIVE_BURST', 30),
    budget: num('E2E_LIVE_BUDGET', 600),
  }
}

/** The database's region: function calls run there, not on the edge nearest the runner. */
export const FUNCTION_REGION = process.env.E2E_FUNCTION_REGION || 'ap-northeast-1'

const SLOW_FACTOR = 2
const SLOW_FLOOR_MS = 800

interface State {
  spent: number
  /** Virtual scheduling (GCRA): the time the next request is due if none had burst. */
  tat: number
  baselineMs: number | null
  probes: number[]
  aborted: string | null
}

function stateFile(): string {
  return process.env.E2E_LIVE_STATE_FILE || path.join(os.tmpdir(), `mushi-e2e-live-${process.ppid}.json`)
}

function read(): State {
  try {
    return JSON.parse(fs.readFileSync(stateFile(), 'utf8')) as State
  } catch {
    return { spent: 0, tat: 0, baselineMs: null, probes: [], aborted: null }
  }
}

function write(s: State): void {
  fs.writeFileSync(stateFile(), JSON.stringify(s))
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b)
  return s[Math.floor(s.length / 2)]
}

/** Why the run stopped, or null. */
export function abortReason(): string | null {
  return isLive() ? read().aborted : null
}

/** Stop the run: this and every later test fail before sending anything. */
export function abortRun(reason: string): void {
  const s = read()
  if (s.aborted) return
  s.aborted = reason
  write(s)
  console.error(`[live-guard] run aborted: ${reason} (${s.spent} requests spent)`)
}

/**
 * Spend one request: reserve the next slot (first come, first served), wait for it, go.
 * Throws once the run is aborted or the budget is used. Reserving under one read-write keeps
 * waiters in order, so a page's background calls can't starve the next test's probe.
 */
export async function takeToken(): Promise<void> {
  if (!isLive()) return
  const { rps, burst, budget } = limits()
  const s = read()
  if (s.aborted) throw new Error(`live guard: run aborted: ${s.aborted}`)
  if (s.spent >= budget) {
    abortRun(`request budget of ${budget} used`)
    throw new Error(`live guard: request budget of ${budget} used`)
  }
  const interval = 1000 / rps
  const now = Date.now()
  const tat = Math.max(s.tat, now)
  const dueAt = tat - (burst - 1) * interval
  s.tat = tat + interval
  s.spent += 1
  write(s)
  if (dueAt > now) await new Promise((r) => setTimeout(r, dueAt - now))
  const after = read().aborted
  if (after) throw new Error(`live guard: run aborted: ${after}`)
}

/** A real (not stubbed) backend answer seen by a page. A 5xx stops the run. */
export function noteBackendStatus(status: number, pathname: string): void {
  if (!isLive() || status < 500) return
  abortRun(`HTTP ${status} from ${pathname.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, ':id')}`)
}

/**
 * Probe the backend before a test (one cheap database read, in FUNCTION_REGION). Aborts the run
 * on a 5xx, a failed probe, or a median of the last three over twice the baseline.
 */
export async function probeBackend(request: APIRequestContext): Promise<void> {
  if (!isLive()) return
  await takeToken()
  const started = Date.now()
  let status = 0
  try {
    const res = await request.get(`${supabaseUrl()}/functions/v1/api/health/ready`, {
      headers: { 'x-region': FUNCTION_REGION },
      timeout: 15_000,
    })
    status = res.status()
  } catch {
    status = 0
  }
  const ms = Date.now() - started
  if (status === 0 || status >= 500) {
    abortRun(status ? `health probe HTTP ${status}` : `health probe failed after ${ms} ms`)
    return
  }
  const s = read()
  s.probes = [...s.probes, ms].slice(-3)
  if (s.baselineMs === null && s.probes.length === 3) s.baselineMs = median(s.probes)
  write(s)
  if (s.baselineMs !== null && s.probes.length === 3) {
    const now = median(s.probes)
    if (now > Math.max(s.baselineMs * SLOW_FACTOR, s.baselineMs + SLOW_FLOOR_MS)) {
      abortRun(`backend slowed: health probe median ${now} ms vs baseline ${s.baselineMs} ms`)
    }
  }
}
