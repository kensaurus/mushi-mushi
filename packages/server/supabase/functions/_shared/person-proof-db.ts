/**
 * FILE: packages/server/supabase/functions/_shared/person-proof-db.ts
 * PURPOSE: Claim a fresh passkey or authenticator verification as proof that a person made a
 *          console decision (R4-2, person-proof.ts), and alert a person about a new factor.
 *
 *   claimPersonProof   the request's own verified token (jwtAuth: authAmr, authSessionId) →
 *                      claim_person_proof (migration 20261216180000): one verification, one
 *                      decision or one listed batch. Never throws; anything unreadable is a refusal.
 *   personFactors      the caller's passkeys and authenticator apps, and whether each counts yet.
 *   alertNewFactors    one email per new factor, with a link that confirms it at once. Until then a
 *                      factor counts only 24 h after its alert, and a factor nobody was alerted
 *                      about never counts (an agent could enrol one and wait). Alerts go out when
 *                      the console asks for the factors (Settings › Security, the "Verify it's
 *                      you" dialog), so the person sees the notice before the factor can count.
 */

import type { Context } from 'npm:hono@4'
import { AGENT_ACCOUNT, amrOf, freshProofOf, PERSON_PROOF_REQUIRED, proofItems, proofOutcomeOf, proofRefusalMessage, type ProofOutcome, type ProofRefusal } from './person-proof.ts'
import { isAgentAccount } from './fix-decisions.ts'
import { log as rootLog } from './logger.ts'
import { errorForLog } from './log-error.ts'

const log = rootLog.child('person-proof')

// Anything with `rpc` (the service client, or a test fake).
type RpcDb = { rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: { message?: string } | null }> }

/**
 * Whether this server's Supabase Auth offers passkeys as a second step (secret MUSHI_PASSKEY_MFA=1,
 * set by a self-hoster who enabled GOTRUE_MFA_WEB_AUTHN_*). Hosted Supabase refused it on
 * 2026-12-10 (422 "Enabling of MFA with WebAuthn not currently supported"), so unset means
 * authenticator apps only. Never read from the host name.
 */
export function passkeysOffered(): boolean {
  try {
    const g = globalThis as { Deno?: { env?: { get(k: string): string | undefined } }; process?: { env?: Record<string, string | undefined> } }
    const v = g.Deno?.env?.get('MUSHI_PASSKEY_MFA') ?? g.process?.env?.MUSHI_PASSKEY_MFA ?? ''
    return v === '1' || v.toLowerCase() === 'true'
  } catch {
    return false
  }
}

/**
 * The answer a person gate gives when the proof was refused: an AI agent's own account gets
 * 403 AGENT_ACCOUNT with its plain message (no check can change it); anyone else 403
 * PERSON_PROOF_REQUIRED with the reason and the words for what this server offers.
 */
export function proofRefusalBody(code: ProofRefusal | null | undefined, action: string): { code: string; reason: ProofRefusal; message: string } {
  const reason = code ?? 'not_fresh'
  return {
    code: reason === 'agent_account' ? AGENT_ACCOUNT : PERSON_PROOF_REQUIRED,
    reason,
    message: proofRefusalMessage(reason, action, passkeysOffered()),
  }
}

export interface PersonFactor {
  id: string
  type: 'webauthn' | 'totp'
  name: string | null
  createdAt: string
  alertedAt: string | null
  confirmedAt: string | null
  /** Counts as proof now. */
  counts: boolean
}

/** The caller's verified passkeys and authenticator apps; null when the read failed. */
export async function personFactors(db: unknown, userId: string): Promise<PersonFactor[] | null> {
  try {
    const { data, error } = await (db as RpcDb).rpc('person_factors', { p_user: userId })
    if (error || !Array.isArray(data)) return null
    return (data as Array<Record<string, unknown>>).flatMap((f) =>
      typeof f.id === 'string' && (f.type === 'webauthn' || f.type === 'totp')
        ? [{
            id: f.id,
            type: f.type,
            name: typeof f.name === 'string' ? f.name : null,
            createdAt: String(f.created_at ?? ''),
            alertedAt: typeof f.alerted_at === 'string' ? f.alerted_at : null,
            confirmedAt: typeof f.confirmed_at === 'string' ? f.confirmed_at : null,
            counts: f.counts === true,
          }]
        : [])
  } catch {
    return null
  }
}

export interface ClaimOptions {
  /** What the proof is for ("hold_fine", "pipeline_reject", "merge", …), at most 64 characters. */
  purpose: string
  /** The ids it covers: one, or the batch the person saw listed. */
  items: readonly (string | null | undefined)[]
  /** Clock for tests. */
  now?: number
}

/**
 * Claim the request's fresh verification as proof. Only a console session (jwtAuth) has one; an
 * API key, MCP or an in-process sub-request never does. Single use: the second claim of the same
 * verification is 'proof_used'.
 */
