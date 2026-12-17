/**
 * FILE: packages/server/supabase/functions/_shared/security-words.ts
 * PURPOSE: The words in a written hold reason that make a report a security finding: security or
 *          privacy, in English and Japanese (lead, 2026-12-17, on the owner's review r5: a report that
 *          shows one person's data to another belongs on the security line). One list for Home's
 *          security line and the Bugs list (security-findings.ts), the order of waiting fixes
 *          (attention-rank.ts) and the relabelling script, which keeps its own copy (a test compares).
 *          Pure, no imports: api-loop and api-ext carry it.
 */

export const SECURITY_REASON_WORDS = ['security', 'privacy', 'セキュリティ', 'プライバシー'] as const

/** Does this written reason say security or privacy? Case does not matter. */
export function isSecurityReason(reason: string | null | undefined): boolean {
  const text = (reason ?? '').toLowerCase()
  return SECURITY_REASON_WORDS.some((w) => text.includes(w))
}
