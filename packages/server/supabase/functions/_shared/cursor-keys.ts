// SPDX-License-Identifier: MIT
// Copyright (c) 2024–2026 kensaurus LLC — Mushi Mushi
/**
 * FILE: packages/server/supabase/functions/_shared/cursor-keys.ts
 * PURPOSE: The order Mushi picks a Cursor key in, in one place: the cloud
 *          dispatch (agent-adapters.ts), review follow-ups, the merge queue
 *          and the Cursor health probe (integration-probes.ts) all read it, so
 *          the key the console tests is the key that pays.
 *
 *          Kept out of agent-adapters.ts on purpose: the probe imports it, and
 *          agent-adapters → cursor-cloud → integration-probes would be a cycle.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { log } from './logger.ts'
import { resolveLlmKey, resolveLlmKeys } from './byok.ts'
import { payerLabel } from './cursor-payer.ts'
import { canReach, loadCursorReach, noReachMessage, repoKey } from './cursor-repo-reach.ts'
import { capsOf, orderCursorKeys, storedUsage, type KeyCandidate } from './cursor-usage.ts'

const klog = log.child('cursor-keys')

/** Where a Cursor key came from: a `byok_keys` row, the app's Integrations field, or the self-host env. */
export type CursorKeySource = 'pool' | 'legacy' | 'env'

export interface CursorKeyPick {
  key: string
  /** `byok_keys.id` for a pool key; null for the Integrations key and env. */
  keyId: string | null
  source: CursorKeySource
  /** The pool row's label, when it has one. Never the key itself. */
  label?: string | null
}

export interface CursorKeyOptions {
  /**
   * Leave out the app's Integrations key (`project_settings.cursor_api_key_ref`).
   * Set when Cursor refused it (401/403): the dispatch goes again on the pool,
   * and the probe tests the key that dispatch then uses.
   */
  skipLegacy?: boolean
  /** 'probe': a key check, which the monthly budget does not cover. */
  purpose?: 'probe'
}

export async function resolveVaultRef(db: SupabaseClient, ref: string | null | undefined): Promise<string | null> {
  if (!ref) return null
  if (!ref.startsWith('vault://')) return ref.length > 0 ? ref : null
  const id = ref.slice('vault://'.length)
  const { data, error } = await db.rpc('vault_get_secret', { secret_id: id })
  if (error) return null
  return typeof data === 'string' && data.length > 0 ? data : null
}

/**
 * Cursor key, in ADR 0023's order: the app's own pool row (`byok_keys`,
 * provider 'cursor') → its legacy `project_settings.cursor_api_key_ref`
 * (vault ref, what the Integrations page writes) → the organization's shared
 * pool row → the universal keys of its organization's owners (ADR 0031) →
 * env `CURSOR_API_KEY` (self-host).
 *
 * Until 2026-10-20 any pool row, shared included, came first, so adding a
 * shared Cursor key moved every app with a legacy key onto it (mushi-mushi
 * started billing another account). The spend-down worker reads the same
 * order (`_shared/spend-down-db.ts`).
 */
export async function resolveCursorApiKey(db: SupabaseClient, projectId: string): Promise<string | null> {
  return (await resolveCursorApiKeyWithSource(db, projectId))?.key ?? null
}

/**
 * The same pick as resolveCursorApiKey, plus where it came from: the
 * `byok_keys` id for a pool key, 'legacy' for the Integrations key, 'env'
 * for the self-host fallback. Review follow-ups (ADR 0032) record the key id
 * and poll the run with the same key.
 */