export async function claimPersonProof(c: Context, db: unknown, opts: ClaimOptions): Promise<ProofOutcome> {
  if (c.get('authMethod') !== 'jwt') return { ok: false, code: 'not_console' }
  const userId = c.get('userId') as string | undefined
  const sessionId = c.get('authSessionId') as string | undefined
  if (!userId) return { ok: false, code: 'not_console' }
  // An AI agent's own account never proves a person, even with an authenticator it enrolled.
  if (isAgentAccount(userId)) return { ok: false, code: 'agent_account' }
  const fresh = freshProofOf(amrOf({ amr: c.get('authAmr') }), opts.now ?? Date.now())
  if (!fresh || !sessionId) {
    // Say "add a passkey" to someone who has none, "verify" to someone who has one.
    const factors = await personFactors(db, userId)
    return { ok: false, code: factors && factors.length === 0 ? 'no_factor' : 'not_fresh' }
  }
  try {
    const { data, error } = await (db as RpcDb).rpc('claim_person_proof', {
      p_user: userId,
      p_session: sessionId,
      p_method: fresh.method,
      p_amr_at: new Date(fresh.at * 1000).toISOString(),
      p_purpose: opts.purpose.slice(0, 64),
      p_items: proofItems(opts.items),
    })
    if (error) {
      log.warn('proof not claimed', { err: errorForLog(error) })
      return { ok: false, code: 'unavailable' }
    }
    return proofOutcomeOf(data, fresh.method)
  } catch (err) {
    log.warn('proof not claimed', { err: errorForLog(err) })
    return { ok: false, code: 'unavailable' }
  }
}

/** The purposes a proved batch of separate requests may be spent for (use_person_proof_item). */
export const BATCH_PROOF_PURPOSES = ['merge_batch'] as const
export type BatchProofPurpose = (typeof BATCH_PROOF_PURPOSES)[number]

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * Spend one item of a proved batch (R4-2): the console claimed one proof for the batch the person
 * saw listed (POST /v1/admin/me/person-proof/batch), and each request of the batch spends it for its
 * own item, once, within 10 minutes. Only the same person's console session. Never throws.
 */
export async function useProofItem(c: Context, db: unknown, proofId: unknown, item: string, purpose: BatchProofPurpose): Promise<ProofOutcome> {
  if (c.get('authMethod') !== 'jwt') return { ok: false, code: 'not_console' }
  const userId = c.get('userId') as string | undefined
  if (!userId) return { ok: false, code: 'not_console' }
  if (isAgentAccount(userId)) return { ok: false, code: 'agent_account' }
  if (typeof proofId !== 'string' || !UUID.test(proofId)) return { ok: false, code: 'not_fresh' }
  try {
    const { data, error } = await (db as RpcDb).rpc('use_person_proof_item', { p_user: userId, p_proof: proofId, p_item: item, p_purpose: purpose })
    if (error) return { ok: false, code: 'unavailable' }
    // A batch proof was a passkey or a code; the method is not needed past this point.
    return proofOutcomeOf(data, 'mfa/webauthn')
  } catch {
    return { ok: false, code: 'unavailable' }
  }
}

/** sha256 hex of a token (only the hash is stored). */
export async function tokenHash(token: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token))
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

function newToken(): string {
  const b = new Uint8Array(32)
  crypto.getRandomValues(b)
  return [...b].map((x) => x.toString(16).padStart(2, '0')).join('')
}

export interface FactorAlertDeps {
  /** Sends the alert; throws on failure. The console notice (GET /v1/admin/me/person-proof) still shows the factor. */
  email: (to: string, subject: string, text: string) => Promise<void>
  /** The console's Settings › Security URL with the confirm token. */
  confirmUrl: (token: string) => string
}

/**
 * Email the person once about each new factor that is not alerted yet. Returns how many alerts
 * went out. Never throws. The email names when the factor starts to count and how to confirm it
 * now, and says to remove it if it was not them.
 */
export async function alertNewFactors(db: unknown, userId: string, email: string | null | undefined, deps: FactorAlertDeps, factors?: PersonFactor[] | null): Promise<number> {
  if (!email) return 0
  const list = factors ?? (await personFactors(db, userId))
  if (!list) return 0
  let sent = 0
  for (const f of list.filter((x) => !x.alertedAt && !x.confirmedAt)) {
    try {
      const token = newToken()
      // The token's hash first (the link must work), the clock only after the email went out: a
      // failed send never lets a factor count unannounced; the next read tries again.
      const { data, error } = await (db as RpcDb).rpc('note_person_factor_alert', { p_user: userId, p_factor: f.id, p_token_hash: await tokenHash(token) })
      if (error || data !== true) continue
      const kind = f.type === 'webauthn' ? 'passkey' : 'authenticator app'
      const text = [
        `A new ${kind}${f.name ? ` ("${f.name}")` : ''} was added to your Mushi Mushi account.`,
        `If you added it, confirm it so it counts as you right away:\n${deps.confirmUrl(token)}`,
        `If you did nothing, it counts as you in 24 hours. If it was not you, remove it in Settings › Security now: someone or something using your browser may have added it.`,
      ].join('\n\n')
      await deps.email(email, `A new ${kind} was added to Mushi Mushi`, text)
      const marked = await (db as RpcDb).rpc('mark_person_factor_alerted', { p_user: userId, p_factor: f.id })
      if (!marked.error && marked.data === true) sent++
    } catch (err) {
      log.warn('factor alert not sent', { factorId: f.id, err: errorForLog(err) })
    }
  }
  return sent
}

/** Confirm a factor from the emailed link (signed in as its owner). The factor id, or null. */
export async function confirmFactor(db: unknown, userId: string, token: string): Promise<string | null> {
  if (!/^[0-9a-f]{64}$/.test(token)) return null
  try {
    const { data, error } = await (db as RpcDb).rpc('confirm_person_factor', { p_user: userId, p_token_hash: await tokenHash(token) })
    return error || typeof data !== 'string' ? null : data
  } catch {
    return null
  }
}
