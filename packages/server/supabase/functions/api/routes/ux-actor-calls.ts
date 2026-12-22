/**
 * FILE: packages/server/supabase/functions/api/routes/ux-actor-calls.ts
 * PURPOSE: The scorecard's own routes (score, group, close), called by the
 *          server's loops: "Check my site" (ux-site-check.ts) and a dropped
 *          folder's review (ux-upload-review.ts). One path for every score:
 *          the same access check, rubric, cache and budget as an upload.
 */

import type { Hono, MiddlewareHandler } from 'npm:hono@4'
import type { Variables } from '../types.ts'
import { runForRequestMethod } from '../../_shared/request-write-scope.ts'

export interface OwnResult {
  ok: boolean
  data?: unknown
  message?: string
  /** The route's error code (RUN_BUDGET_SPENT, FORBIDDEN, …). */
  code?: string
}

/** One call to a scorecard route, from the console or the server's loop. */
export type OwnCall = (path: string, body: unknown, method?: 'POST' | 'PUT') => Promise<OwnResult>

/** A route's answer, read. */
export function own(res: Response): Promise<OwnResult> {
  return res
    .json()
    .catch(() => null)
    .then((json: { ok?: boolean; data?: unknown; error?: { message?: string; code?: string } } | null) => ({ ok: res.ok && json?.ok !== false, data: json?.data, message: json?.error?.message, code: json?.error?.code }))
}

/** EdgeRuntime.waitUntil when the function runs on Supabase's edge runtime, else null. */
export function edgeWaitUntil(): ((p: Promise<unknown>) => void) | null {
  const rt = (globalThis as { EdgeRuntime?: { waitUntil(p: Promise<unknown>): void } }).EdgeRuntime
  return rt ? (p) => rt.waitUntil(p) : null
}

const ACTOR_HEADER = 'x-mushi-site-check-actor'
let actorApp: Promise<Hono<{ Variables: Variables }>> | null = null

/**
 * The scorecard routes on a private app that is never served (no Deno.serve,
 * no basePath): its only way in is this function. The server's loop has no
 * browser session, so it scores as the member who started the check: the
 * routes' own access check still runs for that member (a member who left, or
 * became a viewer, stops the check), and every budget and cache rule is the
 * same as an upload's.
 */
export function ownAsActor(actorUserId: string): OwnCall {
  actorApp ??= (async () => {
    const [{ Hono }, { registerUxScorecardRoutes }] = await Promise.all([import('npm:hono@4'), import('./ux-scorecard.ts')])
    const a = new Hono<{ Variables: Variables }>()
    const asActor: MiddlewareHandler = async (c, next) => {
      const actor = c.req.header(ACTOR_HEADER)
      if (!actor) return c.json({ ok: false, error: { code: 'UNAUTHORIZED', message: 'No member to act as.' } }, 401)
      c.set('userId', actor)
      c.set('authMethod', 'jwt')
      await runForRequestMethod(c.req.method, () => next())
    }
    registerUxScorecardRoutes(a, { auth: asActor })
    return a
  })()
  return async (path, body, method = 'POST') => {
    const a = await actorApp!
    return own(await a.request(path, { method, headers: { 'Content-Type': 'application/json', [ACTOR_HEADER]: actorUserId }, body: JSON.stringify(body) }))
  }
}