export async function resolveCursorApiKeyWithSource(
  db: SupabaseClient,
  projectId: string,
  opts: CursorKeyOptions = {},
): Promise<CursorKeyPick | null> {
  const resolved = opts.purpose
    ? await resolveLlmKey(db, projectId, 'cursor', { purpose: opts.purpose })
    : await resolveLlmKey(db, projectId, 'cursor')
  const label = resolved?.label ?? null
  if (resolved?.source === 'byok' && resolved.key && !resolved.shared) {
    return { key: resolved.key, keyId: resolved.keyId ?? null, source: 'pool', label }
  }

  if (!opts.skipLegacy) {
    const { data } = await db
      .from('project_settings')
      .select('cursor_api_key_ref')
      .eq('project_id', projectId)
      .maybeSingle()
    const ref = (data as { cursor_api_key_ref?: string | null } | null)?.cursor_api_key_ref ?? null
    const fromRef = await resolveVaultRef(db, ref)
    if (fromRef) return { key: fromRef, keyId: null, source: 'legacy' }
  }

  if (!resolved?.key) return null
  return resolved.source === 'byok'
    ? { key: resolved.key, keyId: resolved.keyId ?? null, source: 'pool', label }
    : { key: resolved.key, keyId: null, source: 'env' }
}

async function exhaustedCursorKeyIds(db: SupabaseClient): Promise<Set<string>> {
  const { data, error } = await db
    .from('byok_keys')
    .select('id')
    .eq('provider_slug', 'cursor')
    .gt('exhausted_until', new Date().toISOString())
  // Before the column exists every key counts as available.
  if (error) return new Set()
  return new Set(((data ?? []) as Array<{ id: string }>).map((r) => r.id))
}

/**
 * The key for a new agent (ADR 0109): the pool's keys in the order their
 * accounts should pay (cursor-usage.ts orderCursorKeys: the owner's order,
 * then the account that resets first, then the most room; keys with no
 * reading after those with room; a key at its cap set aside), skipping keys
 * that are used up or, given the fix's repo, whose account cannot reach it
 * (cursor-repo-reach.ts: only a recorded "cannot reach" skips a key). Null
 * when every key with a known reach list is blocked from the repo: no agent
 * would get far, so none is started. The app's Integrations key (no pool row)
 * stays first, as before. Keys at the same place take turns (#1417).
 *
 * With "Take turns between these accounts" on, only the ticked accounts pay,
 * whatever their place and with or without a reading; null when none can.
 */
export async function cursorKeyForNewWork(
  db: SupabaseClient,
  projectId: string,
  opts: { repoUrl?: string | null; model?: string | null } & CursorKeyOptions = {},
): Promise<CursorKeyPick | null> {
  const { repoUrl, model, ...keyOpts } = opts
  // Also the app's kill switch and monthly budget (resolveLlmKey throws).
  const first = await resolveCursorApiKeyWithSource(db, projectId, keyOpts)
  const turns = first ? await cursorTurnKeyIds(db, projectId) : []
  if (!turns.length && !first?.keyId) return first
  const [exhausted, reach, pool] = await Promise.all([
    exhaustedCursorKeyIds(db),
    repoUrl ? loadCursorReach(db) : Promise.resolve(new Map()),
    resolveLlmKeys(db, projectId, 'cursor'),
  ])
  const blocked = (id: string) => canReach(reach.get(id) ?? null, repoUrl ?? null) === false
  if (turns.length) {
    const cands = (await loadKeyCandidates(db, pool.map((c) => c.keyId).filter((id): id is string => !!id && turns.includes(id)))).map((c) => ({ ...c, place: [0, 0] as [number, number] }))
    const { order } = orderCursorKeys(cands, model ?? null, new Date())
    const paid = new Map(cands.map((c) => [c.keyId, Date.parse(c.lastPaidAt ?? '') || 0]))
    // Equal accounts: an unmetered one takes its turn too. The sort is stable, so ties keep the order above.
    const id = order.filter((k) => !exhausted.has(k) && !blocked(k)).sort((a, b) => paid.get(a)! - paid.get(b)!)[0]
    const c = id ? pool.find((k) => k.keyId === id) : undefined
    return c ? { key: c.key, keyId: id, source: 'pool', label: c.label ?? null } : null
  }
  if (!first?.keyId) return first
  const ids = [...new Set([first.keyId, ...pool.map((c) => c.keyId).filter((id): id is string => !!id)])]
  const { order, setAside } = orderCursorKeys(await loadKeyCandidates(db, ids), model ?? null, new Date())
  const pick = order.find((id) => !exhausted.has(id) && !blocked(id) && !setAside.has(id))
  if (pick === first.keyId) return first
  const next = pick ? pool.find((c) => c.keyId === pick) : undefined
  if (next) {
    if (exhausted.has(first.keyId) || blocked(first.keyId) || setAside.has(first.keyId)) {
      klog.info('Cursor key skipped for a new agent; using the next key', { skipped: first.keyId, next: next.keyId, why: setAside.get(first.keyId) ?? (blocked(first.keyId) ? 'cannot reach the repo' : 'used up') })
    } else {
      klog.info('Cursor key chosen by usage', { first: first.keyId, next: next.keyId })
    }
    return { key: next.key, keyId: next.keyId ?? null, source: 'pool', label: next.label ?? null }
  }
  // Every key that reaches the repo is used up: try the first that reaches anyway; Cursor answers for itself.
  // Never a key whose account the meter shows at its cap (ADR 0109): past it, a plan with on-demand on bills.
  if (!blocked(first.keyId) && !setAside.has(first.keyId)) return first
  const reaching = pool.find((c) => c.keyId && !blocked(c.keyId) && !setAside.has(c.keyId))
  return reaching ? { key: reaching.key, keyId: reaching.keyId ?? null, source: 'pool', label: reaching.label ?? null } : null
}

