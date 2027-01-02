/**
 * FILE: packages/server/src/__tests__/shipped-bugs-confirmed.test.ts
 * PURPOSE: Home's "confirmed" number says how: a person or a test saw the fix work, or the error only
 *          stayed away for three days. 2027-01-02: Home said "Someone saw it work" for all of them.
 */
import { describe, expect, it } from 'vitest'
import { makeFakeDb, type Row } from './__stubs__/fake-supabase.ts'
import { readShipped, shippedInWindow } from '../../supabase/functions/_shared/shipped-bugs.ts'

const NOW = new Date('2027-01-02T00:00:00Z')
const AT = '2026-12-20T00:00:00Z'
const repair = (id: string): Row => ({ report_id: id, project_id: 'p', initiator: 'owner', path: 'owner_fix', visibility: 'seen', repaired_at: AT, shipped_at: AT, live_at: AT, told_fixed_at: null })
/** A row as the two reads ask for it: the stored proof under its alias. */
const bug = (id: string, kind: string | null, over: Row = {}): Row => ({ id, project_id: 'p', status: 'verified', known_by: 'person', verified_at: null, resolution_kind: kind, resolution_at: kind ? AT : null, custom_metadata: {}, ...over })

describe('confirmed bugs, by how', () => {
  it('counts the quiet ones apart, with those worked out from code', async () => {
    const bugs = [bug('said', null), bug('test', 'acceptance'), bug('quiet', 'signal'), bug('later', 'signal', { verified_at: '2026-12-28T00:00:00Z' }), bug('code', 'signal', { known_by: 'inferred' })]
    const db = makeFakeDb({ report_repair: bugs.map((b) => repair(b.id as string)), reports: bugs })
    const seen = shippedInWindow(await readShipped(db as never, 'p', NOW), NOW.getTime())
    expect(seen?.detail).toMatchObject({ confirmed: 4, from_code_confirmed: 1, confirmed_quiet: 2 })
  })
})
