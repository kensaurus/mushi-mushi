/**
 * FILE: apps/admin/src/lib/supabase.ts
 * PURPOSE: Supabase client initialization with cloud fallback.
 *          When no VITE_SUPABASE_URL is set, falls back to Mushi Mushi Cloud
 *          so the app works out-of-the-box without any .env setup.
 */

import { createClient } from '@supabase/supabase-js'
import { withDeadline } from './withDeadline'
import { safePath } from './safePath'
import * as Sentry from '@sentry/react'
import type { ZodType } from 'zod'
import { debugLog, debugWarn, debugError } from './debug'
import { RESOLVED_SUPABASE_URL, RESOLVED_SUPABASE_ANON_KEY, RESOLVED_API_URL } from './env'
import {
  getActiveProjectIdForApi,
  getActiveProjectIdFromUrl,
  isValidProjectId,
} from './activeProject'
import { ACTIVE_ORG_EVENT, getActiveOrgIdSnapshot, isValidOrgId } from './activeOrg'
import { coerceApiResult, errorFromBody, type ApiResult } from './apiEnvelope'
import { clearLastGood, registerLastGoodKey, rememberLastGood } from './lastGoodCache'
import { batchShellRead, isShellRead } from './shellBatch'
import { clearShellReads, readShellRead, writeShellRead } from './shellReadStore'
import { forgetHasAnyProject, forgetProjectNames } from './projectPresence'
import { forgetNeeds } from './needsYouStore'
import type * as CrossTeamProject from './crossTeamProject'
import { inUserRetry } from './userRetry'
import { askAgain, NO_ANSWER, NO_CONNECTION, NOT_SENT, noNetwork } from './connection'
import { dropKept, wipeDevice } from './onDevice'
import { isKeptPath, keepRead, readKept } from './keptReads'
import { fetchKeepingSession, isUnreached, wholeStoredSession } from './storedSession'
import { wroteSomething } from './iconNumber'

const authOptions = {
  // Web defaults are true today, but making them explicit documents the
  // session-continuity contract for the admin console: reloads restore the
  // existing session, tokens refresh in the background, and recovery links
  // are detected from the URL fragment/query payload.
  persistSession: true,
  autoRefreshToken: true,
  detectSessionInUrl: true,
}

export const supabase = createClient(RESOLVED_SUPABASE_URL, RESOLVED_SUPABASE_ANON_KEY, {
  auth: authOptions,
  global: { fetch: fetchKeepingSession },
})

const API_BASE = RESOLVED_API_URL

let _cachedToken: string | null = null
let _tokenExpiresAt = 0
/** The signed-in user, for keying the shell reads kept across page loads (shellReadStore.ts). */
let _cachedUserId: string | null = null

/** The session needs a new token and the sign-in server cannot be reached: nothing can be sent as this person. */
let _signInUnreached = false
/** Without a network the library keeps trying for up to 30 s. A server on this machine answers well within this. */
const NO_NETWORK_WAIT_MS = 1_500

type SessionAnswer = Awaited<ReturnType<typeof supabase.auth.getSession>>

async function readSession(): Promise<SessionAnswer | null> {
  // Asked once already since the network went: the next read need not wait again.
  if (noNetwork() && _signInUnreached) return null
  const answer = supabase.auth.getSession()
  if (!noNetwork()) return answer
  let timer: ReturnType<typeof setTimeout> | undefined
  const waited = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), NO_NETWORK_WAIT_MS)
  })
  try {
    return await Promise.race([answer, waited])
  } finally {
    clearTimeout(timer)
  }
}

async function getAccessToken(forceRefresh = false): Promise<string | null> {
  const now = Date.now() / 1000
  if (!forceRefresh && _cachedToken && _tokenExpiresAt > now + 30) return _cachedToken

  const answer = await readSession()
  let session = answer?.data.session ?? null
  _signInUnreached = !session && (answer === null || isUnreached(answer.error))
  if (!session) {
    _cachedToken = null
    _cachedUserId = null
    return null
  }
  _cachedUserId = session.user?.id ?? null

  const expiresAt = session.expires_at ?? 0
  if (forceRefresh || expiresAt <= now + 30) {
    const { data: refreshed, error } = await supabase.auth.refreshSession()
    if (!error && refreshed.session) {
      session = refreshed.session
    } else if (expiresAt <= now) {
      _cachedToken = null
      return null
    }
  }

  _cachedToken = session.access_token
  _tokenExpiresAt = session.expires_at ?? 0
  return _cachedToken
}

/**
 * Use the session Supabase Auth holds now for the next request (R4-2). A passkey or authenticator
 * check gives the session a new access token whose `amr` carries the check; the API reads proof
 * from that token, so a request sent right after must not use the older cached one. Reads the
 * stored session only: never a refresh, which is not needed and would cost a round trip.
 */
export async function syncAccessToken(): Promise<void> {
  const { data } = await supabase.auth.getSession()
  const session = data.session
  _cachedToken = session?.access_token ?? null
  _tokenExpiresAt = session?.expires_at ?? 0
  _cachedUserId = session?.user?.id ?? _cachedUserId
}

supabase.auth.onAuthStateChange((event, session) => {
  _cachedToken = session?.access_token ?? null
  _tokenExpiresAt = session?.expires_at ?? 0
  _cachedUserId = session?.user?.id ?? null
  debugLog('auth', `State changed: ${event}`, {
    email: session?.user?.email,
    expiresAt: session?.expires_at,
  })
})

export type { ApiResult } from './apiEnvelope'