/**
 * The accounts that take turns on this app's fixes; empty = off. Throws when
 * it cannot be read: guessing "off" could bill an account nobody ticked.
 */
export async function cursorTurnKeyIds(db: SupabaseClient, projectId: string): Promise<string[]> {
  const { data, error } = await db.from('project_settings').select('cursor_turn_key_ids').eq('project_id', projectId).maybeSingle()
  if (error) {
    // Before migration 20261212400000 nobody can have turned it on.
    if (/42703|PGRST204/.test(error.code ?? '')) return []
    throw new Error(`Mushi Mushi could not read which Cursor accounts take turns: ${error.message}`)
  }
  const ids = (data as { cursor_turn_key_ids?: unknown } | null)?.cursor_turn_key_ids
  return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : []
}

/**
 * Before a Cursor fix starts (fix-worker, ahead of the fix attempt): why no
 * Cursor key can take it, or null when one can. Only a recorded "cannot
 * reach" blocks; a key never checked is tried.
 */
export async function cursorReachBlock(db: SupabaseClient, projectId: string, repoUrl: string): Promise<string | null> {
  const first = await resolveCursorApiKeyWithSource(db, projectId).catch(() => null)
  if (!first?.keyId) return null
  // Accounts that take turns: the dispatch decides, with the fix's model, and says why.
  if ((await cursorTurnKeyIds(db, projectId).catch(() => [])).length) return null
  const picked = await cursorKeyForNewWork(db, projectId, { repoUrl }).catch(() => first)
  return picked ? null : noReachMessage(repoKey(repoUrl) ?? repoUrl)
}

/**
 * Cursor refused the key itself (HTTP 401 or 403). For the app's Integrations
 * key this means the key is dead or revoked: the dispatch goes again on the
 * pool (skipLegacy) instead of failing every fix. Duck-typed on `status` so
 * this file does not import cursor-cloud.ts (which imports the probe).
 */
export function isCursorKeyRefused(err: unknown): boolean {
  const status = (err as { status?: unknown } | null)?.status
  return (err as { name?: unknown } | null)?.name === 'CursorApiError' && (status === 401 || status === 403)
}

