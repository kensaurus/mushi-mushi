/**
 * FILE: packages/server/supabase/functions/_shared/security-check/drift-owner.ts
 * PURPOSE: Whose is a live-only object on a Supabase project several apps share
 *          (ADR 0095 amendment 2026-12-05, after hotfix #1387). Pure.
 *
 *          A drift finding offers to remove an object only when it is positively
 *          this app's. Fail closed everywhere:
 *            - excluded:  another app on the same project declares it in its
 *                         repo's migrations. It is that app's: left out of this
 *                         app's finding entirely.
 *            - owned:     every other app's migrations were read, none declares
 *                         it, and its name (a function's, or a policy's table)
 *                         starts with this app's own prefix and with no other
 *                         app's prefix. Offered for keep or remove.
 *            - unclaimed: everything else (objects of tools or apps that are not
 *                         in Mushi, shared helpers, names without a prefix, or any
 *                         object when another app's repo could not be read).
 *                         Listed read-only; never in the draft.
 *
 *          "Its own prefix" is the leading `word_` or `word_word_` that most of the
 *          app's own declared functions and policy tables carry (at least 3 names,
 *          60% of them). No dominant prefix: nothing is owned.
 */

import type { Declared, LiveDefinerName, LivePolicyName } from './drift.ts'
import { liveOnly } from './drift.ts'

export type DriftOwner = 'owned' | 'unclaimed' | 'excluded'

const MIN_NAMES = 3
const MIN_SHARE = 0.6

/** The names a prefix is read from: declared function names and the tables declared policies are on. */
export function declaredNames(d: Declared): string[] {
  const tables = [...d.policies].map((k) => k.split('.')[0] ?? '').filter(Boolean)
  return [...new Set([...d.functions, ...tables])]
}

/** The dominant `word_` / `word_word_` prefix of these names, or null. Longest wins when both qualify. */
export function namePrefix(names: readonly string[]): string | null {
  const distinct = [...new Set(names.map((n) => n.toLowerCase()))]
  if (distinct.length < MIN_NAMES) return null
  const counts = new Map<string, number>()
  for (const n of distinct) {
    const parts = n.split('_')
    const seen = new Set<string>()
    for (const k of [1, 2]) {
      if (parts.length <= k) continue
      const p = `${parts.slice(0, k).join('_')}_`
      if (p.length < 3 || seen.has(p)) continue
      seen.add(p)
      counts.set(p, (counts.get(p) ?? 0) + 1)
    }
  }
  let best: string | null = null
  for (const [p, c] of counts) {
    if (c < MIN_NAMES || c / distinct.length < MIN_SHARE) continue
    if (!best || p.length > best.length) best = p
  }
  return best
}

/** The name a prefix is tested on: a function's own name, a policy's table. */
function subject(o: { kind: 'policy'; p: LivePolicyName } | { kind: 'function'; f: LiveDefinerName }): string {
  return (o.kind === 'policy' ? o.p.table : o.f.name).toLowerCase()
}

export interface Sibling {
  name: string
  /** Its repo's declared objects, or null when it could not be read (then nothing is owned). */
  declared: Declared | null
}

export interface DriftOwnership {
  owned: { policies: LivePolicyName[]; definers: LiveDefinerName[] }
  unclaimed: { policies: LivePolicyName[]; definers: LiveDefinerName[] }
  excludedCount: number
  /** This app's prefix, or null. */
  prefix: string | null
  /** Why nothing could be owned, in plain words; null when ownership was decided per object. */
  failClosed: string | null
}

/**
 * Split this app's live-only objects by owner. `own` is this app's declared set,
 * `siblings` every other app connected to the same Supabase project.
 */
