/**
 * FILE: packages/server/src/__tests__/bug-guards-reader.test.ts
 * PURPOSE: ADR 0129, r13 (pipeline-rethink review 2): a pure `git mv` of a guard. GitHub's compare
 *          answer gives such a file NO `patch` key at all (never `patch: ''`) and `changes: 0`. Read
 *          through the real reader (filesFromCompare) it must be followed, not make the whole pull
 *          request "Not checked". A rename with edits GitHub did not send stays Not checked.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => { throw new Error('no real db') } }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))

let filesFromCompare: typeof import('../../supabase/functions/_shared/pr-check-github.ts')['filesFromCompare']
let guardsItem: typeof import('../../supabase/functions/_shared/bug-guards.ts')['guardsItem']
let evaluatePrCheck: typeof import('../../supabase/functions/_shared/pr-check.ts')['evaluatePrCheck']
let QUALITY_POLICY_DEFAULTS: typeof import('../../supabase/functions/_shared/quality-gate.ts')['QUALITY_POLICY_DEFAULTS']
beforeAll(async () => {
  ;({ filesFromCompare } = await import('../../supabase/functions/_shared/pr-check-github.ts'))
  ;({ guardsItem } = await import('../../supabase/functions/_shared/bug-guards.ts'))
  ;({ evaluatePrCheck } = await import('../../supabase/functions/_shared/pr-check.ts'))
  ;({ QUALITY_POLICY_DEFAULTS } = await import('../../supabase/functions/_shared/quality-gate.ts'))
})

const guards = [{ id: 'g1', reportId: '11111111-2222-4333-8444-555555555555', testPath: 'src/draft.test.ts', reportTitle: 'Draft lost' }]
/** GitHub's compare answer for a pure rename: no `patch` key, 0 changes. */
const pureMove = { filename: 'tests/draft.test.ts', previous_filename: 'src/draft.test.ts', status: 'renamed', additions: 0, deletions: 0, changes: 0 }

describe('a pure git mv of a guard, as GitHub sends it', () => {
  it('the reader keeps the 0 changes and gives no patch', () => {
    const read = filesFromCompare({ files: [pureMove] })!
    expect(read.files[0]).toEqual({ filename: 'tests/draft.test.ts', status: 'renamed', patch: null, previous_filename: 'src/draft.test.ts', changes: 0 })
  })

  it('the guards item follows it, and the pull request is not "Not checked" because of it', () => {
    const read = filesFromCompare({ files: [pureMove] })!
    const item = guardsItem(read.files, guards, { agentPr: true })
    expect(item).toMatchObject({ status: 'pass', evidence: { renamed: [{ guardId: 'g1', from: 'src/draft.test.ts', to: 'tests/draft.test.ts' }] } })
    const check = evaluatePrCheck({
      files: read.files.map((f) => ({ ...f, head: null })),
      filesComplete: true,
      screens: { state: 'none', why: 'no capture' },
      policy: QUALITY_POLICY_DEFAULTS,
      guards: { agentPr: true, live: guards },
    })
    expect(check.checks.find((c) => c.id === 'guards')?.status).toBe('pass')
    expect(check.reasons.join(' ')).not.toContain('GitHub sent no diff')
  })

  it('a rename with edits GitHub did not send stays Not checked', () => {
    const read = filesFromCompare({ files: [{ ...pureMove, additions: 4, deletions: 2, changes: 6 }] })!
    expect(guardsItem(read.files, guards, { agentPr: true }).status).toBe('not_checked')
  })
})
