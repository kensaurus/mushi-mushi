/**
 * FILE: packages/server/supabase/functions/_shared/person-proof.ts
 * PURPOSE: Tell a person's console decision apart from an agent driving the owner's signed-in
 *          browser (review r4 R4-2; ADR 0124 known gap; lead, on the owner's delegation,
 *          2026-12-10). On 2026-12-09 four "Person" rejections (#1417, #1444, #1445, #1447) were an
 *          agent using the owner's stored console profile; navigator.webdriver did not catch it.
 *
 * Proof = a fresh Supabase Auth MFA verification in the same browser: a passkey (amr method
 * 'mfa/webauthn') or an authenticator-app code ('totp'). Method strings are Supabase Auth's own
 * (supabase/auth internal/models/factor.go, AuthenticationMethod.String(): MFAWebAuthn →
 * "mfa/webauthn", TOTPSignIn → "totp"). The access token's `amr` claim lists entries newest first,
 * each { method, timestamp } (seconds); a verification is proof only while its timestamp is at most
 * PROOF_WINDOW_S old, and only once (person_proofs, unique per user, method and timestamp).
 *
 * A console decision without proof is still recorded, as 'console_unverified', and never counts as
 * a person anywhere. The actions that refuse without proof (the gates) include a hold's "fine", Merge
 * anyway, a console merge ADR 0132 asks a person's diff read for, and an acceptance check's
 * approval (D20, 2026-12-11: acceptance-approval.ts).
 *
 * Pure: no Deno or database imports, so vitest imports it directly. The claim is person-proof-db.ts.
 */

/** A verification proves a decision for this long after Supabase Auth recorded it. */
export const PROOF_WINDOW_S = 120
/** Clock skew allowed for an amr time slightly in the future. */
export const PROOF_FUTURE_SKEW_S = 10
/** The amr methods that are proof: a passkey, or a code from an authenticator app. Never a password, a link or a recovery code. */
export const PROOF_METHODS = ['mfa/webauthn', 'totp'] as const
export type ProofMethod = (typeof PROOF_METHODS)[number]
/** A new passkey or authenticator app counts as proof this long after its alert went out, or once confirmed from the email. */
export const FACTOR_COOL_OFF_MS = 24 * 3600_000
/** At most this many items in one proved batch (person_proofs.items). */
export const PROOF_ITEMS_MAX = 50

export interface AmrEntry {
  method: string
  /** Seconds since the epoch. */
  timestamp: number
}

/** The detailed amr entries of verified token claims. RFC 8176 plain strings carry no time, so they are never proof. */
export function amrOf(claims: Record<string, unknown> | null | undefined): AmrEntry[] {
  const raw = claims?.amr
  if (!Array.isArray(raw)) return []
  const out: AmrEntry[] = []
  for (const e of raw) {
    if (!e || typeof e !== 'object') continue
    const { method, timestamp } = e as { method?: unknown; timestamp?: unknown }
    if (typeof method === 'string' && typeof timestamp === 'number' && Number.isFinite(timestamp)) out.push({ method, timestamp })
  }
  return out
}

function isProofMethod(m: string): m is ProofMethod {
  return (PROOF_METHODS as readonly string[]).includes(m)
}

/** The newest proof-method entry no older than the window; null when there is none. */
export function freshProofOf(amr: readonly AmrEntry[], nowMs: number): { method: ProofMethod; at: number } | null {
  const now = nowMs / 1000
  let best: { method: ProofMethod; at: number } | null = null
  for (const e of amr) {
    if (!isProofMethod(e.method)) continue
    if (e.timestamp > now + PROOF_FUTURE_SKEW_S || now - e.timestamp > PROOF_WINDOW_S) continue
    if (!best || e.timestamp > best.at) best = { method: e.method, at: e.timestamp }
  }
  return best
}

/** Why a request is not a person's proof. */
export type ProofRefusal =
  /** The request did not come from a console session (an API key, MCP, a sub-request). */
  | 'not_console'
  /** No passkey or authenticator verification in the last two minutes. */
  | 'not_fresh'
  /** The session has no verified passkey or authenticator of that kind. */
  | 'no_factor'
  /** The factor is younger than 24 h and not confirmed from the email. */
  | 'factor_new'
  /** The passkey's assertion does not show user verification (PIN, fingerprint or face): off or unreadable (fail closed). */
  | 'no_user_verification'
  /** This verification already proved another decision. */
  | 'proof_used'
  /** Mushi Mushi could not check (the database did not answer). */
  | 'unavailable'
  /** An AI agent's own account (MUSHI_AGENT_USER_IDS): it never proves a person, whatever it enrolled. */
  | 'agent_account'

export type ProofOutcome =
  | { ok: true; proofId: string; method: ProofMethod }
  | { ok: false; code: ProofRefusal; factorCreatedAt?: string | null }

const REFUSAL_CODES: ReadonlySet<string> = new Set(['not_console', 'not_fresh', 'no_factor', 'factor_new', 'no_user_verification', 'proof_used', 'unavailable', 'agent_account'])

/** claim_person_proof's answer as a ProofOutcome. Anything unexpected is 'unavailable', never ok. */
export function proofOutcomeOf(data: unknown, method: ProofMethod): ProofOutcome {
  const d = (data && typeof data === 'object' ? data : {}) as { ok?: unknown; proof_id?: unknown; code?: unknown; factor_created_at?: unknown }
  if (d.ok === true && typeof d.proof_id === 'string' && d.proof_id.length > 0) return { ok: true, proofId: d.proof_id, method }
  const code = typeof d.code === 'string' && REFUSAL_CODES.has(d.code) ? (d.code as ProofRefusal) : 'unavailable'
  return { ok: false, code, ...(typeof d.factor_created_at === 'string' ? { factorCreatedAt: d.factor_created_at } : {}) }
}

