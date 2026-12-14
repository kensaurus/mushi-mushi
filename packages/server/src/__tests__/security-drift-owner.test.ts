/**
 * Whose is a live-only object on a Supabase project several apps share
 * (drift-owner.ts). Removal is offered only for objects positively this app's;
 * everything uncertain is unclaimed (listed, never removable).
 */
import { describe, expect, it } from 'vitest'
import { declaredIn } from '../../supabase/functions/_shared/security-check/drift.ts'
import { attributeDrift, attributeDriftV2, namePrefix, outsideGroups } from '../../supabase/functions/_shared/security-check/drift-owner.ts'

const repo = (fns: string[], policies: Array<[string, string]> = []) =>
  declaredIn([{ text: [...fns.map((n) => `create function public.${n}() returns void language sql as $$ select 1 $$;`), ...policies.map(([t, p]) => `create policy ${p} on public.${t} for select using (true);`)].join('\n') }])
const fn = (name: string) => ({ schema: 'public', name, args: '', oid: name })
const pol = (table: string, name: string) => ({ schema: 'public', table, name })

describe('namePrefix', () => {
  it('takes the longest word_ or word_word_ prefix most names carry, or none', () => {
    expect(namePrefix(['yen_yen_a', 'yen_yen_b', 'yen_yen_c', 'other'])).toBe('yen_yen_')
    expect(namePrefix(['hhtp_a', 'hhtp_b_x', 'hhtp_c'])).toBe('hhtp_')
    // Too few, or no prefix most names share: none.
    expect(namePrefix(['app_a', 'app_b'])).toBeNull()
    expect(namePrefix(['a_x', 'b_y', 'c_z', 'd_w'])).toBeNull()
  })
})

describe('attributeDrift', () => {
  const A = repo(['app_a_one', 'app_a_two', 'app_a_three'])
  const B = repo(['app_b_one', 'app_b_two', 'app_b_three', 'shared_helper'])

  it('declared by the other app: left out; foreign or unprefixed names: unclaimed; this app prefix: owned', () => {
    const o = attributeDrift({ policies: [pol('hear_hear_notes', 'p'), pol('app_a_rows', 'q')], definers: [fn('shared_helper'), fn('kenji_x'), fn('app_a_hand')] }, A, [{ name: 'app-b', declared: B }])
    expect(o.excludedCount).toBe(1)
    expect(o.owned.definers.map((f) => f.name)).toEqual(['app_a_hand'])
    expect(o.owned.policies.map((p) => p.table)).toEqual(['app_a_rows'])
    expect([...o.unclaimed.policies.map((p) => p.table), ...o.unclaimed.definers.map((f) => f.name)]).toEqual(['hear_hear_notes', 'kenji_x'])
    expect(o.failClosed).toBeNull()
  })

  it('an object both apps declare is never this app\'s to remove: it is not live-only here, and the other app declares it', () => {
    const both = repo(['app_a_one', 'app_a_two', 'app_a_three', 'app_a_common'])
    const other = repo(['app_b_one', 'app_b_two', 'app_b_three', 'app_a_common'])
    // Live-only here means this app does not declare it; if the other one does, it is left out.
    const o = attributeDrift({ policies: [], definers: [fn('app_a_common')] }, repo(['app_a_one', 'app_a_two', 'app_a_three']), [{ name: 'b', declared: other }])
    expect(o.owned.definers).toEqual([])
    expect(o.excludedCount).toBe(1)
    expect(both.functions.has('app_a_common')).toBe(true)
  })

  it('fails closed: an unreadable app, no own prefix, or a prefix another app shares', () => {
    const only = { policies: [], definers: [fn('app_a_hand')] }
    const unread = attributeDrift(only, A, [{ name: 'app-b', declared: null }])
    expect(unread.owned.definers).toEqual([])
    expect(unread.failClosed).toBe('Mushi Mushi could not read the migrations of app-b, which uses this database too.')
    const noPrefix = attributeDrift(only, repo(['x_one', 'y_two', 'z_three']), [{ name: 'b', declared: B }])
    expect(noPrefix.owned.definers).toEqual([])
    expect(noPrefix.failClosed).toContain('no common name prefix')
    const samePrefix = attributeDrift(only, A, [{ name: 'b', declared: repo(['app_a_x', 'app_a_y', 'app_a_z']) }])
    expect(samePrefix.owned.definers).toEqual([])
    expect(samePrefix.failClosed).toContain('same name prefix (app_a_)')
    // A longer sibling prefix inside this one (yen_ vs yen_yen_) also fails closed.
    const nested = attributeDrift({ policies: [], definers: [fn('yen_hand')] }, repo(['yen_a', 'yen_b', 'yen_c']), [{ name: 'b', declared: repo(['yen_yen_a', 'yen_yen_b', 'yen_yen_c']) }])
    expect(nested.owned.definers).toEqual([])
  })
})

describe('declaredIn records the tables a repo creates', () => {
  it('reads create table, with or without schema, quotes and if not exists', () => {
    const d = declaredIn([{ text: 'create table public.hhtp_logs (id int);\nCREATE TABLE IF NOT EXISTS "Hhtp_Mixed" (id int);\ncreate unlogged table hhtp_tmp (id int);\n-- create table commented_out (id int);' }])
    expect([...d.tables!].sort()).toEqual(['Hhtp_Mixed', 'hhtp_logs', 'hhtp_tmp'])
  })
})

