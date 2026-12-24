/**
 * FILE: packages/server/supabase/functions/ci-step/index.ts
 * PURPOSE: One step of the ci-sync pass in a worker of its own (ADR 0157), so its computing time is its
 *          own too. Body: `{ step, run }`: the step's name (CI_STEPS) and the id of this call. No
 *          address, repo or code is taken from it: the step finds its work in the database.
 *
 * SEC-1: Internal-only: `requireServiceRoleAuth`. Only `ci-sync` calls it.
 */

import { Hono } from 'npm:hono@4'
import { getServiceClient } from '../_shared/db.ts'
import { requireServiceRoleAuth } from '../_shared/auth.ts'
import { withSentry } from '../_shared/sentry.ts'
import { log as rootLog } from '../_shared/logger.ts'
import { CI_STEPS, type CiStep } from '../_shared/ci-pass.ts'
import { runCiStep } from '../_shared/ci-steps.ts'

const log = rootLog.child('ci-step')
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
const app = new Hono()

app.post('/ci-step', async (c) => {
  const unauthorized = requireServiceRoleAuth(c.req.raw)
  if (unauthorized) return unauthorized

  const body = (await c.req.json().catch(() => null)) as { step?: unknown; run?: unknown } | null
  const step = body?.step as CiStep
  const run = body?.run
  if (!CI_STEPS.includes(step) || typeof run !== 'string' || !UUID.test(run)) {
    return c.json({ ok: false, error: { code: 'BAD_STEP', message: `step must be one of ${CI_STEPS.join(', ')}, run a UUID` } }, 400)
  }
  const began = Date.now()
  try {
    return c.json({ ok: true, data: await runCiStep(getServiceClient(), step, run) })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    log.error('ci step failed', { step, ms: Date.now() - began, error: message })
    return c.json({ ok: false, error: { code: 'STEP_FAILED', message } }, 500)
  }
})

Deno.serve(withSentry('ci-step', app.fetch))
