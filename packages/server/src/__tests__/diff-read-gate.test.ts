/**
 * FILE: diff-read-gate.test.ts
 * PURPOSE: ADR 0132's pure decisions: which diffs need a person to read them
 *          (high risk, or deleting data), what counts as a read (a person, at
 *          least a minute, on the head being merged), the refusal words, and
 *          the supervision strip's numbers.
 */

import { describe, expect, it } from 'vitest'
import {
  areaWords,
  deletesData,
  diffReadNeed,
  diffReadReason,
  diffReadRefusal,
  evidenceFromRows,
  needFromExpectation,
  needFromPaths,
  batchMemberNeed,
  isDiffReadDetail,
  type AttentionEvidenceRow,
} from '../../supabase/functions/_shared/diff-read-gate.ts'
import { summarizeSupervision } from '../../supabase/functions/_shared/fix-supervision.ts'
import { evaluatePrCheck } from '../../supabase/functions/_shared/pr-check.ts'
import { QUALITY_POLICY_DEFAULTS } from '../../supabase/functions/_shared/quality-gate.ts'
import { DEFAULT_SCREEN_FLOOR } from '../../supabase/functions/_shared/screen-pair.ts'

const file = (filename: string, patch: string | null = '+x\n') => ({ filename, patch })
const HEAD = 'head1'
const row = (over: Partial<AttentionEvidenceRow>): AttentionEvidenceRow => ({
  source: 'console_view',
  actor_kind: 'person',
  dwell_bucket: 'lt5m',
  state: null,
  head_sha: HEAD,
  ...over,
})

describe('diffReadNeed', () => {
  it('needs a read for every area ADR 0124 §7 names', () => {
    for (const [path, area] of [
      ['src/auth/session.ts', 'sign-in'],
      ['src/billing/checkout.ts', 'payments'],
      ['src/rbac/roles.ts', 'permissions'],
      ['src/secrets/vault.ts', 'secrets'],
      ['supabase/migrations/20261208_x.sql', 'the database'],
    ] as const) {
      const need = diffReadNeed([file(path)], true)
      expect(need.required, path).toBe(true)
      expect(need.areas, path).toContain(area)
    }
  })

  it('does not need a read for ordinary app code, copy or tests', () => {
    expect(diffReadNeed([file('src/components/Button.tsx'), file('src/Button.test.tsx')], true)).toEqual({ required: false, areas: [] })
  })

  it('needs a read for any high-risk area (CI, dependencies) and for a file list Mushi could not read in full', () => {
    expect(diffReadNeed([file('package.json')], true).required).toBe(true)
    const partial = diffReadNeed([file('src/a.ts')], false)
    expect(partial.required).toBe(true)
    expect(partial.areas).toContain('files Mushi Mushi could not read')
  })

  it('needs a read for app code that deletes data, and names it', () => {
    const need = diffReadNeed([file('src/api/users.ts', "+  await db.from('users').delete().eq('id', id)\n")], true)
    expect(need).toEqual({ required: true, areas: ['deleting data'] })
  })

  it('puts sign-in before the database in the reason', () => {
    const need = diffReadNeed([file('supabase/migrations/1.sql'), file('src/auth/login.ts')], true)
    expect(need.areas[0]).toBe('sign-in')
    expect(diffReadReason(need)).toBe('Open the diff and read it before merging this change: it touches sign-in and the database.')
  })
})

describe('deletesData', () => {
  it.each([
    ['+DELETE FROM users WHERE id = 1;'],
    ['+truncate table sessions;'],
    ['+drop table old_things;'],
    ['+ALTER TABLE x DROP COLUMN y;'],
    ["+await supabase.from('t').delete().eq('id', 1)"],
    ['+await prisma.user.delete({ where: { id } })'],
    ['+await User.deleteMany({})'],
    ['+await record.destroy()'],
    ['+rm -rf /var/data'],
  ])('matches %s', (line) => {
    expect(deletesData([file('src/x.ts', `${line}\n`)])).toBe(true)
  })

  it.each([
    ['+cache.delete(key)'],
    ['+<Dropdown items={x} />'],
    ['-DELETE FROM users;'],
    ['+++ b/delete-from.ts'],
  ])('ignores %s', (line) => {
    expect(deletesData([file('src/x.ts', `${line}\n`)])).toBe(false)
  })

  it('ignores a file with no diff', () => {
    expect(deletesData([file('src/x.ts', null)])).toBe(false)
  })
})

