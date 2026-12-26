/**
 * FILE: packages/server/supabase/functions/_shared/safety-stops.ts
 * PURPOSE: Automatic safety stops and kill switches (ADR 0092), the one
 *          question every path that starts or merges work asks first:
 *
 *            dispatch    queue a fix job (dispatch.ts, the fix routes, A2A)
 *            fix         a cloud agent starts a queued fix (fix-worker)
 *            lane        a local lane takes work (POST /v1/worker/claim)
 *            merge_auto  Mushi, an API key or an MCP client merges (gated-merge.ts)
 *            merge       a person merges in the console (kill switch only)
 *            llm         an LLM generation call (byok.ts, kill switch only)
 *
 *          The rules are SQL (migration 20261202230000): `safety_check`
 *          opens any stop the current numbers call for (regressions or
 *          reverts in the window, an AI spend spike or ceiling, a failure
 *          streak) and answers whether the action may run. Inserts into
 *          fix_dispatch_jobs and work_claims are refused by triggers too, so
 *          a path that forgets to ask still cannot start work.
 *
 *          Fail closed: a failed read is "not allowed" with a clear message.
 *          The one exception is a database the migration has not reached
 *          (the function or table does not exist): that is logged as an error
 *          and allowed, so an edge deploy that lands first does not stop
 *          every app. The triggers hold from the moment the migration lands.
 *
 *          Pure apart from the injected client; the notifier is loaded lazily.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { TWO_MORE_TRIES_MS, retryTransientRead } from './error-codes.ts'

export type SafetyAction = 'dispatch' | 'fix' | 'lane' | 'merge' | 'merge_auto' | 'llm'
export type SafetyCode = 'SAFETY_STOP' | 'PROJECT_PAUSED' | 'PLATFORM_PAUSED' | 'SAFETY_UNAVAILABLE'

export interface TrippedStop {
  id: string
  scope: string
  cause: string
  message: string
}

export type SafetyVerdict =
  | { allowed: true; tripped: TrippedStop[] }
  | { allowed: false; code: SafetyCode; reason: string; stopId: string | null; tripped: TrippedStop[] }

/** PostgREST / Postgres codes for "this function or table is not there yet". */
const NOT_DEPLOYED = new Set(['PGRST202', 'PGRST205', '42883', '42P01'])

export const SAFETY_UNAVAILABLE_REASON =
  'Mushi Mushi could not check its safety stops just now, so it did not start this. Try again in a minute.'

/** A database error from a path that hit the insert triggers, or null. */
export function safetyStopFromDbError(err: { message?: string | null; hint?: string | null } | null | undefined): { code: SafetyCode; reason: string } | null {
  const msg = err?.message ?? ''
  if (!msg.startsWith('safety_stop: ')) return null
  const hint = err?.hint ?? ''
  const code: SafetyCode = hint === 'PROJECT_PAUSED' || hint === 'PLATFORM_PAUSED' ? hint : 'SAFETY_STOP'
  return { code, reason: msg.slice('safety_stop: '.length) }
}

/** Turn the RPC answer into a verdict. Anything unexpected is "not allowed". */
export function parseSafetyAnswer(
  data: unknown,
  error: { code?: string | null; message?: string | null } | null,
): SafetyVerdict | 'not_deployed' {
  if (error) {
    if (error.code && NOT_DEPLOYED.has(error.code)) return 'not_deployed'
    return { allowed: false, code: 'SAFETY_UNAVAILABLE', reason: SAFETY_UNAVAILABLE_REASON, stopId: null, tripped: [] }
  }
  const v = data as { allowed?: unknown; code?: unknown; reason?: unknown; stop_id?: unknown; tripped?: unknown } | null
  const tripped = Array.isArray(v?.tripped)
    ? (v!.tripped as Array<Record<string, unknown>>)
        .filter((t) => typeof t?.id === 'string')
        .map((t) => ({ id: String(t.id), scope: String(t.scope ?? ''), cause: String(t.cause ?? ''), message: String(t.message ?? '') }))
    : []
  if (v && v.allowed === true) return { allowed: true, tripped }
  if (v && v.allowed === false && typeof v.reason === 'string' && v.reason) {
    const code = v.code === 'PROJECT_PAUSED' || v.code === 'PLATFORM_PAUSED' || v.code === 'SAFETY_STOP' ? v.code : 'SAFETY_STOP'
    return { allowed: false, code, reason: v.reason, stopId: typeof v.stop_id === 'string' ? v.stop_id : null, tripped }
  }
  return { allowed: false, code: 'SAFETY_UNAVAILABLE', reason: SAFETY_UNAVAILABLE_REASON, stopId: null, tripped }
}

export interface SafetyCheckOptions {
  laneId?: string | null
  /** Read only (`safety_gate`): never opens a stop. The default evaluates first. */
  readOnly?: boolean
  /** For a start nobody repeats (a skill step, a plugin event): ask again shortly when the database was not reached. */
  tryAgain?: boolean
  /** Sends Slack, email and the operator ping for stops this call opened. Defaults to safety-notify.ts. */
  notify?: (db: SupabaseClient, projectId: string, stops: TrippedStop[]) => Promise<void>
  log?: { error: (msg: string, meta?: Record<string, unknown>) => void }
}