export function attributeDrift(
  only: { policies: readonly LivePolicyName[]; definers: readonly LiveDefinerName[] },
  own: Declared,
  siblings: readonly Sibling[],
): DriftOwnership {
  const out: DriftOwnership = { owned: { policies: [], definers: [] }, unclaimed: { policies: [], definers: [] }, excludedCount: 0, prefix: null, failClosed: null }
  // Another app declares it: that app's. Read only from the siblings whose repos were read.
  const readable = siblings.filter((s): s is Sibling & { declared: Declared } => s.declared !== null)
  const notTheirs = (p: LivePolicyName | null, f: LiveDefinerName | null) =>
    readable.every((s) => {
      const left = liveOnly({ policies: p ? [p] : [], definers: f ? [f] : [] }, s.declared)
      return left.policies.length + left.definers.length === 1
    })
  const prefix = namePrefix(declaredNames(own))
  out.prefix = prefix
  const otherPrefixes = readable.map((s) => namePrefix(declaredNames(s.declared))).filter((p): p is string => Boolean(p))
  const unread = siblings.filter((s) => s.declared === null).map((s) => s.name)
  if (unread.length) out.failClosed = `Mushi Mushi could not read the migrations of ${unread.join(', ')}, which use${unread.length === 1 ? 's' : ''} this database too.`
  else if (!prefix) out.failClosed = "This app's own migrations have no common name prefix, so Mushi Mushi cannot tell its objects from the others'."
  else if (otherPrefixes.some((q) => q.startsWith(prefix) || prefix.startsWith(q))) out.failClosed = `Another app on this database uses the same name prefix (${prefix}).`
  const mine = (name: string) => !out.failClosed && prefix !== null && name.startsWith(prefix) && !otherPrefixes.some((q) => name.startsWith(q))
  for (const p of only.policies) {
    if (!notTheirs(p, null)) out.excludedCount++
    else (mine(subject({ kind: 'policy', p })) ? out.owned.policies : out.unclaimed.policies).push(p)
  }
  for (const f of only.definers) {
    if (!notTheirs(null, f)) out.excludedCount++
    else (mine(subject({ kind: 'function', f })) ? out.owned.definers : out.unclaimed.definers).push(f)
  }
  return out
}

// ── v2 (release flag drift_attribution_v2, ADR 0095 amendment 2026-12-07) ──────────────────
// v1 above lets only this app's own prefix claim an object, so an object another
// connected app plainly made (its prefix, a table its migrations create) showed as
// "unclaimed" on every app that shares the database, and every app listed the same
// hundreds of objects no connected app made. v2 gives each object one place:
//   1. an app's migrations declare it                      -> that app
//   2. a policy on a table exactly one app's migrations create -> that app
//   3. its name starts with exactly one app's prefix        -> that app
//      (a function's name, a policy's table, or for storage.objects the policy's own name)
//   4. otherwise                                            -> outside: no connected app made it
// Two apps matching, or a sibling whose repo could not be read, never makes an object
// this app's or "outside": it stays unclaimed (listed read-only), as in v1.

export interface DriftOwnershipV2 {
  owned: { policies: LivePolicyName[]; definers: LiveDefinerName[] }
  /** Objects another connected app made, counted by that app's name. Never listed here. */
  otherApps: Record<string, number>
  /** Made by no connected app: shown once, on the database's holder app (run.ts). */
  outside: { policies: LivePolicyName[]; definers: LiveDefinerName[] }
  /** Could not be told apart (two apps match, or an unread repo): listed read-only, never drafted. */
  unclaimed: { policies: LivePolicyName[]; definers: LiveDefinerName[] }
  prefix: string | null
  /** Why some objects could not be placed, in plain words; null when every object was. */
  failClosed: string | null
}

interface AppClaim {
  name: string
  self: boolean
  declared: Declared
  prefix: string | null
}

/** The name a prefix is tested on in v2: a storage policy's own name (storage.objects is shared by every app). */
function subjectV2(o: { kind: 'policy'; p: LivePolicyName } | { kind: 'function'; f: LiveDefinerName }): string {
  if (o.kind === 'policy' && o.p.schema === 'storage' && o.p.table === 'objects') return o.p.name.toLowerCase()
  return subject(o)
}

