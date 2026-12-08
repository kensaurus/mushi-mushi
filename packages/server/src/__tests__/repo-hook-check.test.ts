/**
 * FILE: repo-hook-check.test.ts
 * PURPOSE: ADR 0131 N3/N4, live walk 2026-12-08 (yen-yen report 2c2c9046). The bug page said "Fix
 *          failed. The details are below." with Try again, while the reason sat in a closed
 *          disclosure and the repo's own pre-push check (knip-all) had refused the fixes of 7 bugs.
 *          The reason now sits on the status line; when the same check refused other bugs' fixes,
 *          the main action is the check, not Try again.
 */
import { describe, expect, it } from 'vitest'
import { hookCheckNames, isHookFailure, repoCheckBlocks } from '../../supabase/functions/_shared/repo-hook-check.ts'
import { humanizeFixError } from '../../supabase/functions/_shared/humanize-error.ts'
import { deriveBugState, type BugStateReport } from '../../supabase/functions/_shared/bug-state.ts'
import { deriveReportFixTruth, type TruthAttempt } from '../../supabase/functions/_shared/fix-report-truth.ts'
import { loadRepoCheckBlocks } from '../../supabase/functions/_shared/fix-report-truth-load.ts'
import { waitingCause } from '../../supabase/functions/_shared/stuck-causes.ts'
import { createFakeDb } from './__stubs__/fake-query-recorder.ts'

/** The stored error of the live attempt (daf6dfc5), word for word. */
const LIVE = "mushi work: git push failed: the repo's pre-push hook refused the change: hook steps failed: knip-all. knip-all: Unused files (16) | Unused dependencies (3) | Unused exports (1) | ELIFECYCLE  Command failed with exit code 1."
const AUTH = 'mushi work: git push failed: remote: Permission to acme/app.git denied to bot.'

const PERSON: BugStateReport = { status: 'classified', source: 'widget', confidence: 0.9, diagnosed: true }

function attempt(over: Partial<TruthAttempt> = {}): TruthAttempt {
  return { id: 'a1', report_id: 'r1', status: 'failed', created_at: '2026-12-05T09:48:27Z', pr_url: null, ...over }
}

function stateOf(attempts: TruthAttempt[], repoCheck: Parameters<typeof deriveBugState>[0]['repoCheck'] = null) {
  const truth = deriveReportFixTruth({ reportId: 'r1', report: { id: 'r1', status: 'classified' }, attempts })
  return deriveBugState({ report: PERSON, truth, attempts, repoCheck })
}

describe('the humanized reason (both copies, check:humanize-parity)', () => {
  it('names the repo hook check instead of blaming GitHub sign-in', () => {
    const h = humanizeFixError(LIVE)!
    expect(h.title).toBe("Your repo's own push check stopped the fix: knip-all.")
    expect(h.hint).not.toMatch(/gh auth/)
    expect(h.title).not.toMatch(/Unused files/)
  })

  it('keeps a plain refused push as the sign-in case', () => {
    expect(humanizeFixError(AUTH)!.title).toBe("The local worker couldn't push the fix branch.")
  })

  it('a pre-commit hook says commit, and many checks are summed up', () => {
    expect(humanizeFixError('git commit failed: hook steps failed: lint, test, typecheck. lint: 3 errors')!.title).toBe(
      "Your repo's own commit check stopped the fix: lint, test and 1 more.",
    )
  })
})

