/**
 * FILE: apps/admin/src/components/settings/keyStatus.ts
 * PURPOSE: One plain-English status for every saved AI or service key, in the
 *          ConnectionStatus language (Working / Needs attention / Expires in
 *          N days / Not connected / Not checked yet), plus the one thing to
 *          do about it. Pure, so the page banner, the tab badge and each row
 *          read the same answer from the same key list and can't disagree.
 *
 *   ok, in use                       → working   "Verified 2h ago"
 *   provider rejected it (auth)      → attention "The provider rejected this key — replace it"
 *   out of quota, still cooling down → attention "Out of quota — add another key or wait until 3:40 PM"
 *   provider unreachable on the test → attention "Couldn't reach … test again"
 *   saved, never tested              → checking  "Not checked yet"
 *   turned off by the owner          → not_connected "Turned off"
 *   expired                          → attention "Expired on … — replace it"
 *   expires within 7 days            → expiring  "Expires in N days"
 *   old single key next to a working
 *   pooled key of the same provider  → attention "Old key, replaced by your newer one — remove it"
 *   rejected or expired, while another
 *   key of the provider works        → attention, action Remove (it was already replaced)
 *
 * The server counts keys with the same rules (_shared/byok-key-health.ts);
 * packages/server/src/__tests__/byok-key-health-parity.test.ts runs both on the
 * same fixtures. Change both together.
 */

import { EXPIRY_WARNING_DAYS, type ConnectionState } from '../ui/ConnectionStatus'
import { relativeTime } from '../../lib/setupGuideSteps'
import { isRuntimeEligiblePoolKey, type PoolKey, type PoolKeyStatus, type PoolTestStatus } from './byokPool'

/** A key from the old one-key-per-provider columns, as GET /v1/admin/byok/keys lists it. */
export interface LegacyKey {
  id: string
  provider_slug: string
  label: string
  status: PoolKeyStatus
  test_status: PoolTestStatus | null
  cooldown_until: null
  key_hint: string | null
  base_url: string | null
  last_tested_at: string | null
  last_used_at: string | null
  created_at: string | null
  legacy: true
}

export type ManagedKey = PoolKey | LegacyKey

export function isLegacyKey(key: ManagedKey): key is LegacyKey {
  return 'legacy' in key && key.legacy === true
}

/** What the row's main button does. */
type KeyAction = 'replace' | 'remove' | 'test' | 'enable' | 'add_backup' | null

export interface KeyStatusView {
  state: ConnectionState
  /** Overrides the default ConnectionStatus label when the state needs a sharper word. */
  label?: string
  detail: string
  action: KeyAction
  /** Set on an expiring key so the chip can say "Expires in N days". */
  expiresAt?: string | null
}

const DAY_MS = 24 * 60 * 60 * 1000

function formatClock(iso: string): string {
  return new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
}

/** A time today ("11:37 AM"), or the date when it is later ("Nov 19, 2026"). */
function formatUntil(iso: string, now: number): string {
  return new Date(iso).toDateString() === new Date(now).toDateString() ? formatClock(iso) : formatDay(iso)
}

function formatDay(iso: string): string {
  return new Date(iso).toLocaleDateString([], { year: 'numeric', month: 'short', day: 'numeric' })
}

/** A pooled key of this provider is the one the runtime will actually use. */
export function hasWorkingPoolKey(keys: readonly PoolKey[], provider: string, now = Date.now()): boolean {
  return keys.some((k) => k.provider_slug === provider && isRuntimeEligiblePoolKey(k, now))
}

/** Another key of the same provider works, so this one has been replaced. */
function replacedByAnother(key: ManagedKey, pool: readonly PoolKey[], now: number): boolean {
  return pool.some(
    (k) =>
      k.id !== key.id &&
      k.provider_slug === key.provider_slug &&
      isRuntimeEligiblePoolKey(k, now) &&
      !(k.expires_at && Date.parse(k.expires_at) <= now),
  )
}