/**
 * What a person verifies with, in plain words. Hosted Supabase does not offer passkeys as a second
 * step yet (422 "Enabling of MFA with WebAuthn not currently supported", 2026-12-10), so the words
 * follow what the server offers (MUSHI_PASSKEY_MFA, person-proof-db.ts passkeysOffered).
 */
export function checkWords(passkeys: boolean): { thing: string; a: string } {
  return passkeys ? { thing: 'passkey or authenticator app', a: 'a passkey or an authenticator app' } : { thing: 'authenticator app', a: 'an authenticator app' }
}

/** "A person decides held fixes" for an action phrase ("to decide held fixes"). */
const PERSON_DOES: Readonly<Record<string, string>> = {
  'to decide held fixes': 'A person decides held fixes',
  'to merge past the review': 'A person merges past the review',
  'to merge a high-risk fix': 'A person merges a high-risk fix',
  'to approve a high-risk merge': 'A person approves a high-risk merge',
  'to approve a merge': 'A person approves a merge',
  'to merge in this app': 'Only the owner merges in this app',
  'to approve a fix the quality gate stopped': 'A person approves a fix the quality gate stopped',
  'to approve an acceptance check': 'A person approves an acceptance check',
  'to let Mushi Mushi do more on its own': 'A person lets Mushi Mushi do more on its own',
  'to confirm a decision': 'A person confirms a decision',
  'to pay a tester': 'A person reviews and pays a tester',
  'to release a withheld payout': 'A person releases a withheld payout',
  'to raise a gift-card budget': 'A person raises a gift-card budget',
}

/** The plain message an AI agent's own account gets at a person gate. */
export function agentAccountMessage(action = 'to decide this'): string {
  return `${PERSON_DOES[action] ?? 'A person decides this'}; this account is an agent's.`
}

/**
 * The plain message for a refusal; `action` completes "to …" ("to decide held fixes"); `passkeys`:
 * whether this server offers passkeys (otherwise the words say authenticator app).
 */
export function proofRefusalMessage(code: ProofRefusal, action = 'to decide this', passkeys = false): string {
  const w = checkWords(passkeys)
  switch (code) {
    case 'agent_account':
      return agentAccountMessage(action)
    case 'no_factor':
      return `Add ${w.a} in Settings › Security ${action}. Mushi Mushi asks for it so an agent using your browser cannot decide for you.`
    case 'factor_new':
      return `Your ${passkeys ? 'new passkey or authenticator app' : 'authenticator app'} is new. It counts 24 hours after Mushi Mushi emailed you about it, or as soon as you confirm it from that email.`
    case 'no_user_verification':
      return 'Mushi Mushi could not confirm your passkey checked it was you (a PIN, fingerprint or face). Use one that does, or a code from your authenticator app.'
    case 'proof_used':
      return 'That check was already used for another decision. Verify again.'
    case 'not_console':
      return 'Only a person signed in to the console can decide this.'
    case 'unavailable':
      return 'Mushi Mushi could not check that it was you. Try again.'
    case 'not_fresh':
    default:
      return passkeys ? `Verify it's you with your passkey or authenticator app ${action}.` : `Verify it's you with the 6-digit code from your authenticator app ${action}.`
  }
}

/** The error code a person gate answers an AI agent's own account (no dialog can change it). */
export const AGENT_ACCOUNT = 'AGENT_ACCOUNT'

/** The error code a gated route answers when proof is missing. */
export const PERSON_PROOF_REQUIRED = 'PERSON_PROOF_REQUIRED'
/** For a merge button that cannot ask for the check itself. */
export const MERGE_ON_PULL_REQUESTS = "Only the owner merges in this app. Merge it on the Pull requests page, where Mushi Mushi can check it's you."

/**
 * Does a recorded decision count as a person's? Only with evidence a person was there:
 * 'person_verified' (a console decision with proof) or a GitHub account ('github_login', weak:
 * ADR 0124 says so; unchanged here). 'console_session' was written before proof existed
 * (migration 20261216180000) and reads as unverified, like 'console_unverified'.
 */
export function countsAsPerson(kind: string | null | undefined, evidence: string | null | undefined): boolean {
  if (kind !== 'person') return false
  return evidence !== 'console_session' && evidence !== 'console_unverified' && evidence !== 'console_automation'
}

/** A console decision nobody proved: 'console_unverified', or a pre-proof 'console_session'. */
export function isUnverifiedConsole(evidence: string | null | undefined): boolean {
  return evidence === 'console_unverified' || evidence === 'console_session'
}

/** The request body's ask to use the fresh verification as proof (the console's "Verify it's you" dialog sets it). */
export function wantsProof(body: unknown): boolean {
  return !!body && typeof body === 'object' && (body as { personProof?: unknown }).personProof === true
}

/** The item ids a proved batch covers, de-duplicated, at most PROOF_ITEMS_MAX. */
export function proofItems(ids: readonly (string | null | undefined)[]): string[] {
  return [...new Set(ids.filter((x): x is string => typeof x === 'string' && x.length > 0))].slice(0, PROOF_ITEMS_MAX)
}
