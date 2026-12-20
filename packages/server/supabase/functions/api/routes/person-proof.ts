/**
 * FILE: packages/server/supabase/functions/api/routes/person-proof.ts
 * PURPOSE: A person's passkeys and authenticator apps as proof of their console decisions (R4-2,
 *          lead, on the owner's delegation, 2026-12-10; _shared/person-proof.ts).
 *
 *   GET  /v1/admin/me/person-proof
 *        The caller's verified passkeys and authenticator apps, whether each counts as proof yet,
 *        and the console notice for a new one. Alerts (one email per new factor, with a link that
 *        confirms it) go out here: Settings › Security and the "Verify it's you" dialog ask first,
 *        so the person sees a new factor before it can count. A factor nobody was alerted about
 *        never counts (claim_person_proof).
 *   POST /v1/admin/me/person-proof/confirm  { token }
 *        The emailed link: the signed-in person confirms their new factor so it counts now.
 *   POST /v1/admin/me/person-proof/batch  { purpose: 'merge_batch', items: [id, …] }
 *        One fresh check for a batch the person saw listed, spent one item per request (the Fixes
 *        page's "Merge now" sends `personProofId` with each merge). Answers { proofId }, or 403
 *        PERSON_PROOF_REQUIRED with the reason.
 *   GET  /v1/admin/me/decisions
 *   POST /v1/admin/me/decisions/:id/confirm  { personProof: true }
 *        The delegated decisions (docs/experience/delegated-decisions.md) the caller confirmed, each with
 *        one fresh check. The console lists the decisions from its own copy of the file; one with no row
 *        here is "recorded by the lead, not verified" (ADR 0144). Operators only: these are Mushi
 *        Mushi's own decisions.
 *
 *   Console sessions only (jwtAuth). Served by api-more (api's upload budget); `api` forwards.
 */

import type { Context, Hono } from 'npm:hono@4'
import type { Variables } from '../types.ts'
import { getServiceClient } from '../../_shared/db.ts'
import { jwtAuth } from '../../_shared/auth.ts'
import { log } from '../../_shared/logger.ts'
import { consolePageUrl } from '../../_shared/console-page-url.ts'
import { sendTransactionalEmail } from '../../_shared/email.ts'
import { buildBudgetAlertEmail } from '../../_shared/usage-alert-email.ts'
import { alertNewFactors, BATCH_PROOF_PURPOSES, claimPersonProof, confirmFactor, passkeysOffered, personFactors, proofRefusalBody, type FactorAlertDeps } from '../../_shared/person-proof-db.ts'
import { PROOF_ITEMS_MAX, PROOF_WINDOW_S } from '../../_shared/person-proof.ts'
import { isAgentAccount } from '../../_shared/fix-decisions.ts'
import { isOperatorUser } from '../../_shared/operator-gate.ts'

type Ctx = Context<{ Variables: Variables }>

function alertDeps(): FactorAlertDeps {
  return {
    confirmUrl: (token) => consolePageUrl(`settings?tab=security&confirm-factor=${token}`),
    email: async (to, subject, text) => {
      const mail = buildBudgetAlertEmail(subject, text)
      const r = await sendTransactionalEmail({ to, subject: mail.subject, html: mail.html, text: mail.text })
      if (!r.ok) throw new Error(`email: ${r.reason ?? r.error ?? 'failed'}`)
    },
  }
}

