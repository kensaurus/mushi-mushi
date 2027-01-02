// A merge past a hold: what and why is stored only in the audit log. The bug and its timeline say it, to
// whoever may read that log and to nobody else (ADR 0090).
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb } from './__stubs__/fake-supabase.ts'

const access = vi.hoisted(() => ({ roles: {} as Record<string, string> }))
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => ({}) }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({ jwtAuth: () => undefined }))
vi.mock('../../supabase/functions/_shared/audit-required.ts', () => ({ requireAudit: async () => null }))
vi.mock('../../supabase/functions/api/shared.ts', () => ({
  callerProjectIds: async () => [],
  dbError: () => null,
  isProjectAdmin: () => false,
  resolveOwnedProject: async () => ({}),
  userCanAccessProject: async (_db: unknown, user: string) => ({ allowed: user in access.roles, role: access.roles[user] ?? null }),
}))

import { auditReaderOf } from '../../supabase/functions/api/routes/audit-trail.ts'
import { loadMergeOverride, mergeOverrideOf, openPointsOf, type MergeAuditRow } from '../../supabase/functions/_shared/merge-override.ts'
import { synthesizeFixTimeline, withMergeOverride } from '../../supabase/functions/_shared/fix-timeline.ts'

const OWNER = '11111111-1111-4111-8111-111111111111'
const MEMBER = '22222222-2222-4222-8222-222222222222'
const MERGED = '2026-10-25T06:04:31.000Z'
const row = (over: Partial<MergeAuditRow> = {}, meta: Record<string, unknown> = {}) => ({
  id: 'a1', project_id: 'p1', action: 'fix.merge', actor_id: OWNER, actor_email: 'sam@example.test', actor_type: 'user', resource_id: 'f1', created_at: '2026-10-25T06:04:32.000Z',
  metadata: { review_state: 'hold', review_override: true, override_reason: 'Checked by hand on a phone', auth_method: 'jwt', ...meta }, ...over,
})
const dbOf = (rows: unknown[], keys: unknown[] = []) =>
  makeFakeDb({ audit_logs: rows as never, project_api_keys: keys as never }) as never
const fix = { projectId: 'p1', attemptIds: ['f1'], mergedAt: MERGED }
const ctx = (v: Record<string, unknown>) => ({ get: (k: string) => v[k] }) as never

beforeEach(() => { access.roles = { [OWNER]: 'owner', [MEMBER]: 'member' } })

describe('what a merge past a gate says', () => {
  it('names the hold, the rights it took and the reason, never a name or a mail address', async () => {
    expect(await loadMergeOverride(dbOf([row()]), fix, { rows: 'all' })).toEqual({
      said: 'Merged over a hold by an account with owner or admin rights', reason: 'Checked by hand on a phone', at: '2026-10-25T06:04:32.000Z',
    })
  })

  it('tells an account from a rule, old rows too', () => {
    const said = (over: Partial<MergeAuditRow>, meta: Record<string, unknown> = {}) => mergeOverrideOf(row(over, meta))?.said
    expect(said({ actor_type: 'system' }, { auth_method: 'service' })).toBe('Merged over a hold by a rule of Mushi Mushi')
    expect(said({}, { auth_method: undefined })).toBe('Merged over a hold by an account with owner or admin rights')
  })

  it('names what was passed: another verdict, no review yet, failed checks', () => {
    const said = (metadata: Record<string, unknown>) => mergeOverrideOf(row({ metadata: { auth_method: 'jwt', ...metadata } }))?.said ?? null
    expect(said({ review_override: true, review_state: 'stale' })).toBe('Merged over an AI review of an older commit by an account with owner or admin rights')
    expect(said({ merged_before_review: true })).toBe('Merged before its AI review was done')
    expect(said({ gate_overrides: ['CI_FAILED', 'PR_CHECK'] })).toBe('Merged over 2 failed checks by an account with owner or admin rights')
    expect(said({ review_state: 'merge' })).toBeNull()
  })

  it('finds a fix that went out in a pull request merged from the Pull requests page, and no other app’s', async () => {
    const pr = row({ resource_id: 'acme/app#12' }, { fix_attempt_ids: ['f1', 'f2'] })
    expect((await loadMergeOverride(dbOf([{ ...pr, action: 'pull_request.merged' }]), fix, { rows: 'all' }))?.said).toBe('Merged over a hold by an account with owner or admin rights')
    expect(await loadMergeOverride(dbOf([{ ...row(), project_id: 'p2' }]), fix, { rows: 'all' })).toBeNull()
    expect(await loadMergeOverride(dbOf([row({ resource_id: 'f9' })]), fix, { rows: 'all' })).toBeNull()
  })
})

