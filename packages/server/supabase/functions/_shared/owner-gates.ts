/**
 * FILE: packages/server/supabase/functions/_shared/owner-gates.ts
 * PURPOSE: Home's Needs you leads with the signed-in person's own gates, with counts (review r7
 *          S5; also r5 R5-1 and r6 R6-5; the lead, on the owner's delegation, 2026-12-11):
 *
 *            gate_authenticator  no authenticator app (or passkey) that counts yet: without one a
 *                                person cannot say a held fix is fine or merge a batch (R4-2).
 *                                Not set up → add it; added but in its 24 h cool-off → when it
 *                                starts to count (`countsFrom`, the console words it in local time).
 *
 *          The other gates are the console's (apps/admin/src/lib/homeOwnerGates.ts): the fixes
 *          shipped past a hold come from GET …/held-fixes?view=counts (api-more; the same
 *          loadHeldShips counts as Fixes › Shipped past a hold, whose risk classifier does not fit
 *          api-ext's upload budget), and Mushi Mushi's own decisions are generated into the
 *          console at build time.
 *
 *          Only members who can act see it (owners, admins, members; never viewers or guests).
 *          A read that failed leaves its row out and is named in Home's `partial` ('factors'):
 *          an unread state never shows as nothing waiting (review r7 S1).
 */

import type { PersonFactor } from './person-proof-db.ts'
import { FACTOR_COOL_OFF_MS } from './person-proof.ts'

interface OwnerGateItem {
  id: 'gate_authenticator'
  text: string
  action: { label: string; to: string }
  /** gate_authenticator: 'none' (not set up) or 'waiting' (added, not counting yet). */
  state?: 'none' | 'waiting'
  /** gate_authenticator 'waiting': when the first one starts to count (ISO); null when no email went out yet. */
  countsFrom?: string | null
}

const SECURITY_SETTINGS_PATH = '/settings?tab=security'

/** When a factor that does not count yet starts to count; null when nobody was alerted yet. */
function countsFromOf(f: PersonFactor): number | null {
  if (f.counts || f.confirmedAt || !f.alertedAt) return null
  const at = Date.parse(f.alertedAt)
  return Number.isFinite(at) ? at + FACTOR_COOL_OFF_MS : null
}

/**
 * The authenticator row: none when one counts already; null `factors` is a failed read (no row).
 * A new one never alerted has no start time yet: opening Settings › Security sends the email.
 */
export function authenticatorGate(factors: readonly PersonFactor[]): OwnerGateItem | null {
  if (factors.some((f) => f.counts)) return null
  if (factors.length === 0) {
    return {
      id: 'gate_authenticator',
      state: 'none',
      text: 'Add your authenticator app. Without it you cannot say a held fix is fine or merge a batch.',
      action: { label: 'Add it', to: SECURITY_SETTINGS_PATH },
    }
  }
  const starts = factors.map(countsFromOf).filter((t): t is number => t != null)
  const first = starts.length ? Math.min(...starts) : null
  return {
    id: 'gate_authenticator',
    state: 'waiting',
    countsFrom: first == null ? null : new Date(first).toISOString(),
    text: first == null
      ? 'Your new authenticator app does not count yet. It counts 24 hours after Mushi Mushi emails you about it.'
      : `Your new authenticator app counts from ${new Date(first).toISOString().slice(0, 16).replace('T', ' ')} UTC. Confirm it from the email to use it now.`,
    action: { label: 'Open Security', to: SECURITY_SETTINGS_PATH },
  }
}