// ─── Request dedup + micro-cache ────────────────────────────────────────────
//
// The admin console mounts ~17 components that each call `useSetupStatus()`
// (DashboardPage, FixesPage, FirstRunTour,
// NextStep, ProjectSwitcher, GettingStartedEmpty, etc). Without dedup,
// every page load fires GET /v1/admin/setup 12+ times in parallel — wasted
// bandwidth, wasted Supabase function invocations, and duplicated render-time
// loading flickers. Same problem with /v1/admin/dashboard and /v1/admin/billing.
//
// Strategy:
//  1. Coalesce identical concurrent requests onto a single in-flight promise.
//  2. Hold the resolved value for COALESCE_TTL_MS so a component mounting
//     50ms after another doesn't trigger a second network round-trip.
//  3. Only dedupe IDEMPOTENT verbs (GET / HEAD) — never POST / PATCH / DELETE,
//     because those are intentional state mutations and must always run.
//  4. Bypass dedup whenever an explicit `cache: 'no-store'` is passed, so
//     `reload()` paths can force a fresh fetch.
//  5. Bound the `recent` map at MAX_CACHE_ENTRIES with FIFO eviction so a
//     long-running session that hits many distinct query-param permutations
//     can't grow the map without bound.
const COALESCE_TTL_MS = 200
const MAX_CACHE_ENTRIES = 64
/**
 * Shell reads that the header, switchers and the page all ask for. A lazily
 * loaded page mounts 250-500 ms after the shell, past the 200 ms window, so
 * each was fetched twice on most pages. They change only through this
 * console's own writes (which clear the cache, below) or a team/project
 * switch (which changes the key), so holding them a few seconds is safe.
 * `reload()` paths still bypass with `cache: 'no-store'`.
 */
// 2026-12-04: 5 s -> 30 s, plus billing and the AI-key badge (privacy-status). Each page view
// re-read all of them: 21k api calls an hour on 2026-12-04 09Z (privacy-status 1.8k, billing 1.1k,
// entitlements 1.1k), and every console call slowed with the load (/admin/projects p90 0.8 s at
// 800 calls an hour, 3.5-4.5 s at 15-21k). They still clear on any write and on reload().
// 2026-12-07 (MB-089, lead): 30 s -> 60 s, with the sidebar counts: a second navigation within a
// minute re-reads only its page and the activity feed (46 reads instead of 126).
const SHELL_READ_TTL_MS = 60_000
const SHELL_READ_PATHS = new Set([
  '/v1/admin/setup',
  '/v1/admin/projects',
  '/v1/admin/entitlements',
  '/v1/admin/billing',
  '/v1/admin/privacy-status',
  '/v1/org',
])
const inFlight = new Map<string, Promise<ApiResult<unknown>>>()
const recent = new Map<string, { value: ApiResult<unknown>; expiresAt: number }>()

/**
 * Shell reads kept across page loads (shellReadStore.ts) and for how long. A reload, a deep link
 * or a new tab re-read every one of them (2026-12-05: about 10 calls per page load, half of the
 * console's API calls during the database outage). Every
 * `reload()` uses `cache: 'no-store'` and still go out.
 */
const PERSISTED_SHELL_MAX_AGE_MS: ReadonlyMap<string, number> = new Map<string, number>([
  ...[...SHELL_READ_PATHS].map((p): [string, number] => [p, SHELL_READ_TTL_MS]),
  // The check cards' numbers (pages/ChecksPage.tsx): reused for 60 s (MB-089). A write clears them.
  ['/v1/admin/workspace/nav-meta', SHELL_READ_TTL_MS],
  ['/v1/sdk/latest-version', 5 * 60_000],
])

/** Goes up with every drop: a read that was out when one happened is answered but not kept. */
let keptGeneration = 0

/**
 * Forget every kept answer, in this tab and across loads: after a write, a 401/403, an app this
 * person no longer reaches, sign-out, another user or another team (lead 2026-12-07). The reuse is
 * in the browser only; the server checks access on every request that goes out.
 */
function dropKeptReads(): void {
  keptGeneration += 1
  recent.clear()
  clearShellReads()
}

/** A reload of a shell read replaces that answer, so the path's other views (`?view=plan`) go too. */
function dropKeptViews(path: string): void {
  const base = path.split('?')[0] ?? path
  for (const key of recent.keys()) if (key.split('?')[0]?.endsWith(`:${base}`)) recent.delete(key)
  clearShellReads(base)
}

if (typeof window !== 'undefined') {
  let team = getActiveOrgIdSnapshot()
  window.addEventListener(ACTIVE_ORG_EVENT, () => {
    const next = getActiveOrgIdSnapshot()
    // The first team of a visit is not a switch.
    if (team && next !== team) dropKeptReads()
    team = next
  })
}

function persistedMaxAge(path: string): number | null {
  return PERSISTED_SHELL_MAX_AGE_MS.get(path.split('?')[0] ?? path) ?? null
}

async function shellReadUserId(): Promise<string | null> {
  if (_cachedUserId) return _cachedUserId
  await getAccessToken()
  return _cachedUserId
}

function ttlForPath(path: string): number {
  return SHELL_READ_PATHS.has(path.split('?')[0] ?? path) ? SHELL_READ_TTL_MS : COALESCE_TTL_MS
}

function rememberRecent(key: string, path: string, value: ApiResult<unknown>): void {
  // Never hold on to a failure: the next caller should retry, not inherit it.
  if (!value.ok) return
  recent.set(key, { value, expiresAt: Date.now() + ttlForPath(path) })
  if (recent.size > MAX_CACHE_ENTRIES) {
    // Map iteration order is insertion order, so the first key is the oldest.
    const oldest = recent.keys().next().value
    if (oldest !== undefined) recent.delete(oldest)
  }
}

/**
 * The key must name every header that changes the answer. `scope` decides
 * which tenant headers are sent, so a `scope: 'none'` read (all teams) must
 * never be served to a `scope: 'project'` caller of the same path, or vice
 * versa — the key carries exactly the ids that will be sent.
 */