describe('needFromExpectation', () => {
  it('reads the stored risk; no contract is unknown', () => {
    expect(needFromExpectation(null)).toBeNull()
    expect(needFromExpectation({ risk: 'nope' })).toBeNull()
    expect(needFromExpectation({ risk: 'medium', riskAreas: [] })).toEqual({ required: false, areas: [] })
    expect(needFromExpectation({ risk: 'high', riskAreas: ['the database', 'payments'] })).toEqual({ required: true, areas: ['payments', 'the database'] })
  })

  // Lead, 2026-12-10 (review r3 P0-2): a contract from the file list can make a gate stricter, never looser.
  it('gates on a file-list contract that says high; one that says low or medium reads as none', () => {
    expect(needFromExpectation({ risk: 'high', riskAreas: ['the database'], from: 'file_list' })).toEqual({ required: true, areas: ['the database'] })
    expect(needFromExpectation({ risk: 'medium', riskAreas: [], from: 'file_list' })).toBeNull()
    expect(needFromExpectation({ risk: 'low', riskAreas: [], from: 'file_list' })).toBeNull()
  })
})

describe('needFromPaths', () => {
  it('reads a file list with the quality gate\'s path rule; null with no list', () => {
    expect(needFromPaths(['supabase/migrations/1.sql'])).toEqual({ required: true, areas: ['the database'] })
    expect(needFromPaths(['src/components/Button.tsx'])).toEqual({ required: false, areas: [] })
    expect(needFromPaths([])).toBeNull()
    expect(needFromPaths(null)).toBeNull()
  })
})

// Review r3 P0-2: fix_attempts.expectation was empty on 4,646 of 4,648 attempts, so batches never asked for a read.
describe('batchMemberNeed (ADR 0132 for one member of a batch)', () => {
  const batchHigh = { required: true, areas: ['payments'] }
  it("the check's own contract decides, as before", () => {
    expect(batchMemberNeed({ risk: 'medium', riskAreas: [] }, ['package.json'], batchHigh)).toEqual({ required: false, areas: [] })
    expect(batchMemberNeed({ risk: 'high', riskAreas: ['sign-in'] }, null, null)).toEqual({ required: true, areas: ['sign-in'] })
  })
  it('otherwise its own file list (fixRisk); a high-risk list needs a read whatever the batch', () => {
    expect(batchMemberNeed(null, ['package.json', 'src/a.ts'], null)).toEqual({ required: true, areas: ['dependencies'] })
    expect(batchMemberNeed({ risk: 'high', riskAreas: ['payments'], from: 'file_list' }, null, null)).toEqual({ required: true, areas: ['payments'] })
    expect(batchMemberNeed({ risk: 'medium', riskAreas: [], from: 'file_list' }, ['src/lib/auth/session.ts'], null).required).toBe(true)
  })
  it('a fix with no file list needs a read (deny by default)', () => {
    expect(batchMemberNeed(null, null, null)).toEqual({ required: true, areas: ['files Mushi Mushi could not read'] })
    expect(batchMemberNeed(null, [], { required: false, areas: [] })).toEqual({ required: true, areas: ['files Mushi Mushi could not read'] })
  })
  it("a low-risk list leaves the batch's diff to decide: never looser than before", () => {
    expect(batchMemberNeed(null, ['src/components/Button.tsx'], batchHigh)).toBe(batchHigh)
    expect(batchMemberNeed(null, ['src/components/Button.tsx'], null)).toEqual({ required: false, areas: [] })
  })
})

