/**
 * Whose is a live-only object on a Supabase project several apps share
 * (drift-owner.ts). Removal is offered only for objects positively this app's;
 * everything uncertain is unclaimed (listed, never removable).
 */
import { describe, expect, it } from 'vitest'
import { declaredIn } from '../../supabase/functions/_shared/security-check/drift.ts'
import { attributeDrift, namePrefix, outsideGroups } from '../../supabase/functions/_shared/security-check/drift-owner.ts'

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

describe('declaredIn records the tables a repo creates', () => {
  it('reads create table, with or without schema, quotes and if not exists', () => {
    const d = declaredIn([{ text: 'create table public.hhtp_logs (id int);\nCREATE TABLE IF NOT EXISTS "Hhtp_Mixed" (id int);\ncreate unlogged table hhtp_tmp (id int);\n-- create table commented_out (id int);' }])
    expect([...d.tables!].sort()).toEqual(['Hhtp_Mixed', 'hhtp_logs', 'hhtp_tmp'])
  })
})

describe('attributeDrift: every object has one place', () => {
  const withTables = (fns: string[], tables: string[]) =>
    declaredIn([{ text: [...fns.map((n) => `create function public.${n}() returns void language sql as $$ select 1 $$;`), ...tables.map((t) => `create table public.${t} (id int);`)].join('\n') }])
  const YEN = withTables(['yen_yen_a', 'yen_yen_b', 'yen_yen_c'], ['yen_yen_rows'])
  const CHEEZU = withTables(['hhtp_a', 'hhtp_b', 'hhtp_c'], ['hhtp_app_logs'])
  const sib = (name: string, declared: ReturnType<typeof declaredIn> | null) => ({ name, declared })

  it("another app's prefix or table makes the object that app's: counted, never listed here", () => {
    const only = { policies: [pol('hhtp_app_logs', 'hhtp_app_logs_insert_own')], definers: [fn('hhtp_cleanup_old_access_logs')] }
    const o = attributeDrift(only, YEN, [sib('Cheezu', CHEEZU)])
    expect(o.otherApps).toEqual({ Cheezu: 2 })
    expect(o.unclaimed).toEqual({ policies: [], definers: [] })
    expect(o.outside).toEqual({ policies: [], definers: [] })
    expect(o.owned).toEqual({ policies: [], definers: [] })
  })

  it("this app's prefix makes an object this app's; an object another app declares is that app's, even with this app's prefix", () => {
    const other = withTables(['hhtp_a', 'hhtp_b', 'hhtp_c', 'yen_yen_common', 'shared_helper'], [])
    const o = attributeDrift({ policies: [pol('yen_yen_more', 'q')], definers: [fn('yen_yen_hand'), fn('yen_yen_common'), fn('shared_helper')] }, YEN, [sib('Cheezu', other)])
    expect(o.owned.definers.map((f) => f.name)).toEqual(['yen_yen_hand'])
    expect(o.owned.policies.map((p) => p.table)).toEqual(['yen_yen_more'])
    expect(o.otherApps).toEqual({ Cheezu: 2 })
    expect(o.failClosed).toBeNull()
  })

  it('no own prefix, or the same prefix as another app: nothing is this app\'s by name', () => {
    const only = { policies: [], definers: [fn('yen_yen_hand')] }
    expect(attributeDrift(only, withTables(['x_one', 'y_two', 'z_three'], []), [sib('Cheezu', CHEEZU)]).owned.definers).toEqual([])
    const same = attributeDrift(only, YEN, [sib('b', withTables(['yen_yen_x', 'yen_yen_y', 'yen_yen_z'], []))])
    expect(same.owned.definers).toEqual([])
    expect(same.unclaimed.definers.map((f) => f.name)).toEqual(['yen_yen_hand'])
    expect(same.failClosed).toContain('match more than one app')
  })

  it("a policy on a table this app's migrations create is this app's, even without its prefix", () => {
    const own = withTables(['yen_yen_a', 'yen_yen_b', 'yen_yen_c'], ['kensaurus_wallets'])
    const o = attributeDrift({ policies: [pol('kensaurus_wallets', 'hand_made_read')], definers: [] }, own, [sib('Cheezu', CHEEZU)])
    expect(o.owned.policies.map((p) => p.name)).toEqual(['hand_made_read'])
  })

  it('objects no connected app made are "outside", and a storage policy is placed by its own name', () => {
    const only = {
      policies: [pol('hear_hear_notes', 'Users can read own notes'), { schema: 'storage', table: 'objects', name: 'hhtp_photos_insert' }, { schema: 'storage', table: 'objects', name: 'tsumagoi_frigate_read' }],
      definers: [fn('kenji_daily_digest')],
    }
    const o = attributeDrift(only, YEN, [sib('Cheezu', CHEEZU)])
    expect(o.otherApps).toEqual({ Cheezu: 1 })
    expect(o.outside.policies.map((p) => p.name)).toEqual(['Users can read own notes', 'tsumagoi_frigate_read'])
    expect(o.outside.definers.map((f) => f.name)).toEqual(['kenji_daily_digest'])
    expect(o.failClosed).toBeNull()
  })

  it('fails closed: an unread sibling or two matching apps never make an object owned or outside', () => {
    const unread = attributeDrift({ policies: [], definers: [fn('yen_yen_hand'), fn('kenji_x')] }, YEN, [sib('Cheezu', CHEEZU), sib('lets-talk', null)])
    expect(unread.owned.definers).toEqual([])
    expect(unread.outside.definers).toEqual([])
    expect(unread.unclaimed.definers.map((f) => f.name)).toEqual(['yen_yen_hand', 'kenji_x'])
    expect(unread.failClosed).toBe('Mushi Mushi could not read the migrations of lets-talk, which uses this database too.')
    // A sibling's declaration is positive evidence even when another sibling is unread.
    expect(attributeDrift({ policies: [], definers: [fn('hhtp_a')] }, YEN, [sib('Cheezu', CHEEZU), sib('x', null)]).otherApps).toEqual({ Cheezu: 1 })
    // Nested prefixes (yen_ and yen_yen_) both match: unclaimed.
    const nested = attributeDrift({ policies: [], definers: [fn('yen_yen_hand')] }, YEN, [sib('b', withTables(['yen_a', 'yen_b', 'yen_c'], []))])
    expect(nested.unclaimed.definers.map((f) => f.name)).toEqual(['yen_yen_hand'])
    // Two apps create the same table: unclaimed.
    const both = attributeDrift({ policies: [pol('shared_t', 'p')], definers: [] }, withTables(['yen_yen_a', 'yen_yen_b', 'yen_yen_c'], ['shared_t']), [sib('b', withTables(['hhtp_a', 'hhtp_b', 'hhtp_c'], ['shared_t']))])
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