export function keyStatusView(
  key: ManagedKey,
  context: {
    pool: readonly PoolKey[]
    now?: number
    providerName?: string
    /**
     * Whether this app made a call on its own keys for the provider in the
     * last 30 days. False scopes "last used" to another app: a shared key
     * used 12h ago elsewhere sat beside "No AI calls from this app in the
     * last 30 days" (round-3 review 2026-11-19). Undefined when unknown.
     */
    usedHere?: boolean
  },
): KeyStatusView {
  const now = context.now ?? Date.now()
  const provider = context.providerName ?? 'the provider'

  // A key someone turned off is a choice, not a problem: it never asks for
  // attention, even once it expires (console journeys 2026-10-27).
  if (key.status === 'disabled') {
    return {
      state: 'not_connected',
      label: 'Turned off',
      // Neutral on purpose: the viewer may not be the one who turned it off, and may not own it
      // (owner, 2026-12-01: "You turned this key off" sat beside "Another owner's key").
      detail: "This key is turned off, so Mushi Mushi won't use it.",
      action: key.test_status === 'ok' ? 'enable' : 'test',
    }
  }

  if (isLegacyKey(key) && hasWorkingPoolKey(context.pool, key.provider_slug, now)) {
    return {
      state: 'attention',
      label: 'Old key',
      detail: 'Old key, replaced by your newer one — remove it.',
      action: 'remove',
    }
  }

  const expiresAt = isLegacyKey(key) ? null : (key.expires_at ?? null)
  const expiresMs = expiresAt ? Date.parse(expiresAt) : NaN
  if (Number.isFinite(expiresMs) && expiresMs <= now) {
    return replacedByAnother(key, context.pool, now)
      ? {
          state: 'attention',
          label: 'Expired',
          detail: `Expired on ${formatDay(expiresAt!)}. Another key is working, so remove this one.`,
          action: 'remove',
        }
      : {
          state: 'attention',
          label: 'Expired',
          detail: `Expired on ${formatDay(expiresAt!)} — replace it with a new key.`,
          action: 'replace',
        }
  }

  if (key.test_status === 'error_auth' || key.status === 'auth_failed') {
    return replacedByAnother(key, context.pool, now)
      ? {
          state: 'attention',
          detail: 'The provider rejected this key. Another key is working, so remove this one.',
          action: 'remove',
        }
      : {
          state: 'attention',
          detail: 'The provider rejected this key — replace it.',
          action: 'replace',
        }
  }

  if (key.test_status === 'error_quota' || key.status === 'quota_exhausted') {
    const cooling = key.cooldown_until && Date.parse(key.cooldown_until) > now
    if (cooling || isLegacyKey(key) || !isRuntimeEligiblePoolKey(key, now)) {
      return {
        state: 'attention',
        label: 'Out of quota',
        detail: cooling
          ? `Out of quota — add another key or wait until ${formatClock(key.cooldown_until!)}.`
          : 'Out of quota — add another key or wait until your provider resets it.',
        action: 'add_backup',
      }
    }
    // Cooldown over: the runtime is trying it again, like every working key.
  }

  const exhaustedUntil = 'exhausted_until' in key ? key.exhausted_until : null
  if (exhaustedUntil && Date.parse(exhaustedUntil) > now) {
    // "Your next key" only when one can take over: on, checked, and not used
    // up itself. With none, say that new work waits (2026-10-31: the only
    // other Cursor key was turned off, and the row promised a next key).
    const backup = context.pool.some(
      (k) =>
        k.id !== key.id &&
        k.provider_slug === key.provider_slug &&
        isRuntimeEligiblePoolKey(k, now) &&
        !(k.exhausted_until && Date.parse(k.exhausted_until) > now),
    )
    const until = formatUntil(exhaustedUntil, now)
    return {
      state: 'attention',
      label: 'Used up',
      detail: backup
        ? `The account reached its plan's usage limit. New agents use your next key until ${until}; agents it already started keep running.`
        : `The account reached its plan's usage limit and no other ${provider} key is on, so new agents wait until ${until}. Agents already running keep going. Add a backup key to keep fixing now.`,
      action: 'add_backup',
    }
  }

  if (key.test_status === 'error_network') {
    return {
      state: 'attention',
      detail: `Mushi Mushi couldn't reach ${provider} to check this key. Test it again in a minute.`,
      action: 'test',
    }
  }

  if (key.test_status !== 'ok' && key.test_status !== 'error_quota') {
    return {
      state: 'checking',
      detail: "Mushi Mushi hasn't confirmed this key works yet. Test it.",
      action: 'test',
    }
  }

  if (Number.isFinite(expiresMs) && expiresMs - now <= EXPIRY_WARNING_DAYS * DAY_MS) {
    return {
      state: 'expiring',
      detail: `Works until ${formatDay(expiresAt!)}. Create a new key before then and add it here.`,
      action: 'replace',
      expiresAt,
    }
  }

  const verified = relativeTime(key.last_tested_at, now)
  const used = relativeTime(key.last_used_at, now)
  return {
    state: 'working',
    detail: [verified ? `Verified ${verified}` : 'Verified', used ? `last used ${used}${context.usedHere === false ? ' by another app' : ''}` : null]
      .filter(Boolean)
      .join(' · '),
    action: null,
  }
}

/**
 * A broken or old key another working key already replaced: tidy-up, not a
 * failure. Its row draws a grey ⊘ "Replaced" (the banner never counts it),
 * so the page has as many red marks as "N keys need your attention".
 */
export function isReplacedKeyView(view: Pick<KeyStatusView, 'state' | 'action'>): boolean {
  return view.state === 'attention' && view.action === 'remove'
}

export interface KeySummary {
  working: number
  /** Keys that stop something working. A replaced key is counted in `replaced` instead. */
  attention: number
  /** Broken or old keys another working key already replaced: tidy-up, never a banner. */
  replaced: number
  expiring: number
  checking: number
  off: number
  /**
   * Working keys that are a second copy of another saved key
   * (duplicateKeyCopies): the row says "Same key twice", so the count does too.
   */
  duplicate: number
  total: number
}

