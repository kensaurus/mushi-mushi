/**
 * FILE: packages/server/src/__tests__/fold-holds.test.ts
 * PURPOSE: A fix the AI review held must not ride a batch unseen (fold-holds.ts; #1418 carried
 *          held #1414 without listing it, and nothing recorded that no person decided).
 */

import { describe, expect, it } from 'vitest'
import {
  carriesEveryChange,
  carriesEveryFile,
  isLockfile,
  heldShipOrder,
  heldShipsUnreviewed,
  heldShipsWithoutPerson,
  holdDecisionFromRow,
  holdState,
  isHeldVerdict,
  notInBatchNumbers,
  personClearedHold,
  repoOfPullUrl,
  shippedInBatchEvent,
  type HeldShipRow,
  type HoldDecision,
} from '../../supabase/functions/_shared/fold-holds.ts'

describe('notInBatchNumbers', () => {
  it('reads "Not in this batch" lines, one or several numbers', () => {
    expect([...notInBatchNumbers('Release.\nNot in this batch: #1414')]).toEqual([1414])
    expect([...notInBatchNumbers('not in this batch #12, #13 and #14')].sort()).toEqual([12, 13, 14])
    expect([...notInBatchNumbers('#77 is not in this batch.')]).toEqual([77])
  })

  it('ignores other mentions', () => {
    expect(notInBatchNumbers('Folds #1414 into this batch.').size).toBe(0)
    expect(notInBatchNumbers(null).size).toBe(0)
  })
})

describe('carriesEveryFile', () => {
  const batch = new Set(['a.ts', 'b.ts', 'c.ts'])
  it('is true only when every member file is in the batch', () => {
    expect(carriesEveryFile(['a.ts', 'b.ts'], batch)).toBe(true)
    expect(carriesEveryFile(['a.ts', 'z.ts'], batch)).toBe(false)
  })
  it('an empty or unread list is no evidence', () => {
    expect(carriesEveryFile([], batch)).toBe(false)
    expect(carriesEveryFile(null, batch)).toBe(false)
  })
})

describe('repoOfPullUrl and isHeldVerdict', () => {
  it('reads owner/name in lower case', () => {
    expect(repoOfPullUrl('https://github.com/Kensaurus/Mushi-Mushi/pull/1414')).toBe('kensaurus/mushi-mushi')
    expect(repoOfPullUrl('https://example.test/x')).toBeNull()
  })
  it('hold and fix first are held; merge is not', () => {
    expect(isHeldVerdict('hold')).toBe(true)
    expect(isHeldVerdict('fix_first')).toBe(true)
    expect(isHeldVerdict('merge')).toBe(false)
    expect(isHeldVerdict(null)).toBe(false)
  })
})

describe('shippedInBatchEvent', () => {
  it('waits for a person and says so past a hold with no person deciding', () => {
    expect(shippedInBatchEvent(1418, 'hold', null)).toEqual({ status: 'pending', label: "Shipped in #1418 past the AI review's hold: no person decided", pastHold: 'hold' })
    expect(shippedInBatchEvent(9, 'fix_first', null).label).toBe('Shipped in #9 past the AI review\'s "fix first": no person decided')
  })
  it('says a person said it needs a fix', () => {
    expect(shippedInBatchEvent(9, 'hold', 'needs_fix')).toEqual({ status: 'pending', label: 'Shipped in #9 though a person said it needs a fix', pastHold: 'hold' })
  })
  it('is ok otherwise', () => {
    expect(shippedInBatchEvent(1418, 'merge', null)).toEqual({ status: 'ok', label: 'Shipped in #1418', pastHold: null })
    expect(shippedInBatchEvent(1418, 'hold', 'cleared')).toEqual({ status: 'ok', label: "Shipped in #1418; a person decided the AI review's hold", pastHold: null })
  })
})