function coalesceKey(
  method: string,
  path: string,
  body: BodyInit | null | undefined,
  scope: 'enumeration' | 'project' | 'none' = 'project',
): string | null {
  if (method !== 'GET' && method !== 'HEAD') return null
  if (body != null) return null
  // The team's project list ignores X-Mushi-Project-Id server-side
  // (enumerateAccessibleProjectIds), so a `project`-scoped and an
  // `enumeration`-scoped read of it are the same answer: share one key.
  const effective = scope === 'project' && PROJECT_BLIND_PATHS.has(path.split('?')[0] ?? path) ? 'enumeration' : scope
  const org = effective === 'none' ? 'no-org' : getActiveOrgIdSnapshot() ?? 'no-org'
  const project = effective === 'project' ? getActiveProjectIdForApi() ?? 'no-project' : 'no-project'
  return `${method}:${effective}:${org}:${project}:${path}`
}

const PROJECT_BLIND_PATHS: ReadonlySet<string> = new Set(['/v1/admin/projects'])

// ─── Team gate for deep links (A4) ─────────────────────────────────────────
//
// A Slack or email link can name `?project=` in a team other than the stored
// active team. Sending the first requests with the stored team's
// X-Mushi-Org-Id 404s every panel (PROJECT_NOT_FOUND) until something
// notices. So before the first team-scoped request, when the URL's project is
// not known to be in the active team, resolve its team (one read of the
// cross-team directory) and switch to it. Requests wait for that, up to
// TENANT_GATE_TIMEOUT_MS, then go out regardless (fail open).
const TENANT_GATE_TIMEOUT_MS = 3_000
let tenantGate: { projectId: string; promise: Promise<void> } | null = null
type CrossTeamModule = typeof CrossTeamProject
let crossTeamModule: CrossTeamModule | null = null

async function loadCrossTeam(): Promise<CrossTeamModule> {
  // Dynamic: crossTeamProject imports apiFetch from this module.
  crossTeamModule ??= await import('./crossTeamProject')
  return crossTeamModule
}

function settleWithin(promise: Promise<void>): Promise<void> {
  return Promise.race([
    promise,
    new Promise<void>((resolve) => setTimeout(resolve, TENANT_GATE_TIMEOUT_MS)),
  ])
}

/** Wait until the URL's project and the active team agree (or give up). */
async function waitForTenant(scope: 'enumeration' | 'project' | 'none'): Promise<void> {
  if (scope === 'none') return
  const projectId = getActiveProjectIdFromUrl()
  if (!projectId) return
  if (tenantGate?.projectId === projectId) return settleWithin(tenantGate.promise)
  const crossTeam = await loadCrossTeam()
  if (tenantGate?.projectId === projectId) return settleWithin(tenantGate.promise)
  if (!crossTeam.urlProjectNeedsTeamCheck(projectId, getActiveOrgIdSnapshot())) return
  // Seen in another team before: switch now instead of waiting on the read.
  if (crossTeam.switchToKnownTeam(projectId)) return
  // Signed out: nothing to resolve yet. Leave the gate unset so the check
  // runs again after sign-in instead of being spent on a 401.
  if (!(await getAccessToken())) return
  if (tenantGate?.projectId === projectId) return settleWithin(tenantGate.promise)
  const gate = {
    projectId,
    promise: crossTeam.resolveTeamForProject(projectId).then(
      (outcome) => {
        if (outcome === 'retry' && tenantGate === gate) tenantGate = null
      },
      () => {},
    ),
  }
  tenantGate = gate
  return settleWithin(gate.promise)
}

export function invalidateApiCache(pathPrefix?: string): void {
  clearShellReads(pathPrefix)
  if (!pathPrefix) {
    inFlight.clear()
    recent.clear()
    // A new user or team: a backoff earned under the old one does not apply (MB-089).
    serverFailures.clear()
    return
  }
  for (const key of inFlight.keys()) if (key.includes(pathPrefix)) inFlight.delete(key)
  for (const key of recent.keys()) if (key.includes(pathPrefix)) recent.delete(key)
}

/**
 * FE-API-1 (audit 2026-04-21): optional runtime validation of the response
 * payload against a Zod schema. Without this, a backend contract drift (field
 * renamed, nullable suddenly null) silently produces `undefined` renders or
 * cryptic `Cannot read properties of undefined` deep inside a table row. With
 * a schema, the failure surfaces at the fetch boundary with the actual parse
 * error, breadcrumbed into Sentry so we see the mismatch the first time any
 * user hits it. Passing `schema` is opt-in per call site so we can roll out
 * validation incrementally on the top-10 endpoints first.
 */
export interface ApiFetchOptions<T> extends RequestInit {
  schema?: ZodType<T>
  /** When set, sends Idempotency-Key on POST/PATCH/DELETE mutations. */
  idempotencyKey?: string
  /**
   * Tenant scope headers sent to the API:
   * - `enumeration`: org only (project list / setup / switcher)
   * - `project`: org + active project (default)
   * - `none`: no tenant context headers
   */
  scope?: 'enumeration' | 'project' | 'none'
  /** A person pressed Retry: send the read now, even while its server-failure backoff runs (MB-089). */
  userRetry?: boolean
}

/** Whose reads are kept on the phone: the stored session's, which is still there without a connection. */
function signedInUserId(): string | null {
  return wholeStoredSession(supabase.auth['storageKey'])?.user.id ?? null
}

/** Without a network the words are ours, never the browser's "Failed to fetch" with the server's name. */
const withoutNetwork = (method: string) => (method === 'GET' ? NO_CONNECTION : NOT_SENT)

/**
 * One request to the API. When the server cannot be reached, a read that the installed app keeps
 * (keptReads.ts) is answered with the last good answer and its time (`keptAt`). A write is never
 * answered from the phone and never sent later by itself.
 */
