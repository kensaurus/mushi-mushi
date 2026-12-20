/**
 * FILE: packages/server/supabase/functions/api/routes/redemption-switch.ts
 * PURPOSE: Whether testers may spend their points (mushi_runtime_config.bounty_redemptions), read and
 *          switched by an operator in the console (ADR 0146, Proposed). Opening it pays real money, so it
 *          needs a fresh authenticator check bound to exactly that change, never an AI agent's account,
 *          and no "saved, not verified" fallback. Closing it is free: the brake is one click away.
 *
 *          The database holds the same line: migration 20261218290000 refuses `bounty_redemptions = 'on'`
 *          unless a verified mark for it was written in the last five minutes, which only this route
 *          writes. A gift card also needs its app's monthly budget at the moment of paying
 *          (tester-marketplace-helpers.ts giftCardBudget), whatever this switch says.
 *
 *   GET /v1/admin/rewards/redemptions   { open, mark }   (operators)
 *   PUT /v1/admin/rewards/redemptions   { open: boolean } (operators; opening needs the check)
 *
 * Runs in api-repo, beside the setting guard it calls directly.
 */

import type { Context, Hono } from 'npm:hono@4'
import type { Variables } from '../types.ts'
import { getServiceClient } from '../../_shared/db.ts'
import { jwtAuth } from '../../_shared/auth.ts'
import { isOperatorUser } from '../../_shared/operator-gate.ts'
import { isAgentAccount } from '../../_shared/fix-decisions.ts'
import { proofRefusalBody } from '../../_shared/person-proof-db.ts'
import { guardSettings, markSettings } from '../../_shared/setting-marks-db.ts'
import type { SettingChange } from '../../_shared/setting-guard.ts'

type Ctx = Context<{ Variables: Variables }>

const KEY = 'bounty_redemptions'
const OPEN_WORDS = 'to let testers spend their points'

const notOperator = (c: Ctx) => c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'Only an operator of this Mushi Mushi switches redemption.' } }, 403)

async function readOpen(db: ReturnType<typeof getServiceClient>): Promise<boolean | null> {
  const { data, error } = await db.from('mushi_runtime_config').select('value').eq('key', KEY).maybeSingle()
  return error ? null : (data as { value?: string } | null)?.value === 'on'
}

export function registerRedemptionSwitchRoutes(app: Hono<{ Variables: Variables }>): void {
  app.get('/v1/admin/rewards/redemptions', jwtAuth, async (c: Ctx) => {
    const userId = c.get('userId') as string
    if (!isOperatorUser(userId)) return notOperator(c)
    const db = getServiceClient()
    const open = await readOpen(db)
    if (open === null) return c.json({ ok: false, error: { code: 'READ_FAILED', message: 'Mushi Mushi could not read the switch. Try again.' } }, 503)
    const { data: mark } = await db.from('setting_marks').select('set_by, by_agent, set_at, proof_id').eq('key', KEY).order('set_at', { ascending: false }).limit(1).maybeSingle()
    const m = mark as { set_by: string | null; by_agent: boolean; set_at: string; proof_id: string | null } | null
    return c.json({ ok: true, data: { open, mark: m ? { setAt: m.set_at, byAgent: m.by_agent, verified: m.proof_id !== null } : null } })
  })

  app.put('/v1/admin/rewards/redemptions', jwtAuth, async (c: Ctx) => {
    const userId = c.get('userId') as string
    if (isAgentAccount(userId)) return c.json({ ok: false, error: proofRefusalBody('agent_account', OPEN_WORDS) }, 403)
    if (!isOperatorUser(userId)) return notOperator(c)
    const body = (await c.req.json().catch(() => null)) as { open?: unknown } | null
    if (typeof body?.open !== 'boolean') return c.json({ ok: false, error: { code: 'VALIDATION_ERROR', message: 'Send open: true or false.' } }, 400)
    const db = getServiceClient()
    const was = await readOpen(db)
    if (was === null) return c.json({ ok: false, error: { code: 'READ_FAILED', message: 'Mushi Mushi could not read the switch. Try again.' } }, 503)
    if (was === body.open) return c.json({ ok: true, data: { open: was } })

    const changes: SettingChange[] = [{ key: KEY, from: was, to: body.open }]
    const guard = await guardSettings(c, db, { projectId: null, userId }, changes)
    if (guard instanceof Response) return guard
    // Money: no "saved, not verified" when the person has no authenticator yet.
    if (body.open && !guard.proofId) return c.json({ ok: false, error: proofRefusalBody('no_factor', OPEN_WORDS) }, 403)

    // The mark first: the database refuses to open without it (migration 20261218290000).
    await markSettings(db, { projectId: null, userId }, changes, guard.proofId)
    const { error } = await db.from('mushi_runtime_config').upsert({ key: KEY, value: body.open ? 'on' : 'off', updated_at: new Date().toISOString() }, { onConflict: 'key' })
    // A mark whose switch did not save is spent anyway, so no hand-written UPDATE can ride on it.
    if (error) await db.from('setting_marks').delete().eq('key', KEY).eq('set_by', userId).then(() => undefined, () => undefined)
    if (error) return c.json({ ok: false, error: { code: 'NOT_SAVED', message: 'Redemption was not switched. Try again with a fresh check.' } }, 409)
    return c.json({ ok: true, data: { open: body.open } })
  })
}