describe('what the AI review still asked for at the merge', () => {
  const review = (over: Record<string, unknown> = {}) => ({
    id: 'r1', project_id: 'p1', fix_attempt_id: 'f1', head_sha: 'abc', reviewed_at: '2026-10-25T05:00:00.000Z',
    findings: [{ severity: 'minor', issue: 'A name is misspelt.' }, { severity: 'blocker', issue: 'The cart loses its items.' }], removes_behavior: ['The gift note'], needs_human_decision: 'Keep the old prices?', ...over,
  })
  const points = async (reviews: unknown[], meta: Record<string, unknown> = {}, reader: Parameters<typeof loadMergeOverride>[2] = { rows: 'all' }) =>
    (await loadMergeOverride(makeFakeDb({ audit_logs: [row({}, { merged_head_sha: 'abc', ...meta })] as never, fix_reviews: reviews as never }) as never, fix, reader))?.points

  it('comes with the reason: the decision, the findings by weight, then what users lose', async () => {
    expect(await points([review()])).toEqual([
      { kind: 'decision', text: 'Keep the old prices?' }, { kind: 'blocker', text: 'The cart loses its items.' }, { kind: 'minor', text: 'A name is misspelt.' }, { kind: 'removes', text: 'The gift note' },
    ])
  })

  it('finds the review of a combined fix on its lead', async () => {
    expect(await points([review({ fix_attempt_id: 'lead' })], { fix_attempt_ids: ['lead', 'f1'] })).toHaveLength(4)
  })

  it('says nothing when the stored review is about another commit, came after the merge, or belongs to another app', async () => {
    expect(await points([review({ head_sha: 'def' })])).toBeUndefined()
    expect(await points([review({ reviewed_at: '2026-10-25T07:00:00.000Z' })])).toBeUndefined()
    expect(await points([review({ project_id: 'p2' })])).toBeUndefined()
    expect(await points([review()], { merged_head_sha: null })).toBeUndefined()
    // Failed checks were passed, not the review.
    expect(await points([review()], { review_override: undefined, gate_overrides: ['CI_FAILED'] })).toBeUndefined()
    expect(await points([review()], {}, { rows: 'none' })).toBeUndefined()
  })

  it('leaves out what has no words', () => {
    expect(openPointsOf({ findings: [null, { severity: 'major' }, { severity: 'odd', issue: 'x' }], removes_behavior: 'x', needs_human_decision: ' ' })).toEqual([])
  })
})

describe('who reads it: the audit log’s own rule', () => {
  it('owners read every row, other members only what they did, strangers nothing', async () => {
    const db = dbOf([row()])
    const as = async (user: string) => loadMergeOverride(db, fix, await auditReaderOf(ctx({ authMethod: 'jwt' }), db, user, 'p1'))
    expect(await as(OWNER)).not.toBeNull()
    expect(await as(MEMBER)).toBeNull()
    expect(await as('33333333-3333-4333-8333-333333333333')).toBeNull()
    const own = dbOf([row({ actor_id: MEMBER })])
    expect(await loadMergeOverride(own, fix, await auditReaderOf(ctx({ authMethod: 'jwt' }), own, MEMBER, 'p1'))).not.toBeNull()
  })

  it('a key reads what its maker may read, not what the app’s owner may', async () => {
    const db = dbOf([row()], [{ id: 'k-owner', created_by: OWNER }, { id: 'k-member', created_by: MEMBER }, { id: 'k-old', created_by: null }])
    // Every one of these keys carries the owner's user id.
    const as = async (apiKeyId: string) => loadMergeOverride(db, fix, await auditReaderOf(ctx({ authMethod: 'apiKey', apiKeyId }), db, OWNER, 'p1'))
    expect(await as('k-owner')).not.toBeNull()
    expect(await as('k-member')).toBeNull()
    expect(await as('k-old')).toBeNull()
  })
})

describe('the fix timeline', () => {
  const base = { status: 'completed', created_at: MERGED, started_at: MERGED, completed_at: MERGED, branch: 'b', commit_sha: 'abcdef123', pr_url: 'https://example.test/pull/1', pr_number: 1, pr_state: 'merged', merged_at: MERGED, files_changed: [], lines_changed: 1, llm_model: null, check_run_status: null, check_run_conclusion: null, check_run_updated_at: null, error: null }
  const events = synthesizeFixTimeline(null, base)
  const override = { said: 'Merged over a hold by an account with owner or admin rights', reason: 'Checked by hand', at: MERGED }

  it('says it on the merge itself, once', () => {
    const out = withMergeOverride(events, override)
    expect(out).toHaveLength(events.length)
    expect(out.filter((e) => e.kind === 'pr_state_changed')).toEqual([expect.objectContaining({ label: 'Merged over a hold by an account with owner or admin rights', detail: 'Checked by hand', status: 'ok' })])
  })

  it('leaves a merge that passed its gates as it was, and adds the merge when no row has it', () => {
    expect(withMergeOverride(events, null)).toBe(events)
    const without = events.filter((e) => e.kind !== 'pr_state_changed')
    expect(withMergeOverride(without, { ...override, reason: null }).at(-1)).toMatchObject({ label: 'Merged over a hold by an account with owner or admin rights', detail: 'No reason was stored.' })
  })
})