export async function apiFetch<T>(path: string, options?: ApiFetchOptions<T>): Promise<ApiResult<T>> {
  const value = await request<T>(path, options)
  const unreached = !value.ok && (value.error?.code === 'NETWORK_ERROR' || value.error?.code === 'TIMEOUT')
  if (!unreached) return value
  const method = (options?.method ?? 'GET').toUpperCase()
  // Many cards print a refused change's own words, so those are words; a read keeps the cause for its panel's Details.
  const words = noNetwork() ? withoutNetwork(method) : method !== 'GET' && value.error?.code === 'NETWORK_ERROR' ? NO_ANSWER : null
  const said = words ? { ...value, error: { ...value.error!, message: words } } : value
  if (method !== 'GET' || options?.body != null || !isKeptPath(path)) return said
  const key = coalesceKey(method, path, null, options?.scope ?? 'project')
  const user = signedInUserId()
  const kept = key && user ? await readKept<T>(user, key, path) : null
  return kept ? { ok: true, data: kept.data, keptAt: kept.at } : said
}

async function request<T>(
  path: string,
  options?: ApiFetchOptions<T>,
): Promise<ApiResult<T>> {
  const method = (options?.method ?? 'GET').toUpperCase()
  const scope = options?.scope ?? 'project'
  // Read before the first await: the Retry handler that called us is still running (userRetry.ts).
  const userRetry = options?.userRetry === true || inUserRetry()
  // Before the cache key and headers are read: both depend on the team.
  await waitForTenant(scope)
  const cacheKey =
    options?.cache === 'no-store' ? null : coalesceKey(method, path, options?.body, scope)
  // Shell reads kept across page loads belong to the user signed in when the request starts;
  // an answer is kept only if that user is still the one signed in when it arrives.
  const persistMaxAge = method === 'GET' && options?.body == null ? persistedMaxAge(path) : null
  const requestUser = persistMaxAge == null ? null : await shellReadUserId()
  // A write may change any cached read (a new project, a saved setting), so
  // drop the held answers before it goes out, and again once it has landed (below).
  const isWrite = method !== 'GET' && method !== 'HEAD'
  const keptBy = method === 'GET' && isKeptPath(path) ? signedInUserId() : null
  if (isWrite) dropKeptReads()
  else if (persistMaxAge != null && options?.cache === 'no-store') dropKeptViews(path)
  const generation = keptGeneration

  if (cacheKey) {
    const cached = recent.get(cacheKey)
    if (cached) {
      if (cached.expiresAt > Date.now()) {
        return cached.value as ApiResult<T>
      }
      // Stale — drop it eagerly so the map stays trimmed even when callers
      // never re-request a path that was hit once.
      recent.delete(cacheKey)
    }
    const pending = inFlight.get(cacheKey) as Promise<ApiResult<T>> | undefined
    if (pending) return pending
    // A shell read kept from an earlier page load (shellReadStore.ts) answers without a call.
    if (persistMaxAge != null && requestUser) {
      const stored = readShellRead(requestUser, cacheKey, persistMaxAge)
      if (stored) {
        const value = stored.value as ApiResult<T>
        recent.set(cacheKey, { value, expiresAt: stored.at + Math.min(persistMaxAge, ttlForPath(path)) })
        if (value.ok) rememberLastGood(cacheKey, value.data)
        return value
      }
      const raced = inFlight.get(cacheKey) as Promise<ApiResult<T>> | undefined
      if (raced) return raced
    }
  }

  // The shell's reads of a page load share one request (shellBatch.ts); a reload or a person's Retry goes out alone.
  const batch = cacheKey != null && !userRetry && !options?.signal && isShellRead(path, scope)
  const promise = doFetch<T>(path, options, method, userRetry, batch)
  if (isWrite) {
    // Reads still out may have been answered before the change: the next caller asks again.
    const landed = () => {
      inFlight.clear()
      dropKeptReads()
      wroteSomething()
    }
    promise.then(landed, landed)
  }
  if (scope === 'project') {
    // The gate checks a project's team once per project. If the team changed since (another
    // tab, or this one), the API answers PROJECT_NOT_FOUND: forget that check, so the next
    // request (Retry) resolves the team again instead of failing the same way (UW-3).
    promise
      .then((value) => {
        if (!value.ok && value.error?.code === 'PROJECT_NOT_FOUND') tenantGate = null
      })
      .catch(() => {})
  }
  if (cacheKey) {
    inFlight.set(cacheKey, promise as Promise<ApiResult<unknown>>)
    promise
      .then((value) => {
        if (generation === keptGeneration) rememberRecent(cacheKey, path, value as ApiResult<unknown>)
      })
      .catch(() => {})
      .finally(() => {
        if (inFlight.get(cacheKey) === promise) inFlight.delete(cacheKey)
      })
  }
  // `no-store` reloads skip the micro-cache but still refresh the last good
  // answer, so the next visit to this page opens on current data.
  const lastGoodKey = cacheKey ?? coalesceKey(method, path, options?.body, scope)
  if (lastGoodKey) {
    promise
      .then((value) => {
        if (!value.ok) return
        rememberLastGood(lastGoodKey, value.data)
        if (keptBy && keptBy === signedInUserId()) void keepRead(keptBy, lastGoodKey, path, value.data)
        if (persistMaxAge != null && generation === keptGeneration && requestUser && requestUser === _cachedUserId) {
          // A `no-store` refresh replaces the held and kept answers too, so the next read is not older.
          if (!cacheKey) rememberRecent(lastGoodKey, path, value as ApiResult<unknown>)
          writeShellRead(requestUser, lastGoodKey, value)
        }
      })
      .catch(() => {})
  }
  return promise
}

// Pages paint the last good answer for a request while they refetch it
// (lastGoodCache.ts); lookups must use the same key this module stores with.
registerLastGoodKey((path, scope) => coalesceKey('GET', path, null, scope))