describe('attributeDriftV2 (drift_attribution_v2): every object has one place', () => {
  const withTables = (fns: string[], tables: string[]) =>
    declaredIn([{ text: [...fns.map((n) => `create function public.${n}() returns void language sql as $$ select 1 $$;`), ...tables.map((t) => `create table public.${t} (id int);`)].join('\n') }])
  const YEN = withTables(['yen_yen_a', 'yen_yen_b', 'yen_yen_c'], ['yen_yen_rows'])
  const CHEEZU = withTables(['hhtp_a', 'hhtp_b', 'hhtp_c'], ['hhtp_app_logs'])
  const sib = (name: string, declared: ReturnType<typeof declaredIn> | null) => ({ name, declared })

  it("another app's prefix or table makes the object that app's: counted, never listed here (v1 listed it as unclaimed)", () => {
    const only = { policies: [pol('hhtp_app_logs', 'hhtp_app_logs_insert_own')], definers: [fn('hhtp_cleanup_old_access_logs')] }
    const v1 = attributeDrift(only, YEN, [sib('Cheezu', CHEEZU)])
    expect(v1.unclaimed.policies.length + v1.unclaimed.definers.length).toBe(2)
    const v2 = attributeDriftV2(only, YEN, [sib('Cheezu', CHEEZU)])
    expect(v2.otherApps).toEqual({ Cheezu: 2 })
    expect(v2.unclaimed).toEqual({ policies: [], definers: [] })
    expect(v2.outside).toEqual({ policies: [], definers: [] })
    expect(v2.owned).toEqual({ policies: [], definers: [] })
  })

  it("a policy on a table this app's migrations create is this app's, even without its prefix", () => {
    const own = withTables(['yen_yen_a', 'yen_yen_b', 'yen_yen_c'], ['kensaurus_wallets'])
    const v2 = attributeDriftV2({ policies: [pol('kensaurus_wallets', 'hand_made_read')], definers: [] }, own, [sib('Cheezu', CHEEZU)])
    expect(v2.owned.policies.map((p) => p.name)).toEqual(['hand_made_read'])
  })

  it('objects no connected app made are "outside", and a storage policy is placed by its own name', () => {
    const only = {
      policies: [pol('hear_hear_notes', 'Users can read own notes'), { schema: 'storage', table: 'objects', name: 'hhtp_photos_insert' }, { schema: 'storage', table: 'objects', name: 'tsumagoi_frigate_read' }],
      definers: [fn('kenji_daily_digest')],
    }
    const v2 = attributeDriftV2(only, YEN, [sib('Cheezu', CHEEZU)])
    expect(v2.otherApps).toEqual({ Cheezu: 1 })
    expect(v2.outside.policies.map((p) => p.name)).toEqual(['Users can read own notes', 'tsumagoi_frigate_read'])
    expect(v2.outside.definers.map((f) => f.name)).toEqual(['kenji_daily_digest'])
    expect(v2.failClosed).toBeNull()
  })

  it('fails closed: an unread sibling or two matching apps never make an object owned or outside', () => {
    const unread = attributeDriftV2({ policies: [], definers: [fn('yen_yen_hand'), fn('kenji_x')] }, YEN, [sib('Cheezu', CHEEZU), sib('lets-talk', null)])
    expect(unread.owned.definers).toEqual([])
    expect(unread.outside.definers).toEqual([])
    expect(unread.unclaimed.definers.map((f) => f.name)).toEqual(['yen_yen_hand', 'kenji_x'])
    expect(unread.failClosed).toBe('Mushi Mushi could not read the migrations of lets-talk, which uses this database too.')
    // A sibling's declaration is positive evidence even when another sibling is unread.
    expect(attributeDriftV2({ policies: [], definers: [fn('hhtp_a')] }, YEN, [sib('Cheezu', CHEEZU), sib('x', null)]).otherApps).toEqual({ Cheezu: 1 })
    // Nested prefixes (yen_ and yen_yen_) both match: unclaimed.
    const nested = attributeDriftV2({ policies: [], definers: [fn('yen_yen_hand')] }, YEN, [sib('b', withTables(['yen_a', 'yen_b', 'yen_c'], []))])
    expect(nested.unclaimed.definers.map((f) => f.name)).toEqual(['yen_yen_hand'])
    // Two apps create the same table: unclaimed.
    const both = attributeDriftV2({ policies: [pol('shared_t', 'p')], definers: [] }, withTables(['yen_yen_a', 'yen_yen_b', 'yen_yen_c'], ['shared_t']), [sib('b', withTables(['hhtp_a', 'hhtp_b', 'hhtp_c'], ['shared_t']))])
    expect(both.unclaimed.policies.map((p) => p.name)).toEqual(['p'])
  })

  it('groups outside names by their leading word, largest first', () => {
    expect(outsideGroups(['hear_hear_a', 'hear_hear_b', 'kensaurus_x', 'Allow read frigate-recordings'])).toEqual([
      { prefix: 'hear_', count: 2 },
      { prefix: 'Allow read frigate-recordings', count: 1 },
      { prefix: 'kensaurus_', count: 1 },
    ])
  })
})