/**
 * Every key whose row asks you to do something: fix, replace, test, or tidy
 * up (a replaced key, a second copy). The tab badge and the banner title read
 * this, so "AI keys 3" matches the three rows that each carry an action
 * (round-3 review 2026-11-19: the badge said 1 beside Replaced, Used up and
 * Same key twice).
 */
export function keysNeedingAction(summary: KeySummary): number {
  return summary.attention + summary.expiring + summary.checking + summary.replaced + summary.duplicate
}

/** Replaced keys and second copies: tidy-up that breaks nothing. */
export function keysToTidy(summary: KeySummary): number {
  return summary.replaced + summary.duplicate
}

/** Counts across every saved key, for the page banner and the tab badge. */
export function summarizeKeys(
  pool: readonly PoolKey[],
  legacy: readonly LegacyKey[],
  now = Date.now(),
): KeySummary {
  const summary: KeySummary = {
    working: 0,
    attention: 0,
    replaced: 0,
    expiring: 0,
    checking: 0,
    off: 0,
    duplicate: 0,
    total: 0,
  }
  const copies = duplicateKeyCopies([...pool, ...legacy])
  for (const key of [...pool, ...legacy]) {
    const { state, action } = keyStatusView(key, { pool, now })
    summary.total += 1
    // A second copy that works is still one to remove. A broken copy is
    // counted by its own state below, and a turned-off copy is a choice that
    // never asks for anything (as a turned-off key never does).
    if (copies.has(key.id) && state === 'working') summary.duplicate += 1
    else if (state === 'working') summary.working += 1
    // "Remove it, another key is working": nothing is broken, so the page
    // banner and tab badge stay quiet; the row still offers Remove.
    else if (state === 'attention' && action === 'remove') summary.replaced += 1
    else if (state === 'attention') summary.attention += 1
    else if (state === 'expiring') summary.expiring += 1
    else if (state === 'checking') summary.checking += 1
    else summary.off += 1
  }
  return summary
}

/**
 * The provider-level status shown on a provider row: the best key decides
 * whether the provider works, and any problem key is still called out.
 */
export function providerStatusView(
  provider: string,
  pool: readonly PoolKey[],
  legacy: readonly LegacyKey[],
  options: { now?: number; providerName?: string; emptyDetail: string; usedHere?: boolean },
): KeyStatusView {
  const now = options.now ?? Date.now()
  const keys: ManagedKey[] = [
    ...pool.filter((k) => k.provider_slug === provider),
    ...legacy.filter((k) => k.provider_slug === provider),
  ]
  if (keys.length === 0) {
    return { state: 'not_connected', detail: options.emptyDetail, action: null }
  }
  const views = keys.map((k) =>
    keyStatusView(k, { pool, now, providerName: options.providerName, usedHere: options.usedHere }),
  )
  // Keys another working key already replaced are tidy-up, not a problem:
  // the provider reads Working, as the page banner and badge do.
  const problems = views.filter((v) => v.state === 'attention' && v.action !== 'remove').length
  const replaced = views.filter((v) => v.state === 'attention' && v.action === 'remove').length
  const working = views.find((v) => v.state === 'working')
  if (working) {
    if (problems > 0) {
      // The provider works, so it is a warning (amber), not a red failure;
      // the problem key's own row stays red (round-2 review 2026-11-18).
      const backup = views.some((v) => v.state === 'attention' && v.action === 'add_backup')
      return {
        state: 'expiring',
        label: problems === 1 ? '1 key to fix' : `${problems} keys to fix`,
        detail: `Working, but ${problems === 1 ? 'one key needs' : `${problems} keys need`} your attention below.`,
        action: backup ? 'add_backup' : null,
      }
    }
    const expiring = views.find((v) => v.state === 'expiring')
    if (expiring) return expiring
    return replaced > 0
      ? { ...working, detail: `${working.detail} · ${replaced === 1 ? '1 old key' : `${replaced} old keys`} to remove below` }
      : working
  }
  const order: ConnectionState[] = ['attention', 'expiring', 'checking', 'not_connected']
  for (const state of order) {
    const hit = views.find((v) => v.state === state)
    if (hit) return hit
  }
  return views[0]!
}

/**
 * The same secret saved twice for a provider (same hint, which is the key's
 * first and last characters), e.g. once for this organization and again for
 * "All my apps": the later copy maps to the first one, so its row can say
 * so instead of listing the key twice as if it were two (round-2 review
 * 2026-11-18). Rows without a hint never match.
 */
export function duplicateKeyCopies(keys: readonly ManagedKey[]): Map<string, ManagedKey> {
  const firstByHint = new Map<string, ManagedKey>()
  const copies = new Map<string, ManagedKey>()
  const ordered = [...keys].sort((a, b) => (a.created_at ?? '').localeCompare(b.created_at ?? ''))
  for (const k of ordered) {
    if (!k.key_hint) continue
    const id = `${k.provider_slug}:${k.key_hint}`
    const first = firstByHint.get(id)
    if (first) copies.set(k.id, first)
    else firstByHint.set(id, k)
  }
  return copies
}