export function attributeDriftV2(
  only: { policies: readonly LivePolicyName[]; definers: readonly LiveDefinerName[] },
  own: Declared,
  siblings: readonly Sibling[],
): DriftOwnershipV2 {
  const out: DriftOwnershipV2 = {
    owned: { policies: [], definers: [] },
    otherApps: {},
    outside: { policies: [], definers: [] },
    unclaimed: { policies: [], definers: [] },
    prefix: null,
    failClosed: null,
  }
  const readable = siblings.filter((s): s is Sibling & { declared: Declared } => s.declared !== null)
  const unread = siblings.filter((s) => s.declared === null).map((s) => s.name)
  const apps: AppClaim[] = [
    { name: '', self: true, declared: own, prefix: namePrefix(declaredNames(own)) },
    ...readable.map((s) => ({ name: s.name, self: false, declared: s.declared, prefix: namePrefix(declaredNames(s.declared)) })),
  ]
  out.prefix = apps[0]!.prefix
  if (unread.length) out.failClosed = `Mushi Mushi could not read the migrations of ${unread.join(', ')}, which use${unread.length === 1 ? 's' : ''} this database too.`
  const declares = (a: AppClaim, p: LivePolicyName | null, f: LiveDefinerName | null) => {
    const left = liveOnly({ policies: p ? [p] : [], definers: f ? [f] : [] }, a.declared)
    return left.policies.length + left.definers.length === 0
  }
  const place = (o: { kind: 'policy'; p: LivePolicyName } | { kind: 'function'; f: LiveDefinerName }): AppClaim | 'outside' | 'unclaimed' => {
    const p = o.kind === 'policy' ? o.p : null
    const f = o.kind === 'function' ? o.f : null
    // 1. Declared by another app (this app's own declarations are not live-only).
    const byDecl = apps.filter((a) => !a.self && declares(a, p, f))
    if (byDecl.length) return byDecl[0]!
    // 2. A policy on a table exactly one app creates.
    if (p && p.schema === 'public') {
      const makers = apps.filter((a) => a.declared.tables?.has(p.table.toLowerCase()))
      if (makers.length === 1 && (makers[0]!.self ? !unread.length : true)) return makers[0]!
      if (makers.length > 1) return 'unclaimed'
    }
    // 3. Exactly one app's prefix.
    const name = subjectV2(o)
    const byPrefix = apps.filter((a) => a.prefix !== null && name.startsWith(a.prefix))
    if (byPrefix.length === 1) return byPrefix[0]!.self && unread.length ? 'unclaimed' : byPrefix[0]!
    if (byPrefix.length > 1) return 'unclaimed'
    // 4. No connected app made it; only certain when every app's repo was read.
    return unread.length ? 'unclaimed' : 'outside'
  }
  const put = (where: AppClaim | 'outside' | 'unclaimed', o: { kind: 'policy'; p: LivePolicyName } | { kind: 'function'; f: LiveDefinerName }) => {
    const bucket = where === 'outside' ? out.outside : where === 'unclaimed' ? out.unclaimed : where.self ? out.owned : null
    if (bucket) {
      if (o.kind === 'policy') bucket.policies.push(o.p)
      else bucket.definers.push(o.f)
      return
    }
    const other = where as AppClaim
    out.otherApps[other.name] = (out.otherApps[other.name] ?? 0) + 1
  }
  for (const p of only.policies) put(place({ kind: 'policy', p }), { kind: 'policy', p })
  for (const f of only.definers) put(place({ kind: 'function', f }), { kind: 'function', f })
  if (!out.failClosed && out.unclaimed.policies.length + out.unclaimed.definers.length > 0) {
    out.failClosed = 'Some objects match more than one app on this database, so Mushi Mushi cannot tell whose they are.'
  }
  return out
}

/** Outside objects grouped by their leading `word_` (or the whole name when it has none), largest first. */
export function outsideGroups(names: readonly string[]): Array<{ prefix: string; count: number }> {
  const counts = new Map<string, number>()
  for (const n of names) {
    const key = n.includes('_') ? `${n.split('_')[0]}_` : n
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  return [...counts].map(([prefix, count]) => ({ prefix, count })).sort((a, b) => b.count - a.count || a.prefix.localeCompare(b.prefix))
}
