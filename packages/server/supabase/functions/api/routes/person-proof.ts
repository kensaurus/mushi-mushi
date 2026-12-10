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
 *
 *   PUT  /v1/admin/me/person-proof/settings  { requireMfaAtSignIn: boolean, personProof? }
 *        The person's own "ask for my passkey right after sign-in" (default off). Turning it on needs
 *        a verified factor; turning it off needs a fresh check (an agent must not switch it off).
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
import { alertNewFactors, BATCH_PROOF_PURPOSES, claimPersonProof, confirmFactor, personFactors, type FactorAlertDeps } from '../../_shared/person-proof-db.ts'
import { PERSON_PROOF_REQUIRED, PROOF_ITEMS_MAX, PROOF_WINDOW_S, proofRefusalMessage } from '../../_shared/person-proof.ts'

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
    const requireMfaAtSignIn = await readRequireMfaAtSignIn(db, userId)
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
        /** Ask for the second step right after sign-in (the person's own setting, default off). */
        requireMfaAtSignIn,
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
      return c.json({ ok: false, error: { code: PERSON_PROOF_REQUIRED, reason: proof.code, message: proofRefusalMessage(proof.code, 'to do this') } }, 403)
    }
    return c.json({ ok: true, data: { proofId: proof.proofId, items } })
  })

  app.put('/v1/admin/me/person-proof/settings', jwtAuth, async (c: Ctx) => {
    const db = getServiceClient()
    const userId = c.get('userId') as string
    const body = (await c.req.json().catch(() => null)) as { requireMfaAtSignIn?: unknown } | null
    if (typeof body?.requireMfaAtSignIn !== 'boolean') {
      return c.json({ ok: false, error: { code: 'VALIDATION_ERROR', message: 'Send requireMfaAtSignIn: true or false.' } }, 400)
    }
    const on = body.requireMfaAtSignIn
    if (on) {
      const factors = await personFactors(db, userId)
      if (!factors) return c.json({ ok: false, error: { code: 'READ_FAILED', message: 'Mushi Mushi could not read your passkeys. Try again.' } }, 503)
      if (factors.length === 0) {
        return c.json({ ok: false, error: { code: 'NO_FACTOR', message: 'Add a passkey or an authenticator app first, so there is something to ask for.' } }, 409)
      }
    } else if ((await readRequireMfaAtSignIn(db, userId)) === true) {
      // Switching the protection off is a person's decision: a fresh check, like any other.
      const proof = await claimPersonProof(c, db, { purpose: 'mfa_at_sign_in_off', items: [userId] })
      if (!proof.ok) {
        return c.json({ ok: false, error: { code: PERSON_PROOF_REQUIRED, reason: proof.code, message: proofRefusalMessage(proof.code, 'to turn this off') } }, 403)
      }
    }
    const { error } = await db.from('person_security_settings').upsert({ user_id: userId, require_mfa_at_sign_in: on, updated_at: new Date().toISOString() }, { onConflict: 'user_id' })
    if (error) return c.json({ ok: false, error: { code: 'NOT_SAVED', message: 'Mushi Mushi could not save it. Try again.' } }, 503)
    log.child('person-proof').info('mfa at sign-in changed', { userId, on })
    return c.json({ ok: true, data: { requireMfaAtSignIn: on } })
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

/** The person's "ask right after sign-in"; false when unset or unreadable (the table may not be applied yet). */
async function readRequireMfaAtSignIn(db: ReturnType<typeof getServiceClient>, userId: string): Promise<boolean> {
  const { data, error } = await db.from('person_security_settings').select('require_mfa_at_sign_in').eq('user_id', userId).maybeSingle()
  return !error && (data as { require_mfa_at_sign_in?: boolean } | null)?.require_mfa_at_sign_in === true
}