describe('evidenceFromRows', () => {
  it('counts a person console view of a minute or more', () => {
    for (const b of ['lt5m', 'lt15m', 'ge15m']) expect(evidenceFromRows([row({ dwell_bucket: b })], HEAD)).toBe('console')
  })

  it('does not count a view under a minute', () => {
    expect(evidenceFromRows([row({ dwell_bucket: 'lt1m' }), row({ dwell_bucket: 'lt10s' })], HEAD)).toBeNull()
  })

  it('never counts automation or bots, a GitHub bot review included', () => {
    expect(evidenceFromRows([row({ actor_kind: 'automation', dwell_bucket: 'ge15m' })], HEAD)).toBeNull()
    expect(evidenceFromRows([row({ source: 'github_review', actor_kind: 'bot', state: 'approved', dwell_bucket: null })], HEAD)).toBeNull()
  })

  it('counts a person GitHub review or review comment, but not a dismissed review', () => {
    expect(evidenceFromRows([row({ source: 'github_review', state: 'commented', dwell_bucket: null })], HEAD)).toBe('github_review')
    expect(evidenceFromRows([row({ source: 'github_review_comment', dwell_bucket: null })], HEAD)).toBe('github_review')
    expect(evidenceFromRows([row({ source: 'github_review', state: 'dismissed', dwell_bucket: null })], HEAD)).toBeNull()
  })

  it('binds the read to the head being merged', () => {
    expect(evidenceFromRows([row({ head_sha: 'older' })], HEAD)).toBeNull()
    expect(evidenceFromRows([row({ head_sha: null })], HEAD)).toBeNull()
    expect(evidenceFromRows([row({})], null)).toBeNull()
  })
})

describe('diffReadRefusal', () => {
  const need = { required: true, areas: ['sign-in'] }

  it('passes a change that needs no read, and a read one', () => {
    expect(diffReadRefusal({ required: false, areas: [] }, 'not_read')).toBeNull()
    expect(diffReadRefusal(need, 'read')).toBeNull()
  })

  it('refuses an unread high-risk change with the next step, never overridable', () => {
    expect(diffReadRefusal(need, 'not_read')).toEqual({
      code: 'DIFF_NOT_READ',
      message: 'Open the diff and read it before merging this change: it touches sign-in. A review on GitHub counts too.',
      overridable: false,
    })
  })

  it('fails closed when attention cannot be read', () => {
    const r = diffReadRefusal(need, 'unavailable')
    expect(r?.code).toBe('DIFF_READ_UNAVAILABLE')
    expect(r?.overridable).toBe(false)
    expect(r?.message).toContain('it touches sign-in')
  })

  it('names at most three areas', () => {
    expect(areaWords([])).toBe('a high-risk area')
    expect(areaWords(['a', 'b', 'c', 'd'])).toBe('a, b and c')
  })
})