let lastGoodUserId: string | null = null
supabase.auth.onAuthStateChange((event, session) => {
  const userId = session?.user?.id ?? null
  if (event === 'SIGNED_OUT' || (lastGoodUserId && userId && userId !== lastGoodUserId)) {
    clearLastGood()
    inFlight.clear()
    dropKeptReads()
    forgetHasAnyProject()
    forgetProjectNames()
    forgetNeeds()
    // Signed out, here or by the server: nothing stays on the phone. Another account: only its own reads.
    void (event === 'SIGNED_OUT' ? wipeDevice() : dropKept())
  }
  if (userId) lastGoodUserId = userId
  // The first new token after a time without a connection: what failed or was kept can be read now.
  if (event === 'TOKEN_REFRESHED' && _signInUnreached) {
    _signInUnreached = false
    askAgain()
  }
})

/** POST/PATCH/DELETE helper — auto-generates Idempotency-Key unless provided. */
export async function apiFetchMutate<T>(
  path: string,
  options?: ApiFetchOptions<T>,
): Promise<ApiResult<T>> {
  const method = (options?.method ?? 'POST').toUpperCase()
  const idempotencyKey = options?.idempotencyKey ?? crypto.randomUUID()
  return apiFetch<T>(path, { ...options, method, idempotencyKey })
}

/** Deadline for a console read; the slowest healthy route measured 4.5 s cold. */
const GET_TIMEOUT_MS = 15_000

/**
 * MB-089: a read the server failed (5xx, 503 included) is not sent again at once. During an
 * incident every panel, sibling component and realtime reload asking again doubled the load
 * (2026-12-07). After a failure the same GET waits 2 s, then 4 s, 8 s … at most 60 s; while it
 * waits, a caller gets the failure back without a request. A hidden tab never sends it again
 * until it is visible. A success clears the wait. A person's Retry goes out at once (userRetry);
 * if that fails too, the wait for everyone else grows.
 */
const SERVER_FAIL_BACKOFF_MS = 2_000
const SERVER_FAIL_BACKOFF_CAP_MS = 60_000
const serverFailures = new Map<string, { failures: number; until: number; last: ApiResult<unknown> }>()

/** @internal Exported for tests. The wait after `failures` server failures in a row. */
export function serverFailBackoffMs(failures: number): number {
  return Math.min(SERVER_FAIL_BACKOFF_MS * 2 ** Math.max(0, failures - 1), SERVER_FAIL_BACKOFF_CAP_MS)
}

function backoffKey(method: string, path: string): string | null {
  return method === 'GET' ? `${method} ${path}` : null
}

function heldServerFailure(key: string | null): ApiResult<unknown> | null {
  if (!key) return null
  const f = serverFailures.get(key)
  if (!f) return null
  const hidden = typeof document !== 'undefined' && document.visibilityState === 'hidden'
  return Date.now() < f.until || hidden ? f.last : null
}

function noteServerOutcome(key: string | null, status: number | null, value: ApiResult<unknown>): void {
  if (!key) return
  if (status != null && status >= 500) {
    const failures = (serverFailures.get(key)?.failures ?? 0) + 1
    serverFailures.set(key, { failures, until: Date.now() + serverFailBackoffMs(failures), last: value })
  } else if (value.ok) {
    serverFailures.delete(key)
  }
}

/**
 * Request bucket (server _shared/request-bucket-gate.ts, determinism T2): a 429 says how long
 * to wait in Retry-After. Every request from this tab then waits that long (capped), and the
 * refused request is sent once more after the wait. The server refused it in auth, before any
 * route ran, so sending it again is safe for a write too.
 */
const MAX_RETRY_AFTER_MS = 30_000
let slowDownUntil = 0

function retryAfterMs(res: Response): number {
  const s = Number(res.headers.get('Retry-After'))
  return Number.isFinite(s) && s > 0 ? Math.min(s * 1000, MAX_RETRY_AFTER_MS) : 5_000
}

function waitOutSlowDown(signal: AbortSignal | undefined): Promise<void> {
  const ms = slowDownUntil - Date.now()
  if (ms <= 0) return Promise.resolve()
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason)
    const t = setTimeout(resolve, ms)
    signal?.addEventListener('abort', () => {
      clearTimeout(t)
      reject(signal.reason)
    }, { once: true })
  })
}

/** Pages ask again by themselves after a server failure (usePageData): the same failure is told once in ten minutes, not at each try. */
const toldFailures = new Map<string, number>()
function firstTellingOf(failure: string): boolean {
  const last = toldFailures.get(failure)
  if (last !== undefined && Date.now() - last < 600_000) return false
  toldFailures.set(failure, Date.now())
  return true
}

async function doFetch<T>(
  path: string,
  options: ApiFetchOptions<T> | undefined,
  method: string,
  userRetry: boolean,
  batch: boolean,
): Promise<ApiResult<T>> {
  // MB-089: a read the server just failed waits out its backoff instead of going out again.
  const bKey = backoffKey(method, path)
  const held = userRetry ? null : heldServerFailure(bKey)
  if (held) {
    debugWarn('api', `${method} ${path} → held after a server failure (backing off)`)
    return held as ApiResult<T>
  }
  let status: number | null = null
  const result = await doFetchOnce<T>(path, options, method, batch, (s) => {
    status = s
  })
  if (bKey && !result.ok && status != null && status >= 500) result.serverFailed = true
  noteServerOutcome(bKey, status, result as ApiResult<unknown>)
  return result
}

