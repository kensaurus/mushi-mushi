/**
 * Shared reads for in-process fan-out routes.
 *
 * `GET /v1/admin/workspace/nav-meta` answers ~45 stats routes in one trip by
 * dispatching each one in-process. Every one of those routes used to verify
 * the JWT with GoTrue (`auth.getUser`) and re-read the caller's memberships,
 * so one sidebar load cost ~45 GoTrue calls and ~150 identical membership
 * reads. Two narrow tools remove that duplication without changing any
 * route's own logic:
 *
 *   - `trustSubRequest` / `trustedSubRequestUser`: the fan-out marks the
 *     `Request` objects IT created with the user it already verified, and
 *     `jwtAuth` accepts that instead of calling GoTrue again. The map is keyed
 *     by object identity, so a request arriving from the network can never be
 *     in it — there is no header or flag a caller could forge.
 *   - `withFanoutMemo` / `fanoutMemo`: inside one fan-out, identical
 *     membership reads for its user share one promise. The window is the
 *     fan-out's async context (AsyncLocalStorage), so it closes when the
 *     fan-out settles and no other request ever reads from it.
 */

import { AsyncLocalStorage } from 'node:async_hooks'

export interface TrustedUser {
  id: string
  email?: string | null
}

const trustedSubRequests = new WeakMap<Request, TrustedUser>()

/** Mark an in-process sub-request as already authenticated as `user`. */
export function trustSubRequest(req: Request, user: TrustedUser): Request {
  trustedSubRequests.set(req, user)
  return req
}

/** The user an in-process fan-out already verified for `req`, if any. */
export function trustedSubRequestUser(req: Request | undefined): TrustedUser | null {
  if (!req) return null
  return trustedSubRequests.get(req) ?? null
}

interface FanoutScope {
  userId: string
  reads: Map<string, Promise<unknown>>
}

// The window is bound to the fan-out's own async chain, not to the user: a
// request by the same user that arrives over the network while a fan-out is
// in flight runs outside this context and reads fresh. A user-keyed window
// let overlapping nav-meta calls keep a removed or demoted member's old
// access set alive for every request on the isolate.
const fanoutStore = new AsyncLocalStorage<FanoutScope>()

/** Run `fn` with a shared-read window open for `userId`. Re-entrant. */
export function withFanoutMemo<T>(userId: string, fn: () => Promise<T>): Promise<T> {
  const current = fanoutStore.getStore()
  if (current && current.userId === userId) return fn()
  return fanoutStore.run({ userId, reads: new Map() }, fn)
}

/**
 * Share one in-flight read per `(userId, key)` inside a fan-out window for
 * `userId`. Outside one it is a plain call. A rejected read is evicted so a
 * retry runs again.
 */
export function fanoutMemo<T>(userId: string, key: string, fn: () => Promise<T>): Promise<T> {
  const scope = fanoutStore.getStore()
  if (!scope || scope.userId !== userId) return fn()
  const hit = scope.reads.get(key)
  if (hit) return hit as Promise<T>
  const pending = fn()
  scope.reads.set(key, pending)
  pending.catch(() => scope.reads.delete(key))
  return pending
}

/** Request headers that change what a PostgREST read answers. */
const READ_KEY_HEADERS = ['authorization', 'apikey', 'accept', 'accept-profile', 'prefer', 'range'] as const

/**
 * A `fetch` for the service client that shares identical GET/HEAD requests
 * inside one fan-out window (see {@link withFanoutMemo}).
 *
 * The ~45 stats routes one nav-meta call runs each read the same rows on
 * their own: the BYOK readiness triplet 4×, the active-project lookup 7×,
 * the org owners 6× (2026-11-29: ~95 PostgREST calls per sidebar load, about
 * a third of mushi's edge_logs). Sharing at the HTTP layer covers every
 * helper at once, with the freshness the membership memo already has: the
 * window is the fan-out's own async context and closes when it settles.
 *
 * Only reads are shared (GET/HEAD without an AbortSignal); writes and RPC
 * POSTs always go out. A failed or non-2xx answer is evicted so a later read
 * retries. Outside a fan-out this is plain `fetch`.
 */
export function fanoutCoalescingFetch(base: typeof fetch = (...args) => fetch(...args)): typeof fetch {
  return (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const scope = fanoutStore.getStore()
    if (!scope) return base(input, init)
    const req = input instanceof Request ? input : null
    const method = (init?.method ?? req?.method ?? 'GET').toUpperCase()
    if ((method !== 'GET' && method !== 'HEAD') || init?.signal || req?.signal?.aborted) return base(input, init)
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    const headers = new Headers(init?.headers ?? req?.headers)
    const key = `fetch:${method} ${url} ${READ_KEY_HEADERS.map((h) => headers.get(h) ?? '').join('\u0000')}`
    const hit = scope.reads.get(key) as Promise<Response> | undefined
    if (hit) return hit.then((r) => r.clone())
    const pending = base(input, init)
    scope.reads.set(key, pending)
    pending.then(
      (r) => {
        if (!r.ok) scope.reads.delete(key)
      },
      () => scope.reads.delete(key),
    )
    return pending.then((r) => r.clone())
  }
}