describe('summarizeSupervision', () => {
  const d = (id: string, decision: string, kind: string, at = '2026-12-05T00:00:00Z') => ({ fix_attempt_id: id, decision, decided_by_kind: kind, decided_at: at })
  const a = (id: string, over: Partial<{ source: string; actor_kind: string; dwell_bucket: string | null; state: string | null; at: string }> = {}) => ({
    fix_attempt_id: id,
    source: 'console_view',
    actor_kind: 'person',
    dwell_bucket: 'lt5m',
    state: null,
    at: '2026-12-04T00:00:00Z',
    ...over,
  })

  it('counts shipped fixes no person read before the decision, deciders by kind, and regressions', () => {
    const s = summarizeSupervision(
      [d('f1', 'merged', 'person'), d('f2', 'folded', 'fold_agent'), d('f3', 'merged', 'mushi_policy'), d('f4', 'rejected', 'external'), d('f5', 'merged', 'person')],
      [
        a('f1'),
        a('f2', { dwell_bucket: 'lt1m' }),
        a('f3', { at: '2026-12-06T00:00:00Z' }),
        a('f5', { source: 'github_review', state: 'approved', dwell_bucket: null }),
      ],
      new Set(['f2', 'f4']),
    )
    expect(s).toEqual({ days: 30, shipped: 4, shippedUnread: 2, byKind: { person: 2, agent: 0, fold_agent: 1, mushi_policy: 1, external: 1 }, consoleUnverified: 0, regressed: 1, byAuthor: null })
  })

  // R4-2: a console session is no evidence of a person, and a console view is no proof of a read.
  it('counts an unverified console decision as external, and a console view as a read only for a verified fix', () => {
    const e = (id: string, kind: string, evidence: string) => ({ ...d(id, 'merged', kind), actor_evidence: evidence })
    const rows = [e('f1', 'person', 'person_verified'), e('f2', 'person', 'console_session'), e('f3', 'external', 'console_unverified'), e('f4', 'person', 'github_login')]
    const s = summarizeSupervision(rows, [a('f1'), a('f2'), a('f3'), a('f4', { source: 'github_review', state: 'approved', dwell_bucket: null })], null, null, new Set(['f1']))
    expect(s.byKind).toEqual({ person: 2, agent: 0, fold_agent: 0, mushi_policy: 0, external: 2 })
    expect(s.consoleUnverified).toBe(2)
    // f1: a verified fix's console view; f4: a GitHub review. f2 and f3's console views do not count.
    expect(s.shippedUnread).toBe(2)
  })

  it('says unknown, not zero, when attention or regressions cannot be read', () => {
    const s = summarizeSupervision([d('f1', 'merged', 'person')], null, null)
    expect(s.shippedUnread).toBeNull()
    expect(s.regressed).toBeNull()
  })
})

describe('Mushi check on a fold (a fold agent merging on GitHub)', () => {
  const policy = { ...QUALITY_POLICY_DEFAULTS, prCheckMode: 'block' as const, screensFloor: DEFAULT_SCREEN_FLOOR }
  const files = [{ filename: 'README.md', patch: ['@@ -0,0 +1,1 @@', '+x'].join('\n'), head: 'x' }]
  const id = '3f2c1a9e-0b7d-4c1e-9a55-0d9e8a7b6c5d'
  const fold = (diffRead: { need: { required: boolean; areas: string[] }; status: 'read' | 'not_read' | 'unavailable' } | null | undefined) =>
    evaluatePrCheck({ files, filesComplete: true, screens: { state: 'none', why: 'unused' }, policy, folded: [{ reportId: id, verdict: 'merge', explained: true, ...(diffRead === undefined ? {} : { diffRead }) }] })

  it('holds a fold carrying a high-risk member nobody read, with the next step', () => {
    const r = fold({ need: { required: true, areas: ['sign-in'] }, status: 'not_read' })
    expect(r.outcome).toBe('hold')
    expect(r.checks.find((c) => c.id === 'folded_fixes')).toMatchObject({
      status: 'fail',
      label: 'Folded fixes: 1 of 1 not read by a person',
      detail: expect.stringContaining('Open the diff and read it before merging this change: the fix for report 3f2c1a9e touches sign-in.'),
    })
    expect(fold({ need: { required: true, areas: ['sign-in'] }, status: 'unavailable' }).outcome).toBe('hold')
  })

  it('passes once the member was read, and leaves low-risk or unknown members to the other rules', () => {
    expect(fold({ need: { required: true, areas: ['sign-in'] }, status: 'read' }).outcome).toBe('pass')
    expect(fold({ need: { required: false, areas: [] }, status: 'not_read' }).outcome).toBe('pass')
    expect(fold(null).outcome).toBe('pass')
    expect(fold(undefined).outcome).toBe('pass')
  })
})

describe('isDiffReadDetail', () => {
  it('knows a refusal by its start, in the words queue rows carry now and before 2026-12-14', () => {
    expect(isDiffReadDetail('Mushi Mushi could not tell whether a person read this diff, so it does not merge it.')).toBe(true)
    expect(isDiffReadDetail('Mushi could not tell whether a person read this diff, so it does not merge it.')).toBe(true)
    expect(isDiffReadDetail('CI failed: build.')).toBe(false)
  })
})
