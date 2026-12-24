/**
 * FILE: packages/server/supabase/functions/_shared/byok-key-health.ts
 * PURPOSE: One verdict per saved provider key, for the counts the settings
 *          stats route serves (sidebar badge, page hero, Developer details).
 *
 *          The console decides each key row's status with the same rules in
 *          apps/admin/src/components/settings/keyStatus.ts, and
 *          src/__tests__/byok-key-health-parity.test.ts runs both on the same
 *          fixtures, so the badge and the rows can't disagree. Change both
 *          together.
 *
 *   turned off                                                 → off
 *   superseded legacy key (a pooled key of the provider works) → replaced
 *   expired, another key of the provider works                 → replaced
 *   expired                                                    → attention
 *   rejected, another key of the provider works                → replaced
 *   rejected by the provider                                   → attention
 *   out of quota and still cooling down                        → attention
 *   provider unreachable on the last test                      → attention
 *   never accepted                                             → checking
 *   expires within 7 days                                      → expiring
 *   otherwise                                                  → working
 */

/**
 * `replaced`: a broken or old key another working key already took over. It
 * is tidy-up, not a problem: the badge and hero never count it (console
 * journeys 2026-10-27), while its row still offers Remove.
 */
export type ByokKeyHealth = 'working' | 'attention' | 'replaced' | 'expiring' | 'checking' | 'off'

export interface ByokKeyHealthInput {
  provider_slug: string
  status: string
  test_status: string | null
  cooldown_until?: string | null
  /** Cursor refused it for the plan's usage limit; new agents use the next key until then. */
  exhausted_until?: string | null
  expires_at?: string | null
  /** A key in the old one-key-per-provider project_settings columns. */
  legacy?: boolean
  /** Last characters of the key, to spot a second copy of the same key (pool keys only). */
  key_hint?: string | null
  created_at?: string | null
}

const DAY_MS = 24 * 60 * 60 * 1000
export const BYOK_EXPIRY_WARN_DAYS = 7

/** Same rule as the runtime resolver and the console's isRuntimeEligiblePoolKey. */
export function isRuntimeEligible(key: ByokKeyHealthInput, now: number): boolean {
  if (key.legacy) return false
  if (key.status !== 'active' && key.status !== 'quota_exhausted') return false
  if (key.test_status !== 'ok' && key.test_status !== 'error_quota') return false
  if (!key.cooldown_until) return true
  const until = Date.parse(key.cooldown_until)
  return Number.isFinite(until) && until <= now
}

export function byokKeyHealth(
  key: ByokKeyHealthInput,
  all: readonly ByokKeyHealthInput[],
  now: number = Date.now(),
): ByokKeyHealth {
  // A key someone turned off is a choice, never a problem, even once it expires.
  if (key.status === 'disabled') return 'off'

  const poolWorks = all.some((k) => k.provider_slug === key.provider_slug && isRuntimeEligible(k, now))
  if (key.legacy && poolWorks) return 'replaced'

  // Another key of this provider that works and has not expired (the console's replacedByAnother).
  const anotherWorks = all.some(
    (k) =>
      k !== key &&
      k.provider_slug === key.provider_slug &&
      isRuntimeEligible(k, now) &&
      !(k.expires_at && Date.parse(k.expires_at) <= now),
  )

  const expires = key.legacy || !key.expires_at ? NaN : Date.parse(key.expires_at)
  if (Number.isFinite(expires) && expires <= now) return anotherWorks ? 'replaced' : 'attention'

  if (key.test_status === 'error_auth' || key.status === 'auth_failed') return anotherWorks ? 'replaced' : 'attention'

  if (key.test_status === 'error_quota' || key.status === 'quota_exhausted') {
    const cooling = key.cooldown_until ? Date.parse(key.cooldown_until) > now : false
    if (cooling || key.legacy || !isRuntimeEligible(key, now)) return 'attention'
  }

  if (key.exhausted_until && Date.parse(key.exhausted_until) > now) return 'attention'
  if (key.test_status === 'error_network') return 'attention'
  if (key.test_status !== 'ok' && key.test_status !== 'error_quota') return 'checking'
  if (Number.isFinite(expires) && expires - now <= BYOK_EXPIRY_WARN_DAYS * DAY_MS) return 'expiring'
  return 'working'
}

export interface ByokHealthCounts {
  working: number
  attention: number
  replaced: number
  expiring: number
  checking: number
  off: number
}

export function countByokKeyHealth(
  keys: readonly ByokKeyHealthInput[],
  now: number = Date.now(),
): ByokHealthCounts {
  const counts: ByokHealthCounts = { working: 0, attention: 0, replaced: 0, expiring: 0, checking: 0, off: 0 }
  for (const key of keys) counts[byokKeyHealth(key, keys, now)] += 1
  return counts
}

/**
 * Keys the Settings page asks the user to act on: broken, expiring, unchecked, replaced, and a
 * second working copy of the same key. Mirrors admin keyStatus.ts `keysNeedingAction` so the
 * sidebar badge and the page banner give one number (round-3 review, 2026-11-19).
 */
export function countByokKeysNeedingAction(
  keys: readonly ByokKeyHealthInput[],
  now: number = Date.now(),
): number {
  const seen = new Set<string>()
  let n = 0
  const ordered = [...keys].sort((a, b) => (a.created_at ?? '').localeCompare(b.created_at ?? ''))
  for (const key of ordered) {
    const state = byokKeyHealth(key, keys, now)
    const id = key.key_hint ? `${key.provider_slug}:${key.key_hint}` : null
    const copy = id !== null && seen.has(id)
    if (id) seen.add(id)
    if (state === 'working') {
      if (copy) n += 1
    } else if (state !== 'off') {
      n += 1
    }
  }
  return n
}

/** The status a legacy single-key slot reports, from its stored test result. */
export function legacyKeyStatus(testStatus: string | null): string {
  if (testStatus === 'ok') return 'active'
  if (testStatus === 'error_quota') return 'quota_exhausted'
  if (testStatus === 'error_auth') return 'auth_failed'
  return 'pending_validation'
}