// D22 as changed by the lead (2026-12-10): only a person's "fine" from a console session, on this head, clears a hold.
// R4-2 (same day): and only with a fresh passkey or authenticator proof (person_verified).
describe('holdState and personClearedHold', () => {
  const d = (over: Partial<HoldDecision> = {}): HoldDecision => ({ outcome: 'fine', evidence: 'person_verified', headSha: 'h1', decidedAt: '2026-12-10T00:00:00Z', ...over })
  it('clears only a verified person\'s "fine" on the same head', () => {
    expect(holdState(d(), 'h1')).toBe('cleared')
    expect(personClearedHold(d(), 'h1')).toBe(true)
    expect(holdState(d({ outcome: 'needs_fix' }), 'h1')).toBe('needs_fix')
    expect(personClearedHold(d({ outcome: 'needs_fix' }), 'h1')).toBe(false)
  })
  it('an older commit, another kind of evidence or nothing is undecided (deny by default)', () => {
    expect(holdState(d(), 'h2')).toBeNull()
    expect(holdState(d({ headSha: null }), 'h1')).toBeNull()
    expect(holdState(d({ evidence: 'console_automation' }), 'h1')).toBeNull()
    // R4-2: a console session without proof, before or after the proof existed, never clears a hold.
    expect(holdState(d({ evidence: 'console_session' }), 'h1')).toBeNull()
    expect(holdState(d({ evidence: 'console_unverified' }), 'h1')).toBeNull()
    expect(holdState(d({ evidence: 'console_unverified', outcome: 'needs_fix' }), 'h1')).toBeNull()
    expect(holdState(d({ evidence: null }), 'h1')).toBeNull()
    expect(holdState(null, 'h1')).toBeNull()
    expect(holdState(d({ outcome: null }), 'h1')).toBeNull()
  })
  it('reads a fix_hold_decisions row', () => {
    expect(holdDecisionFromRow({ outcome: 'fine', evidence: 'console_session', head_sha: 'h1', decided_at: 't', decided_by: 'u', note: '' })).toEqual({ outcome: 'fine', evidence: 'console_session', headSha: 'h1', decidedAt: 't', decidedBy: 'u', note: null, readVia: null })
    // r4 P0-1: a high-risk "fine" without opening the diff is acknowledged: it never clears the hold.
    const ack = holdDecisionFromRow({ outcome: 'fine', evidence: 'person_verified', head_sha: 'h1', read_via: 'none' })
    expect(holdState(ack, 'h1')).toBe('acknowledged')
    expect(personClearedHold(ack, 'h1')).toBe(false)
    expect(holdState(holdDecisionFromRow({ outcome: 'fine', evidence: 'person_verified', head_sha: 'h1', read_via: 'console' }), 'h1')).toBe('cleared')
    // A row with no outcome we know is none.
    expect(holdDecisionFromRow({ decided_by_kind: 'person', actor_evidence: 'console_session' })).toBeNull()
    expect(holdDecisionFromRow({ outcome: 'ok' })).toBeNull()
    expect(holdDecisionFromRow(null)).toBeNull()
  })
})

describe('heldShipsWithoutPerson (N6) and heldShipsUnreviewed', () => {
  const row = (over: Partial<HeldShipRow> = {}): HeldShipRow => ({ attemptId: 'a', prNumber: 1414, mergedViaPrNumber: 1418, shippedAt: '2026-12-07T10:00:00Z', verdict: 'hold', headSha: 'h1', decision: null, ...over })
  const fine = (at: string): HoldDecision => ({ outcome: 'fine', evidence: 'person_verified', headSha: 'h1', decidedAt: at })
  it('counts a held batch ship no person cleared before it shipped', () => {
    expect(heldShipsWithoutPerson([row()])).toHaveLength(1)
    expect(heldShipsWithoutPerson([row({ decision: fine('2026-12-07T09:00:00Z') })])).toHaveLength(0)
    // Read after it shipped: it still shipped unseen (N6), but it is no longer unreviewed.
    const late = row({ decision: fine('2026-12-08T09:00:00Z') })
    expect(heldShipsWithoutPerson([late])).toHaveLength(1)
    expect(heldShipsUnreviewed([late])).toHaveLength(0)
    expect(heldShipsUnreviewed([row({ decision: { ...fine('2026-12-08T09:00:00Z'), outcome: 'needs_fix' } })])).toHaveLength(0)
  })
  it('leaves out merges a review allowed, fixes merged on their own, and unshipped fixes', () => {
    expect(heldShipsWithoutPerson([row({ verdict: 'merge' }), row({ mergedViaPrNumber: 1414 }), row({ mergedViaPrNumber: null }), row({ shippedAt: null })])).toHaveLength(0)
  })
})

