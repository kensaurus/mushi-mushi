/**
 * FILE: apps/admin/src/lib/mfa.ts
 * PURPOSE: Two-step sign-in (TOTP) through Supabase Auth MFA (ADR 0093).
 *          Enrolling, the code prompt and removal talk to Supabase Auth
 *          directly, so they work even while the Mushi API refuses a
 *          one-step session with MFA_REQUIRED.
 */
import { NO_ANSWER, NOT_SENT, noNetwork } from './connection'
import { supabase } from './supabase'

export const MFA_REQUIRED_EVENT = 'mushi:mfa-required'
const FRIENDLY_NAME = 'Authenticator app'

export interface TwoStepStatus {
  /** A verified authenticator app exists. */
  enrolled: boolean
  factorId: string | null
  /** Every verified authenticator app; a code from any of them passes the second step. */
  factorIds: string[]
  /** This session already passed the second step. */
  sessionIsTwoStep: boolean
  /**
   * A verified passkey (R4-2: Settings › Security adds them where the server offers passkeys;
   * hosted Supabase does not). It is a second step too: a person
   * with only a passkey verifies with it, since Supabase Auth refuses adding an authenticator app
   * to an account with a factor until the session is two-step.
   */
  passkeyFactorId: string | null
}

/** Rejects when Supabase Auth cannot answer, so a failed read never looks like "not set up". */
export async function readTwoStepStatus(): Promise<TwoStepStatus> {
  const [{ data: factors, error: factorsError }, { data: aal, error: aalError }] = await Promise.all([
    supabase.auth.mfa.listFactors(),
    supabase.auth.mfa.getAuthenticatorAssuranceLevel(),
  ])
  if (factorsError || aalError) throw factorsError ?? aalError
  const verified = factors?.totp?.[0] ?? null
  return {
    enrolled: Boolean(verified),
    factorId: verified?.id ?? null,
    factorIds: (factors?.totp ?? []).map((f) => f.id),
    sessionIsTwoStep: aal?.currentLevel === 'aal2',
    passkeyFactorId: factors?.webauthn?.[0]?.id ?? null,
  }
}

export const TWO_STEP_READ_FAILED = 'Could not check two-step sign-in. Reload the page to try again.'

/** The sentence when the sign-in server did not answer (no connection, or a gateway in front of it did). Null: it answered. */
export function notAnswered(error: { name?: string } | null): string | null {
  if (error?.name !== 'AuthRetryableFetchError') return null
  return noNetwork() ? NOT_SENT : NO_ANSWER
}

export interface Enrolment {
  factorId: string
  /** An SVG data URL to show as an image. */
  qrCode: string
  /** The secret for typing into the app by hand. */
  secret: string
}

/**
 * Start adding an authenticator app. Clears an earlier unfinished attempt first. A second app gets
 * its own name ("Authenticator app 2"): Supabase Auth refuses two factors with one name.
 */
export async function startEnrolment(): Promise<{ ok: true; enrolment: Enrolment } | { ok: false; error: string }> {
  const { data: factors } = await supabase.auth.mfa.listFactors()
  for (const f of factors?.all ?? []) {
    if (f.factor_type === 'totp' && f.status !== 'verified') {
      await supabase.auth.mfa.unenroll({ factorId: f.id })
    }
  }
  const apps = factors?.totp?.length ?? 0
  const friendlyName = apps > 0 ? `${FRIENDLY_NAME} ${apps + 1}` : FRIENDLY_NAME
  const { data, error } = await supabase.auth.mfa.enroll({ factorType: 'totp', friendlyName })
  if (error || !data) return { ok: false, error: notAnswered(error) ?? error?.message ?? 'Could not start two-step sign-in.' }
  return { ok: true, enrolment: { factorId: data.id, qrCode: data.totp.qr_code, secret: data.totp.secret } }
}

/**
 * Check a 6-digit code. On success the session becomes two-step (aal2). Given several apps, the code
 * is tried against each in turn, so a person who lost one phone signs in with another.
 */
export async function verifyCode(factorId: string | readonly string[], code: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const clean = code.replace(/\s+/g, '')
  if (!/^\d{6}$/.test(clean)) return { ok: false, error: 'Enter the 6-digit code from your app.' }
  let unanswered: string | null = null
  for (const id of typeof factorId === 'string' ? [factorId] : factorId) {
    const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId: id, code: clean })
    if (!error) return { ok: true }
    unanswered ??= notAnswered(error)
  }
  // One app without an answer: the code may be right, so it is not called wrong.
  return { ok: false, error: unanswered ?? 'That code did not work. Check the time on your phone and try the newest code.' }
}

export async function removeFactor(factorId: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const { error } = await supabase.auth.mfa.unenroll({ factorId })
  if (error) return { ok: false, error: notAnswered(error) ?? error.message }
  return { ok: true }
}