async function doFetchOnce<T>(
  path: string,
  options: ApiFetchOptions<T> | undefined,
  method: string,
  batch: boolean,
  onStatus: (status: number) => void,
): Promise<ApiResult<T>> {
  const url = `${API_BASE}${path}`
  const seenPath = safePath(path)
  const t0 = performance.now()

  debugLog('api', `${method} ${path}`)

  // Mint outside the try so network-failure catch can still attach it.
  const requestId =
    (typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID()
      : `req-${Date.now()}`
    ).slice(0, 12)

  try {
    const scope = options?.scope ?? 'project'
    const storedProjectId = scope === 'project' ? getActiveProjectIdForApi() : null
    const storedOrgId = scope === 'none' ? null : getActiveOrgIdSnapshot()
    const activeProjectId =
      storedProjectId && isValidProjectId(storedProjectId) ? storedProjectId : null
    const activeOrgId = storedOrgId && isValidOrgId(storedOrgId) ? storedOrgId : null

    // A GET that hangs used to hold its panel on a skeleton forever. Writes
    // keep no deadline: dispatch and Ask Mushi can legitimately run long.
    // The deadline covers the session step too (2026-12-01, Screens' "Checking
    // your repo…" never ended): reading or refreshing the session waits on the
    // auth lock that other tabs share, and a stalled lock held the read before
    // its own timeout had even started.
    const deadline = options?.signal ?? (method === 'GET' ? AbortSignal.timeout(GET_TIMEOUT_MS) : undefined)
    let res: Response | null = null
    let retried429 = false
    for (let attempt = 0; attempt < 2; attempt++) {
      await waitOutSlowDown(deadline)
      const token = await withDeadline(getAccessToken(attempt > 0), deadline)
      // Sent without a token it would come back as "not signed in".
      if (!token && _signInUnreached) throw new TypeError('Failed to fetch')
      if (batch && token && attempt === 0) {
        // The batch carries the team and app; the server sends each read only the headers its scope takes.
        const project = getActiveProjectIdForApi()
        const org = getActiveOrgIdSnapshot()
        res = await batchShellRead(path, {
          apiBase: API_BASE,
          token,
          orgId: org && isValidOrgId(org) ? org : null,
          projectId: project && isValidProjectId(project) ? project : null,
        })
      } else res = null
      res ??= await fetch(url, {
        ...options,
        signal: deadline,
        headers: {
          'Content-Type': 'application/json',
          'X-Request-Id': requestId,
          ...(options?.idempotencyKey ? { 'Idempotency-Key': options.idempotencyKey } : {}),
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...(activeProjectId ? { 'X-Mushi-Project-Id': activeProjectId } : {}),
          // Also stamp legacy `x-org-id` for any remote handlers that still
          // read that name (portfolio briefly did before getOrgIdFromContext).
          ...(activeOrgId
            ? { 'X-Mushi-Org-Id': activeOrgId, 'x-org-id': activeOrgId }
            : {}),
          ...options?.headers,
        },
      })
      if (res.status === 429) {
        slowDownUntil = Math.max(slowDownUntil, Date.now() + retryAfterMs(res))
        debugWarn('api', `${method} ${path} → 429, waiting before one more try`)
        if (retried429) break
        retried429 = true
        attempt-- // the same attempt again, after the wait at the top of the loop
        continue
      }
      if (res.status !== 401 || attempt > 0) break
      const peek = await res.clone().text()
      if (!peek.includes('INVALID_TOKEN') && !peek.includes('MISSING_AUTH')) break
      debugWarn('api', `${method} ${path} → 401, refreshing session and retrying once`)
    }

    if (!res) {
      return {
        ok: false,
        requestId,
        error: { code: 'NETWORK_ERROR', message: 'Request failed', requestId },
      }
    }

    onStatus(res.status)
    const ms = Math.round(performance.now() - t0)
    const responseRequestId =
      res.headers.get('X-Request-Id')?.trim() ||
      res.headers.get('x-request-id')?.trim() ||
      requestId

    const attachRequestId = <TResult>(result: ApiResult<TResult>): ApiResult<TResult> => ({
      ...result,
      requestId: responseRequestId,
      error: result.error
        ? { ...result.error, requestId: result.error.requestId ?? responseRequestId }
        : result.error,
    })

    if (!res.ok) {
      const body = await res.text()
      debugWarn('api', `${method} ${path} → ${res.status} (${ms}ms)`, { body: body.slice(0, 200) })
      // Refused, or the app is out of reach: access may have changed, so nothing kept is trusted.
      if (res.status === 401 || res.status === 403 || body.includes('"PROJECT_NOT_FOUND"')) dropKeptReads()
      // The same for what is on the phone, when it is one of those reads that was refused. A panel
      // this role may never read is refused on every page, and says nothing about the rest.
      if (body.includes('"PROJECT_NOT_FOUND"') || ((res.status === 401 || res.status === 403) && isKeptPath(path))) void dropKept()
      // Entitlement gate (Phase 1d, 2026-04-27): the server's
      // `requireFeature` middleware returns 402 + `code: 'feature_not_in_plan'`
      // when a Free user tries to hit a paid endpoint (SSO, BYOK, plugins,
      // intelligence). We dispatch a window event so a single root-mounted
      // <UpgradePromptHost> can render the modal once, instead of every
      // calling site having to know the upgrade UX. The original error
      // body still propagates to the caller via the JSON.parse below so
      // callers that want their own inline UI (the gated *pages* render
      // <UpgradePrompt> in-place anyway) keep working.
      // Two-step sign-in required by the team (ADR 0093): one root-mounted
      // <TwoStepRequiredHost> asks for the code or sets the app up, then
      // the page reloads its data.
      if (res.status === 403 && body.includes('"MFA_REQUIRED"') && typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('mushi:mfa-required'))
      }
      if (res.status === 402) {
        try {
          const parsed = JSON.parse(body) as {
            error?: {
              code?: string
              flag?: string
              current_plan?: string
              upgrade_to?: { id: string; display_name: string; monthly_price_usd: number; is_self_serve?: boolean } | null
            }
          }
          if (parsed?.error?.code === 'feature_not_in_plan' && typeof window !== 'undefined') {
            window.dispatchEvent(
              new CustomEvent('mushi:entitlement-blocked', {
                detail: {
                  flag: parsed.error.flag,
                  currentPlan: parsed.error.current_plan,
                  upgradeTo: parsed.error.upgrade_to,
                  method,
                  path,
                },
              }),
            )
          }
        } catch {
          /* malformed 402 body — fall through to generic handling */
        }
      }
      // Telemetry: every non-2xx becomes a Sentry breadcrumb so we get a
      // request log for free in any Sentry event captured later in the same
      // session. 5xx is escalated to a captureMessage because server errors
      // are bugs we want to know about even when the user never crashes the
      // UI. 4xx (auth, validation) is intentionally NOT escalated to keep
      // the issue list signal-rich; auth flows trip 401 by design, BUT
      // FE-API-5 samples 4xx at a low rate so we can spot contract drift
      // (400 validation errors that shouldn't happen) without drowning in
      // expected 401s during login.
      Sentry.addBreadcrumb({
        category: 'api',
        type: 'http',
        level: res.status >= 500 ? 'error' : 'warning',
        data: {
          method,
          url: seenPath,
          status_code: res.status,
          duration_ms: ms,
          request_id: responseRequestId,
        },
        message: `${method} ${seenPath} → ${res.status}`,
      })
      // An unreachable database answers every path the same way: one alarm, not one per path (19 on 2026-12-30).
      const fingerprint = body.includes('"MFA_CHECK_UNAVAILABLE"') ? ['apiFetch', 'database-unreachable'] : ['apiFetch', method, seenPath, String(res.status)]
      if (res.status >= 500 && firstTellingOf(fingerprint.join(' '))) {
        Sentry.captureMessage(`API ${res.status} ${method} ${seenPath}`, {
          level: 'error',
          // FE-API-4: fingerprint by path+status so "POST /reports 503"
          // events group as ONE issue, not one-per-user. Without this,
          // every reporter session that hit the same degraded endpoint
          // opened a fresh Sentry issue and the noise drowned the signal.
          fingerprint,
          tags: {
            source: 'apiFetch',
            http_status: String(res.status),
            api_path: seenPath,
            request_id: responseRequestId,
          },
          contexts: {
            http: {
              method,
              url: seenPath,
              status_code: res.status,
              duration_ms: ms,
              request_id: responseRequestId,
            },
          },
          extra: { response_snippet: body.slice(0, 500), request_id: responseRequestId },
        })
      } else if (res.status === 400 || res.status === 422) {
        // FE-API-5: sample 400/422 at 5% — these are contract-drift signals
        // (server changed a required field, frontend sent the old shape).
        // Normal auth 401/403 stays off the radar.
        if (Math.random() < 0.05) {
          Sentry.captureMessage(`API ${res.status} ${method} ${seenPath} (sampled)`, {
            level: 'warning',
            fingerprint: ['apiFetch', method, seenPath, String(res.status)],
            tags: {
              source: 'apiFetch',
              http_status: String(res.status),
              api_path: seenPath,
              sampled: 'true',
              request_id: responseRequestId,
            },
            contexts: {
              http: {
                method,
                url: seenPath,
                status_code: res.status,
                duration_ms: ms,
                request_id: responseRequestId,
              },
            },
            extra: { response_snippet: body.slice(0, 500), request_id: responseRequestId },
          })
        }
      }
      try {
        const parsedBody: unknown = JSON.parse(body)
        const coerced = coerceApiResult<T>(parsedBody)
        // A non-2xx body without an explicit error envelope (e.g. a proxy's
        // `{ "message": "..." }`) must never coerce into a success. When it
        // still carries an `error` object (a route returning zod's
        // `{ error: flatten() }`), keep its readable text instead of raw JSON.
        if (coerced.ok) {
          // 5xx keeps the `HTTP_ERROR "5xx:"` form that retry logic reads.
          const bodyError = res.status < 500 ? errorFromBody(parsedBody) : null
          return attachRequestId({
            ok: false,
            error: bodyError ?? { code: 'HTTP_ERROR', message: `${res.status}: ${body.slice(0, 200)}` },
          })
        }
        return attachRequestId(coerced)
      } catch {
        return attachRequestId({
          ok: false,
          error: { code: 'HTTP_ERROR', message: `${res.status}: ${body.slice(0, 200)}` },
        })
      }
    }

    const result = coerceApiResult<T>(await res.json())
    debugLog('api', `${method} ${path} → ${res.status} (${ms}ms)`)

    // FE-API-1: opt-in Zod validation. We only validate the `data` slice —
    // the ApiResult envelope itself (`ok`, `error`) is stable across routes.
    // Validation failure is reported via Sentry (fingerprinted) and degrades
    // to returning an error result so the UI can render a fallback rather
    // than exploding mid-render.
    if (options?.schema && result.ok && result.data != null) {
      const parsed = options.schema.safeParse(result.data)
      if (!parsed.success) {
        const firstIssue = parsed.error.issues[0]
        const issueSummary = firstIssue
          ? `${firstIssue.path.join('.')}: ${firstIssue.message}`
          : 'validation failed'
        Sentry.captureMessage(`API response failed Zod validation ${method} ${seenPath}`, {
          level: 'error',
          fingerprint: ['apiFetch-zod', method, seenPath, firstIssue?.code ?? 'unknown'],
          tags: {
            source: 'apiFetch',
            api_path: seenPath,
            validation: 'zod',
            request_id: responseRequestId,
          },
          contexts: {
            http: {
              method,
              url: seenPath,
              status_code: res.status,
              duration_ms: ms,
              request_id: responseRequestId,
            },
          },
          extra: { issues: parsed.error.issues.slice(0, 5), request_id: responseRequestId },
        })
        debugWarn('api', `Zod validation failed ${method} ${path}: ${issueSummary}`)
        return attachRequestId({
          ok: false,
          error: { code: 'VALIDATION_ERROR', message: issueSummary },
        })
      }
      return attachRequestId({ ok: true, data: parsed.data })
    }

    return attachRequestId(result)
  } catch (err) {
    const ms = Math.round(performance.now() - t0)
    debugError('api', `${method} ${path} → NETWORK_ERROR (${ms}ms)`, { error: String(err) })
    // Network-level errors (DNS, TLS, offline, CORS) are real reachability
    // bugs — capture them. We strip the URL to the path so we don't leak
    // the Supabase project ref into Sentry's free-text fields.
    Sentry.addBreadcrumb({
      category: 'api',
      type: 'http',
      level: 'error',
      data: {
        method,
        url: seenPath,
        duration_ms: ms,
        error: String(err).slice(0, 200),
        request_id: requestId,
      },
      message: `${method} ${seenPath} → NETWORK_ERROR`,
    })
    // A read past GET_TIMEOUT_MS is slowness, not a reachability bug: the
    // breadcrumb above records it, and the panel offers a retry.
    // AbortSignal.timeout() rejects with a DOMException, which is not an
    // Error instance in every runtime: match on the name.
    if ((err as { name?: unknown } | null)?.name === 'TimeoutError') {
      return {
        ok: false,
        requestId,
        error: {
          code: 'TIMEOUT',
          message: 'The server took too long to answer. Try again in a moment.',
          requestId,
        },
      }
    }
    // Without a network nothing is wrong with the server.
    if (err instanceof Error && err.name !== 'AbortError' && !noNetwork()) {
      Sentry.captureException(err, {
        tags: {
          source: 'apiFetch',
          http_status: 'network_error',
          api_path: seenPath,
          request_id: requestId,
        },
        contexts: { http: { method, url: seenPath, duration_ms: ms, request_id: requestId } },
      })
    }
    // Prefer a host-tagged message so UI can show "Failed to fetch (host)"
    // without leaking full URLs/query strings into Sentry free-text fields.
    let hostHint = ''
    try {
      if (url.startsWith('http')) hostHint = ` (${new URL(url).host})`
      else if (typeof window !== 'undefined') hostHint = ` (${window.location.host} → API proxy)`
    } catch { /* ignore */ }
    const baseMsg = err instanceof Error ? err.message : String(err)
    return {
      ok: false,
      requestId,
      error: {
        code: 'NETWORK_ERROR',
        message: `${baseMsg}${hostHint}`,
        requestId,
      },
    }
  }
}

