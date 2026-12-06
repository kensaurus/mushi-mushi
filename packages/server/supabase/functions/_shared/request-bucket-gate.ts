/**
 * FILE: packages/server/supabase/functions/_shared/request-bucket-gate.ts
 * PURPOSE: Apply the per-caller request bucket (request-bucket.ts, determinism T2) in auth.
 *
 *   jwtAuth calls it with the verified user id; the API-key path of adminOrApiKey with the
 *   key id. An in-process fan-out sub-request (nav-meta) never reaches it: it is one person's
 *   one action, already counted on the outer request.
 *
 *   Operator switch PER_USER_REQUEST_BUCKET (edge secret), read on every call:
 *     unset / off  nothing happens (today's behaviour);
 *     log_only     a call that would be refused is logged (at most once a minute per caller),
 *                  never refused: the first 24 h measure who would be slowed;
 *     enforce      it answers 429 RATE_LIMITED with Retry-After.
 *   REQUEST_BUCKET_TEST_USER_IDS (edge secret, comma separated, never in the repo) names the
 *   test and QA accounts, which get the stricter bucket.
 *
 *   The memory level comes from cachedDbMemoryLevel without waiting: an unknown or failed
 *   reading counts as ok (fail open). This is a brake, not a safety stop.
 */

import type { Context } from 'npm:hono@4'
import { cachedDbMemoryLevel, type DbMemoryLevel } from './db-memory-alert.ts'
import { BASE_LIMITS, takeToken, type BucketKind, type BucketLevel, type BucketState } from './request-bucket.ts'
import { log } from './logger.ts'

export type BucketMode = 'off' | 'log_only' | 'enforce'

export interface BucketGateDeps {
  mode: () => BucketMode
  testUserIds: () => ReadonlySet<string>
  level: () => Promise<DbMemoryLevel | null>
  now: () => number
  logWouldThrottle: (fields: { kind: BucketKind; level: BucketLevel; subject: string }) => void
}

function env(name: string): string | undefined {
  try {
    return (globalThis as { Deno?: { env: { get(n: string): string | undefined } } }).Deno?.env.get(name)
  } catch {
    return undefined
  }
}

let testIdsCache: { raw: string | undefined; ids: ReadonlySet<string> } | null = null

const defaultDeps: BucketGateDeps = {
  mode: () => {
    const v = env('PER_USER_REQUEST_BUCKET')?.trim()
    return v === 'log_only' || v === 'enforce' ? v : 'off'
  },
  testUserIds: () => {
    const raw = env('REQUEST_BUCKET_TEST_USER_IDS')
    if (!testIdsCache || testIdsCache.raw !== raw) {
      testIdsCache = { raw, ids: new Set((raw ?? '').split(',').map((s) => s.trim()).filter(Boolean)) }
    }
    return testIdsCache.ids
  },
  level: () => cachedDbMemoryLevel({ wait: false }),
  now: () => Date.now(),
  logWouldThrottle: (fields) => log.info('request bucket would throttle', fields),
}

const state: BucketState = new Map()
const lastLogged = new Map<string, number>()

/** Tests: start from empty buckets. */
export function resetRequestBuckets(): void {
  state.clear()
  lastLogged.clear()
}

/**
 * Take one token for this caller. Returns a 429 Response to send (enforce only), or null to go on.
 * `subject` is `user:<id>` or `key:<id>`.
 */
export async function requestBucketDenial(
  c: Context,
  subject: { type: 'user' | 'key'; id: string },
  deps: BucketGateDeps = defaultDeps,
): Promise<Response | null> {
  const mode = deps.mode()
  if (mode === 'off') return null
  let level: BucketLevel = 'ok'
  try {
    level = (await deps.level()) ?? 'ok'
  } catch {
    level = 'ok'
  }
  const kind: BucketKind = subject.type === 'key' ? 'key' : deps.testUserIds().has(subject.id) ? 'test' : 'person'
  const key = `${subject.type}:${subject.id}`
  const now = deps.now()
  const taken = takeToken(state, key, now, level, BASE_LIMITS[kind])
  if (taken.ok) return null
  if (mode === 'log_only') {
    const last = lastLogged.get(key) ?? 0
    if (now - last >= 60_000) {
      lastLogged.set(key, now)
      deps.logWouldThrottle({ kind, level, subject: key })
    }
    return null
  }
  const requestId = c.get('requestId') as string | undefined
  c.header('Retry-After', String(taken.retryAfterS))
  return c.json(
    {
      ok: false,
      error: {
        code: 'RATE_LIMITED',
        message: `Slowing down: too many requests. Try again in ${taken.retryAfterS} s.`,
        retryAfterS: taken.retryAfterS,
        ...(requestId ? { requestId } : {}),
      },
    },
    429,
  )
}