describe('repoCheckBlocks: evidence, never a guess', () => {
  const rows = [
    { report_id: 'r1', error: LIVE, created_at: '2026-12-05T09:48:27Z' },
    { report_id: 'r2', error: LIVE, created_at: '2026-12-01T00:00:00Z' },
    { report_id: 'r2', error: LIVE, created_at: '2026-12-02T00:00:00Z' },
    { report_id: 'r3', error: 'git push failed: hook steps failed: knip-all, lint. x', created_at: '2026-11-30T22:09:30Z' },
    { report_id: 'r4', error: 'hook steps failed: lint, knip-all. x', created_at: '2026-11-29T00:00:00Z' },
  ]

  it('counts other bugs refused by the same checks, in any order, and the earliest refusal', () => {
    const out = repoCheckBlocks(new Map([['r1', { status: 'failed', error: LIVE }], ['r3', { status: 'failed', error: rows[3]!.error }]]), rows)
    expect(out.get('r1')).toEqual({ checks: ['knip-all'], others: 1, since: '2026-12-01T00:00:00Z' })
    expect(out.get('r3')).toEqual({ checks: ['knip-all', 'lint'], others: 1, since: '2026-11-29T00:00:00Z' })
  })

  it('a check that refused only this bug is no evidence', () => {
    expect(repoCheckBlocks(new Map([['r1', { status: 'failed', error: LIVE }]]), [rows[0]!]).size).toBe(0)
  })

  it('a report whose newest attempt did not fail on a hook is left out', () => {
    expect(repoCheckBlocks(new Map([['r9', { status: 'completed', error: LIVE }], ['r8', { status: 'failed', error: 'Agent exited 1' }]]), rows).size).toBe(0)
  })

  it('one hook regex for the Pipeline groups too', () => {
    expect(isHookFailure(LIVE)).toBe(true)
    expect(hookCheckNames(LIVE)).toEqual(['knip-all'])
    expect(waitingCause({ prs: 0, newest: { id: 'a', status: 'failed', pr_url: null, pr_state: null, merged_at: null, error: LIVE, created_at: 'x', completed_at: null } })).toBe('repo_check')
  })
})

describe('the bug status line', () => {
  it('says the reason instead of "the details are below", and keeps Try again with no evidence', () => {
    const s = stateOf([attempt({ error: LIVE })])
    expect(s.state).toBe('fix_failed')
    expect(s.line).toBe("Your repo's own push check (knip-all) stopped this fix before it opened a pull request.")
    expect(s.line).not.toMatch(/below/)
    expect(s.action).toEqual({ kind: 'retry', label: 'Try again' })
    expect(s.repo_check).toBeUndefined()
  })

  it('when the same check refused other bugs, the check is the main action (state and counts unchanged)', () => {
    const block = { checks: ['knip-all'], others: 6, since: '2026-11-30T22:09:30Z' }
    const s = stateOf([attempt({ error: LIVE })], block)
    expect(s.state).toBe('fix_failed')
    expect(s.label).toBe('Fix failed')
    expect(s.action).toEqual({ kind: 'triage', label: 'See the failing check' })
    expect(s.line).toContain('and the fixes of 6 other bugs')
    expect(s.line).toContain('until that check passes in your repo: fix it there first')
    expect(s.line).not.toMatch(/every fix/)
    expect(s.repo_check).toEqual(block)
  })

  it('any other known failure carries its plain reason, never the raw log', () => {
    const s = stateOf([attempt({ error: AUTH })])
    expect(s.line).toBe("The last fix attempt failed before it opened a pull request. The local worker couldn't push the fix branch.")
    expect(s.line).not.toContain('Permission to')
  })

  it('an unknown failure says only that it failed', () => {
    expect(stateOf([attempt({ error: 'Agent exited 1' })]).line).toBe('The last fix attempt failed before it opened a pull request.')
  })
})

describe('loadRepoCheckBlocks (one bounded read, empty on error)', () => {
  const attempts = new Map([['r1', [{ ...attempt({ error: LIVE }), project_id: 'p1' }]]])

  it('reads the project\'s recent hook-refused runs once and returns the evidence', async () => {
    const { db, queries } = createFakeDb(() => ({
      data: [
        { report_id: 'r1', project_id: 'p1', error: LIVE, created_at: '2026-12-05T09:48:27Z' },
        { report_id: 'r7', project_id: 'p1', error: LIVE, created_at: '2026-12-03T00:00:00Z' },
      ],
    }))
    const out = await loadRepoCheckBlocks(db as never, attempts, new Date('2026-12-08T00:00:00Z'))
    expect(out.get('r1')).toMatchObject({ others: 1, checks: ['knip-all'] })
    expect(queries).toHaveLength(1)
    expect(queries[0]!.filters.map((f) => f.method)).toEqual(expect.arrayContaining(['in', 'eq', 'gte', 'ilike']))
  })

  it('reads nothing when no newest attempt is a hook failure', async () => {
    const { db, queries } = createFakeDb(() => ({ data: [] }))
    const out = await loadRepoCheckBlocks(db as never, new Map([['r1', [{ ...attempt({ error: 'Agent exited 1' }), project_id: 'p1' }]]]))
    expect(out.size).toBe(0)
    expect(queries).toHaveLength(0)
  })

  it('a failed read leaves the bug as before', async () => {
    const { db } = createFakeDb(() => ({ data: null, error: { message: 'down' } }))
    expect((await loadRepoCheckBlocks(db as never, attempts)).size).toBe(0)
  })
})