export function registerPersonProofRoutes(app: Hono<{ Variables: Variables }>): void {
  app.get('/v1/admin/me/person-proof', jwtAuth, async (c: Ctx) => {
    const db = getServiceClient()
    const userId = c.get('userId') as string
    const factors = await personFactors(db, userId)
    if (!factors) return c.json({ ok: false, error: { code: 'READ_FAILED', message: 'Mushi Mushi could not read your passkeys. Try again.' } }, 503)

    const alerted = await alertNewFactors(db, userId, c.get('userEmail') as string | undefined, alertDeps(), factors)
    // Re-read after alerting, so alertedAt is current for the notice.
    const now = alerted > 0 ? (await personFactors(db, userId)) ?? factors : factors
    return c.json({
      ok: true,
      data: {
        factors: now,
        /** A passkey or authenticator app exists. */
        hasFactor: now.length > 0,
        /** One of them counts as proof now. */
        canProve: now.some((f) => f.counts),
        /** New factors that do not count yet: the console notice. */
        pending: now.filter((f) => !f.counts),
        windowSeconds: PROOF_WINDOW_S,
        alertsSent: alerted,
        /** This server's Supabase Auth offers passkeys as a second step; otherwise authenticator apps only. */
        passkeys: passkeysOffered(),
        /** An AI agent's own account (MUSHI_AGENT_USER_IDS): its decisions are an agent's, never a person's. */
        agent: isAgentAccount(userId),
      },
    })
  })

  app.post('/v1/admin/me/person-proof/batch', jwtAuth, async (c: Ctx) => {
    const db = getServiceClient()
    const body = (await c.req.json().catch(() => null)) as { purpose?: unknown; items?: unknown } | null
    const purpose = (BATCH_PROOF_PURPOSES as readonly unknown[]).includes(body?.purpose) ? (body!.purpose as (typeof BATCH_PROOF_PURPOSES)[number]) : null
    const items = Array.isArray(body?.items) ? [...new Set(body!.items.filter((x): x is string => typeof x === 'string' && x.length > 0 && x.length <= 200))] : []
    if (!purpose || items.length === 0 || items.length > PROOF_ITEMS_MAX) {
      return c.json({ ok: false, error: { code: 'VALIDATION_ERROR', message: `Send a purpose and 1 to ${PROOF_ITEMS_MAX} items.` } }, 400)
    }
    const proof = await claimPersonProof(c, db, { purpose, items })
    if (!proof.ok) {
      return c.json({ ok: false, error: proofRefusalBody(proof.code, 'to do this') }, 403)
    }
    return c.json({ ok: true, data: { proofId: proof.proofId, items } })
  })

  const decisionsDenied = (c: Ctx) => (isOperatorUser(c.get('userId') as string) ? null : c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'Only the Mushi Mushi operator confirms these decisions.' } }, 403))

  app.get('/v1/admin/me/decisions', jwtAuth, async (c: Ctx) => {
    const denied = decisionsDenied(c)
    if (denied) return denied
    const { data, error } = await getServiceClient().from('decision_confirmations').select('decision_id, confirmed_at').eq('user_id', c.get('userId') as string)
    if (error) return c.json({ ok: false, error: { code: 'READ_FAILED', message: 'Mushi Mushi could not read the decisions you confirmed. Try again.' } }, 503)
    return c.json({ ok: true, data: { confirmed: ((data ?? []) as Array<{ decision_id: string; confirmed_at: string }>).map((d) => ({ id: d.decision_id, confirmedAt: d.confirmed_at })) } })
  })

  app.post('/v1/admin/me/decisions/:id/confirm', jwtAuth, async (c: Ctx) => {
    const denied = decisionsDenied(c)
    if (denied) return denied
    const id = c.req.param('id') ?? ''
    if (!/^D[0-9]{1,3}$/.test(id)) return c.json({ ok: false, error: { code: 'VALIDATION_ERROR', message: 'Not a decision id.' } }, 400)
    const db = getServiceClient()
    const userId = c.get('userId') as string
    const proof = await claimPersonProof(c, db, { purpose: 'decision_confirm', items: [id] })
    if (!proof.ok) return c.json({ ok: false, error: proofRefusalBody(proof.code, 'to confirm a decision') }, 403)
    const confirmedAt = new Date().toISOString()
    const { error } = await db.from('decision_confirmations').upsert({ decision_id: id, user_id: userId, proof_id: proof.proofId, confirmed_at: confirmedAt }, { onConflict: 'decision_id,user_id' })
    if (error) return c.json({ ok: false, error: { code: 'NOT_RECORDED', message: 'Mushi Mushi could not record it. Verify again.' } }, 503)
    return c.json({ ok: true, data: { id, confirmedAt } })
  })

  app.post('/v1/admin/me/person-proof/confirm', jwtAuth, async (c: Ctx) => {
    const db = getServiceClient()
    const userId = c.get('userId') as string
    const body = (await c.req.json().catch(() => null)) as { token?: unknown } | null
    const token = typeof body?.token === 'string' ? body.token.trim().toLowerCase() : ''
    const factorId = await confirmFactor(db, userId, token)
    if (!factorId) {
      return c.json({ ok: false, error: { code: 'NOT_CONFIRMED', message: 'That link did not confirm a passkey. It may be used already, or belong to another account.' } }, 400)
    }
    // Account-level (no app): the audit log is per app, so the structured log keeps it.
    log.child('person-proof').info('person factor confirmed', { userId, factorId })
    return c.json({ ok: true, data: { factorId } })
  })
}

