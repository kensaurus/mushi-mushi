/**
 * FILE: apps/admin/src/lib/personProof.ts
 * PURPOSE: "Verify it's you" (review r4 R4-2; the lead's decision, on the owner's delegation,
 *          2026-12-10). A console decision counts as a person's only after a fresh passkey or
 *          authenticator check in this browser: an agent driving the owner's signed-in browser
 *          cannot do one. The check runs through Supabase Auth MFA, which gives the session a new
 *          access token with the check in its `amr`; the request that follows sends
 *          `personProof: true` and the server reads the proof from that token (at most 120 s old,
 *          used once). Server contract: packages/server/supabase/functions/_shared/person-proof.ts
 *          and api/routes/person-proof.ts.
 *
 *   GET  /v1/admin/me/person-proof          the person's passkeys and authenticator apps
 *   POST /v1/admin/me/person-proof/confirm  { token }: the emailed link confirms a new one
 */

import { apiFetch, supabase, syncAccessToken } from './supabase'

/** The server's code when an action needs a person's proof. */
const PERSON_PROOF_REQUIRED = 'PERSON_PROOF_REQUIRED'

/** Why a proof was refused (the server's ProofRefusal). */
type ProofReason = 'not_console' | 'not_fresh' | 'no_factor' | 'factor_new' | 'no_user_verification' | 'proof_used' | 'unavailable'

const REASONS: ReadonlySet<string> = new Set(['not_console', 'not_fresh', 'no_factor', 'factor_new', 'no_user_verification', 'proof_used', 'unavailable'])

/** @internal Exported for tests. One passkey or authenticator app, as the server lists it. */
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

export interface PersonProofStatus {
  factors: PersonFactor[]
  /** A passkey or authenticator app exists. */
  hasFactor: boolean
  /** One of them counts as proof now. */
  canProve: boolean
  /** New ones that do not count yet. */
  pending: PersonFactor[]
  windowSeconds: number
  alertsSent: number
  /** Ask for the second step right after sign-in (the person's own setting, default off). */
  requireMfaAtSignIn: boolean
}

const PERSON_PROOF_PATH = '/v1/admin/me/person-proof'
const PERSON_PROOF_CONFIRM_PATH = '/v1/admin/me/person-proof/confirm'

/** A new factor counts this long after Mushi Mushi emailed about it (the server's FACTOR_COOL_OFF_MS). */
const FACTOR_COOL_OFF_MS = 24 * 3600_000

/**
 * The person's passkeys and authenticator apps. Never cached: a passkey added or removed through
 * Supabase Auth is not an API write, so a held answer would be stale. The server emails an alert
 * for a new factor when this is read, so it is read when a dialog opens or Settings › Security
 * shows, never on a timer.
 */
export async function readPersonProofStatus(): Promise<{ ok: true; status: PersonProofStatus } | { ok: false; error: string }> {
  const res = await apiFetch<PersonProofStatus>(PERSON_PROOF_PATH, { cache: 'no-store', scope: 'none' })
  if (!res.ok || !res.data) return { ok: false, error: res.error?.message ?? 'Mushi Mushi could not read your passkeys. Try again.' }
  const d = res.data as Partial<PersonProofStatus>
  const factors = Array.isArray(d.factors) ? d.factors : []
  return {
    ok: true,
    status: {
      factors,
      hasFactor: typeof d.hasFactor === 'boolean' ? d.hasFactor : factors.length > 0,
      canProve: typeof d.canProve === 'boolean' ? d.canProve : factors.some((f) => f.counts),
      pending: Array.isArray(d.pending) ? d.pending : factors.filter((f) => !f.counts),
      windowSeconds: typeof d.windowSeconds === 'number' ? d.windowSeconds : 120,
      alertsSent: typeof d.alertsSent === 'number' ? d.alertsSent : 0,
      requireMfaAtSignIn: d.requireMfaAtSignIn === true,
    },
  }
}

/** The factor to verify with: a passkey that counts, else an authenticator app that counts. */
export function pickProofFactor(factors: readonly PersonFactor[]): PersonFactor | null {
  return factors.find((f) => f.type === 'webauthn' && f.counts) ?? factors.find((f) => f.type === 'totp' && f.counts) ?? null
}