/**
 * May `action` run for this app (and lane) now? Opens any stop that is due
 * first (unless `readOnly`) and notifies about it in the background.
 */
export async function safetyCheck(
  db: SupabaseClient,
  projectId: string,
  action: SafetyAction,
  opts: SafetyCheckOptions = {},
): Promise<SafetyVerdict> {
  let data: unknown = null
  let error: { code?: string | null; message?: string | null } | null = null
  try {
    const ask = () => db.rpc(opts.readOnly ? 'safety_gate' : 'safety_check', {
      p_project: projectId,
      p_action: action,
      p_lane: opts.laneId ?? null,
    })
    const res = opts.tryAgain ? await retryTransientRead(ask, TWO_MORE_TRIES_MS) : await ask()
    data = res.data
    error = res.error
  } catch (e) {
    error = { code: null, message: e instanceof Error ? e.message : String(e) }
  }
  const verdict = parseSafetyAnswer(data, error)
  if (verdict === 'not_deployed') {
    opts.log?.error('safety stops are not in this database yet; allowing', { projectId, action })
    return { allowed: true, tripped: [] }
  }
  if (!verdict.allowed && verdict.code === 'SAFETY_UNAVAILABLE') {
    opts.log?.error('safety check failed; refusing', { projectId, action, err: error?.message ?? 'bad answer' })
  }
  if (verdict.tripped.length) {
    const notify = opts.notify ?? (async (d, p, s) => (await import('./safety-notify.ts')).notifySafetyStops(d, p, s))
    // Best effort: the stop is open already; the hourly sweep sends what this misses.
    void notify(db, projectId, verdict.tripped).catch((e) =>
      opts.log?.error('safety stop notification failed', { projectId, err: e instanceof Error ? e.message : String(e) }),
    )
  }
  return verdict
}

// ── The LLM kill switch (read on the hot path; cached briefly) ────────────────

export class LlmPausedError extends Error {
  readonly code = 'LLM_PAUSED'
  constructor(readonly scope: 'platform' | 'project', reason: string | null) {
    super(
      scope === 'platform'
        ? `llm_paused: AI calls are paused for every app by the Mushi Mushi operator${reason ? `: ${reason}` : ''}. They resume when the operator turns them back on.`
        : `llm_paused: AI calls are paused for this app${reason ? `: ${reason}` : ''}. An owner or admin can turn them back on in Mushi Mushi health > Safety stops.`,
    )
    this.name = 'LlmPausedError'
  }
}

export class LlmSwitchUnavailableError extends Error {
  readonly code = 'LLM_SWITCH_UNAVAILABLE'
  constructor(detail: string) {
    super(`llm_switch_unavailable: Mushi Mushi could not check whether AI calls are paused (${detail}), so it did not call the model. Try again in a minute.`)
    this.name = 'LlmSwitchUnavailableError'
  }
}

/** Per isolate: the hot path reads the switches at most every 30 s per app. */
const SWITCH_TTL_MS = 30_000
const switchCache = new Map<string, { at: number; paused: { scope: 'platform' | 'project'; reason: string | null } | null }>()

export function resetLlmSwitchCache(): void {
  switchCache.clear()
}

/**
 * Throws LlmPausedError when the platform or this app has AI calls switched
 * off, LlmSwitchUnavailableError when the switches cannot be read.
 * `projectId: null` (no app, e.g. Ask Mushi before one is chosen) reads the
 * platform switch only.
 */
export async function assertLlmNotPaused(db: SupabaseClient, projectId: string | null, now = Date.now()): Promise<void> {
  const key = projectId ?? '(platform)'
  const hit = switchCache.get(key)
  let paused = hit && now - hit.at < SWITCH_TTL_MS ? hit.paused : undefined
  if (paused === undefined) {
    let data: unknown = null
    let error: { code?: string; message: string } | null = null
    try {
      const q = db.from('automation_switches').select('project_id, llm_paused, reason')
      const res = await (projectId ? q.or(`project_id.is.null,project_id.eq.${projectId}`) : q.is('project_id', null))
      data = res.data
      error = res.error
    } catch (e) {
      error = { message: e instanceof Error ? e.message : String(e) }
    }
    if (error) {
      if (!NOT_DEPLOYED.has(error.code ?? '')) throw new LlmSwitchUnavailableError(error.message)
      paused = null
    } else {
      const rows = (data ?? []) as Array<{ project_id: string | null; llm_paused: boolean | null; reason: string | null }>
      const platform = rows.find((r) => r.project_id == null && r.llm_paused === true)
      const own = rows.find((r) => r.project_id != null && r.llm_paused === true)
      paused = platform
        ? { scope: 'platform', reason: platform.reason?.trim() || null }
        : own
          ? { scope: 'project', reason: own.reason?.trim() || null }
          : null
    }
    switchCache.set(key, { at: now, paused })
  }
  if (paused) throw new LlmPausedError(paused.scope, paused.reason)
}