describe('heldShipOrder', () => {
  it('puts high-risk first, then unread, then newest', () => {
    const rows = [
      { id: 'low-old', high: false, unreviewed: true, shippedAt: '2026-12-01' },
      { id: 'high-read', high: true, unreviewed: false, shippedAt: '2026-12-09' },
      { id: 'high-unread', high: true, unreviewed: true, shippedAt: '2026-12-02' },
      { id: 'low-new', high: false, unreviewed: true, shippedAt: '2026-12-08' },
    ]
    expect([...rows].sort(heldShipOrder).map((r) => r.id)).toEqual(['high-unread', 'high-read', 'low-new', 'low-old'])
  })
})

// The re-check after a decision: postgrest-js sends an array to .contains() as a Postgres array literal
// (`cs.{[object Object]}`), which a jsonb column refuses; the filter must be a JSON string.
describe('batchChecksCarrying', () => {
  it('filters pr_checks with a JSON string and returns one pull request each', async () => {
    const { createFakeDb } = await import('./__stubs__/fake-query-recorder.ts')
    const { batchChecksCarrying } = await import('../../supabase/functions/_shared/hold-decisions-db.ts')
    const { db, queries } = createFakeDb(() => ({ data: [{ id: 'c1', repo: 'acme/app', pr_number: 1418 }, { id: 'c0', repo: 'acme/app', pr_number: 1418 }, { id: 'c2', repo: 'acme/app', pr_number: 1420 }] }))
    expect(await batchChecksCarrying(db as never, 'p1', 'att-1')).toEqual([{ repo: 'acme/app', prNumber: 1418 }, { repo: 'acme/app', prNumber: 1420 }])
    const f = queries[0]!.filters.find((x) => x.method === 'contains')!
    expect(f.args[0]).toBe('checks')
    expect(typeof f.args[1]).toBe('string')
    expect(JSON.parse(f.args[1] as string)).toEqual([{ id: 'folded_fixes', evidence: { heldAttemptIds: ['att-1'] } }])
  })
})

// 2026-12-12: the console's SDK upgrade PRs (TWM #515, tsumagoi #1536, Cheezu #507) touched
// package-lock.json, so they "carried" a held cross-spawn bump that changed only that file, and
// Mushi check asked a person to read a fix none of them contained.
describe('carriesEveryChange', () => {
  const crossSpawn = '@@ -10,7 +10,7 @@\n-      "version": "7.0.6",\n+      "version": "7.1.0",\n+      "integrity": "sha512-cs71"'
  const sdkBump = '@@ -40,7 +40,7 @@\n-      "version": "1.40.0",\n+      "version": "1.47.0",\n+      "integrity": "sha512-web147"'
  it('a lockfile carries a held fix only when the batch adds the same lines', () => {
    const member = [{ filename: 'package-lock.json', patch: crossSpawn }]
    expect(carriesEveryChange(member, new Map([['package.json', '+x'], ['package-lock.json', sdkBump]]))).toBe(false)
    expect(carriesEveryChange(member, new Map([['package-lock.json', `${sdkBump}\n${crossSpawn}`]]))).toBe(true)
  })
  it('a patch it cannot read counts as carried, so a held fix is never let through on missing evidence', () => {
    expect(carriesEveryChange([{ filename: 'package-lock.json', patch: null }], new Map([['package-lock.json', sdkBump]]))).toBe(true)
    expect(carriesEveryChange([{ filename: 'package-lock.json', patch: crossSpawn }], new Map([['package-lock.json', null]]))).toBe(true)
  })
  it('code files keep the file-name rule; a file the batch does not touch is not carried', () => {
    expect(carriesEveryChange([{ filename: 'src/a.ts', patch: '+x' }], new Map([['src/a.ts', '+y']]))).toBe(true)
    expect(carriesEveryChange([{ filename: 'src/a.ts', patch: '+x' }, { filename: 'src/z.ts', patch: '+x' }], new Map([['src/a.ts', '+x']]))).toBe(false)
    expect(carriesEveryChange([], new Map([['src/a.ts', '+x']]))).toBe(false)
  })
  it('knows the lockfiles', () => {
    for (const f of ['package-lock.json', 'apps/mobile/pnpm-lock.yaml', 'yarn.lock', 'bun.lockb', 'Cargo.lock', 'go.sum']) expect(isLockfile(f)).toBe(true)
    for (const f of ['package.json', 'src/lock.ts', 'docs/yarn.lock.md']) expect(isLockfile(f)).toBe(false)
  })
})