/** When a factor that does not count yet will count; null when no alert went out yet. */
export function factorCountsFrom(f: Pick<PersonFactor, 'counts' | 'alertedAt' | 'confirmedAt'>): Date | null {
  if (f.counts || f.confirmedAt || !f.alertedAt) return null
  const at = Date.parse(f.alertedAt)
  return Number.isFinite(at) ? new Date(at + FACTOR_COOL_OFF_MS) : null
}

function dateWords(d: Date): string {
  return d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}

/** "Counts as you", "Counts from Dec 11, 14:05", or "Counts 24 hours after the email". */
export function factorStateWords(f: Pick<PersonFactor, 'counts' | 'alertedAt' | 'confirmedAt'>): string {
  if (f.counts) return 'Counts as you'
  const from = factorCountsFrom(f)
  return from ? `Counts from ${dateWords(from)}` : 'Counts 24 hours after Mushi Mushi emails you about it'
}

/** "Passkey" or "Authenticator app", with its name when it has one. */
export function factorLabel(f: Pick<PersonFactor, 'type' | 'name'>): string {
  const kind = f.type === 'webauthn' ? 'Passkey' : 'Authenticator app'
  return f.name && f.name !== kind ? `${kind}: ${f.name}` : kind
}

/** "Dec 10" for a factor's added date. */
export function factorAddedWords(iso: string): string {
  const t = Date.parse(iso)
  return Number.isFinite(t) ? new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : 'an unknown date'
}

/** A failed passkey or Supabase Auth call, in plain words. */
function authErrorWords(err: unknown, fallback: string): string {
  const e = err as { message?: unknown; code?: unknown; name?: unknown } | null
  const text = `${typeof e?.code === 'string' ? e.code : ''} ${typeof e?.name === 'string' ? e.name : ''} ${typeof e?.message === 'string' ? e.message : ''}`
  if (/NotAllowed|abort|cancel|timed? ?out/i.test(text)) return 'The passkey check was cancelled or timed out. Try again.'
  if (isNeedsTwoStep(err)) {
    return 'Supabase asks you to verify with a passkey or authenticator app you already have first. Verify it is you, then try again.'
  }
  if (/InvalidState|already registered|excluded/i.test(text)) return 'This passkey is already added to your account.'
  if (/NotSupported|not supported/i.test(text)) return 'This browser cannot use passkeys. Try another browser, or use an authenticator app.'
  return typeof e?.message === 'string' && e.message ? e.message : fallback
}

/** Supabase Auth refused because the session is not two-step (aal2) yet. */
function isNeedsTwoStep(err: unknown): boolean {
  const e = err as { message?: unknown; code?: unknown } | null
  return /insufficient_aal|aal2/i.test(`${typeof e?.code === 'string' ? e.code : ''} ${typeof e?.message === 'string' ? e.message : ''}`)
}

/**
 * Supabase Auth adds or removes a factor only in a two-step session when one exists already. With
 * a verified passkey the person can lift the session here (one passkey check); with only an
 * authenticator app the code is asked where two-step sign-in is set up, so this says false.
 */
async function liftToTwoStep(exclude?: string): Promise<boolean> {
  const { data } = await supabase.auth.mfa.listFactors()
  const key = (data?.webauthn ?? []).find((f) => f.id !== exclude)
  if (!key) return false
  return (await verifyItsYou({ id: key.id, type: 'webauthn' })).ok
}

/**
 * Add a passkey to the account. It must check it is you (PIN, fingerprint or face): the server
 * never takes a passkey check without that. Supabase Auth asks for a two-step session (aal2) to
 * add a factor when one exists already; its error is shown in plain words.
 */
export async function addPasskey(friendlyName = `Passkey added ${new Date().toISOString().slice(0, 16).replace('T', ' ')}`): Promise<{ ok: true } | { ok: false; error: string }> {
  const register = () =>
    supabase.auth.mfa.webauthn.register({ friendlyName }, { authenticatorSelection: { userVerification: 'required', residentKey: 'preferred' } })
  try {
    let { error } = await register()
    if (error && isNeedsTwoStep(error) && (await liftToTwoStep())) ({ error } = await register())
    if (error) return { ok: false, error: authErrorWords(error, 'The passkey was not added.') }
    await syncAccessToken()
    return { ok: true }
  } catch (err) {
    return { ok: false, error: authErrorWords(err, 'The passkey was not added.') }
  }
}