/**
 * One Cursor call on the key `pick` gives. When Cursor refuses the app's
 * Integrations key (401/403), the call goes once more on the key `pick` gives
 * without it: the rule the cloud dispatch follows (agent-adapters.ts), for
 * every other path that starts or reads a Cursor agent (review follow-ups,
 * marketplace plugin dispatch). Null when `pick` has no key at all.
 */
export async function onCursorKey<T>(
  pick: (opts: { skipLegacy: boolean }) => Promise<CursorKeyPick | null>,
  call: (key: CursorKeyPick) => Promise<T>,
): Promise<{ value: T; key: CursorKeyPick; legacyRefused: boolean } | null> {
  const first = await pick({ skipLegacy: false })
  if (!first?.key) return null
  try {
    return { value: await call(first), key: first, legacyRefused: false }
  } catch (err) {
    if (first.source !== 'legacy' || !isCursorKeyRefused(err)) throw err
    const next = await pick({ skipLegacy: true })
    if (!next?.key || next.source === 'legacy') throw err
    klog.warn("Cursor refused the app's Integrations key; using the next key", { status: (err as { status?: number }).status, next: next.keyId })
    return { value: await call(next), key: next, legacyRefused: true }
  }
}

/** A short, secret-free name for the key a dispatch or probe used. */
export function describeCursorKey(pick: Pick<CursorKeyPick, 'source' | 'label' | 'keyId'>): string {
  if (pick.source === 'legacy') return "the app's Cursor key from Integrations"
  if (pick.source === 'env') return 'the server Cursor key (CURSOR_API_KEY)'
  return pick.label ? `the Cursor key "${payerLabel(pick.label)}"` : 'a Cursor key from Settings → AI keys'
}

/**
 * Each key's place in the owner's order and its last reading: the app's own
 * keys (tier 0) before its organization's (1) and universal keys (2), then
 * each key's priority. Keys the read cannot see keep their order at the end.
 */
async function loadKeyCandidates(db: SupabaseClient, keyIds: readonly string[]): Promise<KeyCandidate[]> {
  if (!keyIds.length) return []
  const read = (cols: string) => db.from('byok_keys').select(cols).in('id', [...keyIds])
  let res = await read('id, priority, project_id, organization_id, last_used_at, usage_reading, usage_cap_first, usage_cap_other')
  if (res.error && /usage_|42703|PGRST204/.test(`${res.error.code ?? ''} ${res.error.message ?? ''}`)) res = await read('id, priority, project_id, organization_id, last_used_at')
  const rows = new Map(((res.error ? [] : (res.data ?? [])) as unknown as Array<{ id: string; priority?: number | null; project_id?: string | null; organization_id?: string | null; last_used_at?: string | null; usage_reading?: unknown; usage_cap_first?: unknown; usage_cap_other?: unknown }>).map((r) => [r.id, r]))
  return keyIds.map((id, i) => {
    const r = rows.get(id)
    if (!r) return { keyId: id, place: [9, i] as [number, number], usage: null }
    const tier = r.project_id ? 0 : r.organization_id ? 1 : 2
    return { keyId: id, place: [tier, typeof r.priority === 'number' ? r.priority : 100 + i] as [number, number], usage: storedUsage(r.usage_reading), caps: capsOf(r), lastPaidAt: r.last_used_at ?? null }
  })
}

/**
 * Cursor accepted a run on this key: stamp it, so the next pick at the same
 * place goes to another account. Best effort: a failed stamp costs a turn,
 * never the fix. Fixes started in the same second can still read the same
 * stamp and land on one account.
 */
export async function markCursorKeyPaid(db: SupabaseClient, keyId: string | null): Promise<void> {
  if (!keyId) return
  try {
    const { error } = await db.from('byok_keys').update({ last_used_at: new Date().toISOString() }).eq('id', keyId)
    if (error) klog.warn('Cursor key turn not recorded', { keyId, err: error.message })
  } catch (err) {
    klog.warn('Cursor key turn not recorded', { keyId, err: err instanceof Error ? err.message : String(err) })
  }
}
