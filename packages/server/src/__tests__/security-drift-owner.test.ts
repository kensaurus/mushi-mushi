/**
 * Whose is a live-only object on a Supabase project several apps share
 * (drift-owner.ts). Removal is offered only for objects positively this app's;
 * everything uncertain is unclaimed (listed, never removable).
 */
import { describe, expect, it } from 'vitest'
import { declaredIn } from '../../supabase/functions/_shared/security-check/drift.ts'
import { attributeDrift, namePrefix } from '../../supabase/functions/_shared/security-check/drift-owner.ts'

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
    expect(unread.failClosed).toBe('Mushi could not read the migrations of app-b, which uses this database too.')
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