/** Remove a passkey or authenticator app (the notice's "If it was not you, remove it"). */
export async function removeFactor(factorId: string): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    let { error } = await supabase.auth.mfa.unenroll({ factorId })
    // Removing a passkey someone else added must work: lift the session with one of the person's own first.
    if (error && isNeedsTwoStep(error) && (await liftToTwoStep(factorId))) ({ error } = await supabase.auth.mfa.unenroll({ factorId }))
    if (error) return { ok: false, error: authErrorWords(error, 'It was not removed.') }
    await syncAccessToken()
    return { ok: true }
  } catch (err) {
    return { ok: false, error: authErrorWords(err, 'It was not removed.') }
  }
}

type AuthenticateOverrides = Parameters<typeof supabase.auth.mfa.webauthn.authenticate>[1]

/**
 * The check itself: a passkey that verifies the user, or a 6-digit code from an authenticator
 * app. On success the session holds the new access token, and the next request sends it.
 */
export async function verifyItsYou(factor: Pick<PersonFactor, 'id' | 'type'>, code?: string): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    if (factor.type === 'webauthn') {
      // The library's type asks for a whole request; it merges these fields over the server's.
      const overrides = { userVerification: 'required' } as unknown as AuthenticateOverrides
      const { error } = await supabase.auth.mfa.webauthn.authenticate({ factorId: factor.id }, overrides)
      if (error) return { ok: false, error: authErrorWords(error, 'Your passkey did not verify. Try again.') }
    } else {
      const clean = (code ?? '').replace(/\s+/g, '')
      if (!/^\d{6}$/.test(clean)) return { ok: false, error: 'Enter the 6-digit code from your authenticator app.' }
      const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId: factor.id, code: clean })
      if (error) return { ok: false, error: 'That code did not work. Check the time on your phone and try the newest code.' }
    }
    await syncAccessToken()
    return { ok: true }
  } catch (err) {
    return { ok: false, error: authErrorWords(err, 'Your passkey did not verify. Try again.') }
  }
}

/** The emailed link's token: 64 hex characters. */
export function isFactorConfirmToken(token: string | null | undefined): token is string {
  return typeof token === 'string' && /^[0-9a-f]{64}$/i.test(token.trim())
}

/** The emailed link: confirm a new passkey so it counts now. */
export async function confirmFactor(token: string): Promise<{ ok: true; factorId: string } | { ok: false; error: string }> {
  const res = await apiFetch<{ factorId: string }>(PERSON_PROOF_CONFIRM_PATH, {
    method: 'POST',
    scope: 'none',
    body: JSON.stringify({ token: token.trim().toLowerCase() }),
  })
  if (!res.ok || !res.data?.factorId) return { ok: false, error: res.error?.message ?? 'That link did not confirm a passkey.' }
  return { ok: true, factorId: res.data.factorId }
}

/** The shape of an API answer this module reads. */
export interface ProofResult {
  ok: boolean
  error?: { code?: string; message?: string; reason?: string } | null
  data?: unknown
}

/**
 * @internal Exported for tests; withPersonProof is the caller.
 * Did the server refuse for want of a person's proof? The code, or (a merge gate's 409 answers
 * with its first failed gate's code) a refusal whose only gate is the proof.
 */
export function isPersonProofRequired(res: ProofResult | null | undefined): boolean {
  if (!res || res.ok) return false
  if (res.error?.code === PERSON_PROOF_REQUIRED) return true
  const gates = (res.data as { gates?: unknown } | null | undefined)?.gates
  if (!Array.isArray(gates) || gates.length === 0) return false
  return gates.every((g) => (g as { code?: unknown } | null)?.code === PERSON_PROOF_REQUIRED)
}

/** @internal Exported for tests. The refusal's reason, when the server sent one. */
export function proofReasonOf(res: ProofResult | null | undefined): ProofReason | null {
  const r = res?.error?.reason
  return typeof r === 'string' && REASONS.has(r) ? (r as ProofReason) : null
}

/** A refusal code in plain words (the server's words, for answers that carry only the code). */
export function proofReasonWords(code: string | null | undefined): string {
  switch (code) {
    case 'no_factor':
      return 'You have no passkey that counts yet.'
    case 'factor_new':
      return 'Your passkey is new. It counts 24 hours after Mushi Mushi emailed you about it, or as soon as you confirm it from that email.'
    case 'no_user_verification':
      return 'Your passkey did not check that it was you (no PIN, fingerprint or face).'
    case 'proof_used':
      return 'That check was already used for another decision.'
    case 'not_console':
      return 'Only a person signed in to the console can decide this.'
    case 'unavailable':
      return 'Mushi Mushi could not check that it was you.'
    default:
      return 'The check was more than 2 minutes old.'
  }
}