/**
 * The active team and project as request headers, the same ones apiFetch
 * sends. For callers that must use `fetch` directly (SSE streams); without
 * them the server falls back to the caller's oldest project.
 */
export function activeTenantHeaders(): Record<string, string> {
  const projectId = getActiveProjectIdForApi()
  const orgId = getActiveOrgIdSnapshot()
  return {
    ...(projectId && isValidProjectId(projectId) ? { 'X-Mushi-Project-Id': projectId } : {}),
    ...(orgId && isValidOrgId(orgId) ? { 'X-Mushi-Org-Id': orgId, 'x-org-id': orgId } : {}),
  }
}

// Same auth + base URL handling as apiFetch but returns the raw Response so
// callers can stream non-JSON payloads (HTML, CSV, blobs) without parsing.
// Unlike apiFetch, network failures reject/throw rather than returning
// `{ ok: false, error }` — callers must catch.
//
// FE-API-2 (audit 2026-04-21): emits the same breadcrumb + 5xx capture pattern
// as apiFetch, but leaves body-parsing to the caller.
export async function apiFetchRaw(path: string, options?: RequestInit): Promise<Response> {
  const method = (options?.method ?? 'GET').toUpperCase()
  const seenPath = safePath(path)
  const t0 = performance.now()
  try {
    const token = await getAccessToken()
    const res = await fetch(`${API_BASE}${path}`, {
      ...options,
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...activeTenantHeaders(),
        ...options?.headers,
      },
    })
    const ms = Math.round(performance.now() - t0)
    Sentry.addBreadcrumb({
      category: 'api',
      type: 'http',
      level: res.ok ? 'info' : res.status >= 500 ? 'error' : 'warning',
      data: { method, url: seenPath, status_code: res.status, duration_ms: ms, raw: true },
      message: `raw ${method} ${seenPath} → ${res.status}`,
    })
    if (!res.ok && res.status >= 500) {
      Sentry.captureMessage(`API ${res.status} ${method} ${seenPath} (raw)`, {
        level: 'error',
        fingerprint: ['apiFetchRaw', method, seenPath, String(res.status)],
        tags: { source: 'apiFetchRaw', http_status: String(res.status), api_path: seenPath },
        contexts: { http: { method, url: seenPath, status_code: res.status, duration_ms: ms } },
      })
    }
    return res
  } catch (err) {
    const ms = Math.round(performance.now() - t0)
    Sentry.addBreadcrumb({
      category: 'api',
      type: 'http',
      level: 'error',
      data: { method, url: seenPath, duration_ms: ms, raw: true, error: String(err).slice(0, 200) },
      message: `raw ${method} ${seenPath} → NETWORK_ERROR`,
    })
    if (err instanceof Error && err.name !== 'AbortError' && !noNetwork()) {
      Sentry.captureException(err, {
        tags: { source: 'apiFetchRaw', http_status: 'network_error', api_path: seenPath },
        contexts: { http: { method, url: seenPath, duration_ms: ms } },
      })
    }
    if (noNetwork() && (err as Error)?.name !== 'AbortError') throw new Error(withoutNetwork(method), { cause: err })
    throw err
  }
}