const PERSON_PROOF_BATCH_PATH = '/v1/admin/me/person-proof/batch'
const PERSON_PROOF_SETTINGS_PATH = '/v1/admin/me/person-proof/settings'

/**
 * "Ask for my passkey right after I sign in" (default off). Keeps every session two-step, so a
 * "Verify it's you" never signs the person out on their other devices (Supabase Auth ends one-step
 * sessions on each check). Turning it off needs a fresh check: `personProof` after the dialog.
 */
export async function setRequireMfaAtSignIn(on: boolean, personProof = false): Promise<ProofResult> {
  return apiFetch<{ requireMfaAtSignIn: boolean }>(PERSON_PROOF_SETTINGS_PATH, {
    method: 'PUT',
    body: JSON.stringify({ requireMfaAtSignIn: on, ...(personProof ? { personProof: true } : {}) }),
  })
}

/**
 * One check for a batch the person saw listed, spent one item per request (the Fixes page's
 * "Merge now" on several fixes): call right after the dialog verified; each request then sends
 * `personProofId`. Items are the ids those requests send. Good for 10 minutes, each item once.
 */
export async function claimBatchProof(purpose: 'merge_batch', items: readonly string[]): Promise<{ ok: true; proofId: string } | { ok: false; error: string }> {
  const res = await apiFetch<{ proofId?: string }>(PERSON_PROOF_BATCH_PATH, { method: 'POST', body: JSON.stringify({ purpose, items }) })
  if (res.ok && typeof res.data?.proofId === 'string') return { ok: true, proofId: res.data.proofId }
  return { ok: false, error: res.error?.message ?? "Mushi Mushi could not check that it was you. Try again." }
}

/** What the dialog shows and offers. */
export interface ProofAsk {
  /** The dialog's title: what the person is about to do. */
  title: string
  /** Completes "Add a passkey in Settings › Security to …" ("decide held fixes"). */
  action: string
  /** Every item the one check covers, listed before the prompt. */
  items: readonly string[]
  /** A gate refuses without proof: no "Save without verifying". */
  gate: boolean
  /** The server's words when it refused, shown above the prompt. */
  message?: string | null
}

/** verified: the check passed; unverified: saved without it (never on a gate); cancelled: nothing sent. */
export type ProofAnswer = 'verified' | 'unverified' | 'cancelled'
export type AskForProof = (req: ProofAsk) => Promise<ProofAnswer>

/**
 * Run a request with a person's proof.
 *   upfront (the default): ask first, then send with `personProof: true` when verified (or
 *     without, when the person saved without verifying).
 *   upfront: false: send without proof first; only when the server answers PERSON_PROOF_REQUIRED,
 *     ask (showing its words) and send again with proof.
 * A verified request the server still refuses: on `not_fresh` the token is read again and the
 * request resent once with no new prompt; on `proof_used` (or `not_fresh` again) the person is
 * asked once more. Each send is a new request (`run` builds it). Returns null when cancelled
 * before anything was sent.
 */
export async function withPersonProof<R extends ProofResult>(
  ask: AskForProof,
  req: ProofAsk,
  run: (proof: boolean) => Promise<R>,
  opts: { upfront?: boolean } = {},
): Promise<R | null> {
  let res: R
  if (opts.upfront === false) {
    res = await run(false)
    if (!isPersonProofRequired(res)) return res
    const answer = await ask({ ...req, gate: true, message: res.error?.message ?? req.message ?? null })
    if (answer !== 'verified') return res
    res = await run(true)
  } else {
    const answer = await ask(req)
    if (answer === 'cancelled') return null
    res = await run(answer === 'verified')
    if (answer !== 'verified') return res
  }
  if (!isPersonProofRequired(res)) return res
  if (proofReasonOf(res) === 'not_fresh' || proofReasonOf(res) === null) {
    await syncAccessToken()
    res = await run(true)
    if (!isPersonProofRequired(res)) return res
  }
  const reason = proofReasonOf(res)
  if (reason === 'proof_used' || reason === 'not_fresh' || reason === null) {
    const again = await ask({ ...req, gate: true, message: res.error?.message ?? null })
    if (again === 'verified') res = await run(true)
  }
  return res
}
