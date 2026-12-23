/**
 * FILE: packages/server/src/__tests__/outside-fix-undone.test.ts
 * PURPOSE: A pull request closes a report only when the report's change is in what was merged.
 *
 *          The real case (2026-12-22): a batch named a report when it opened, so it became that
 *          report's fix. Two hours later a commit took the change back out and the text moved the
 *          report to "Taken out". The merge still set the report to Fixed, with the bug live.
 *
 *          Runs adoption (outside-fix-pr.ts) and the merge (finalizeFixMerge) on one fake database,
 *          with GitHub answering as it would at merge time. Names and ids are made up.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ token: 't' as string | null }))
vi.mock('../../supabase/functions/_shared/operator-gate.ts', async (original) => ({ ...(await original<Record<string, unknown>>()), isOperatorProject: async () => true }))
vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/github.ts', () => ({
  fetchPullRequest: vi.fn(),
  markPullRequestReady: vi.fn(),
  updatePullRequestBranch: vi.fn(),
  installationIdForAttempt: vi.fn(async () => null),
  resolveProjectGithubToken: vi.fn(async () => h.token),
  parseGithubRepoUrl: (url: string | null | undefined) => {
    const m = /github\.com\/([^/\s]+)\/([^/\s#?]+)/.exec(url ?? '')
    return m ? { owner: m[1], repo: m[2] } : null
  },
}))
vi.mock('../../supabase/functions/_shared/plugins.ts', () => ({ dispatchPluginEventDetached: vi.fn(async () => undefined) }))
vi.mock('../../supabase/functions/_shared/team-notify.ts', () => ({ notifyTeamFixEvent: vi.fn(async () => undefined) }))
vi.mock('../../supabase/functions/_shared/report-status-notify.ts', () => ({ notifyReportStatusTransition: vi.fn(async () => undefined) }))
vi.mock('../../supabase/functions/_shared/integrations.ts', () => ({ resolveExternalIssue: vi.fn(async () => undefined) }))
vi.mock('../../supabase/functions/_shared/product-events.ts', () => ({ emitProductEvent: vi.fn(async () => undefined) }))
vi.mock('../../supabase/functions/_shared/sentry-resolve-back.ts', () => ({ resolveLinkedSentryIssues: vi.fn(async () => undefined) }))
vi.mock('../../supabase/functions/_shared/report-pipelines-close.ts', () => ({ closeReportPipelines: vi.fn(async () => undefined) }))

import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'
import { finalizeFixMerge } from '../../supabase/functions/_shared/fix-merge.ts'
import { adoptOutsideFixPr } from '../../supabase/functions/_shared/outside-fix-pr.ts'
import { decideFixingReport } from '../../supabase/functions/_shared/fix-loop-status.ts'
import { resetRolloutCache } from '../../supabase/functions/_shared/rollout.ts'
import { resolveLinkedSentryIssues } from '../../supabase/functions/_shared/sentry-resolve-back.ts'
import { notifyTeamFixEvent } from '../../supabase/functions/_shared/team-notify.ts'

const REPO = 'acme/camp'
const P = '11111111-1111-4111-8111-111111111111'
const R1 = 'aaaa1111-0000-4000-8000-000000000001'
const R2 = 'bbbb2222-0000-4000-8000-000000000002'
const PR = `https://github.com/${REPO}/pull/71`
const sha = (c: string) => c.repeat(40)

const RETRY = ['const [failed, setFailed] = useState(false)', 'if (failed) return <Retry onPress={reload} />', "setFailed(result.status === 'error')"]
const OTHER = ['const label = locale === "ja" ? "予約" : "Book"', 'return <a href={guideHref(locale)}>{label}</a>']
const patch = (lines: string[]) => ['@@ -1,1 +1,9 @@', ...lines.map((l) => `+${l}`)].join('\n')

interface Commit { sha: string; message: string; files?: Record<string, string[]>; merge?: boolean }
interface World { body: string; commits: Commit[]; final: Record<string, string[]>; down?: boolean; /** The pull request itself is refused. */ refused?: { status: number; message?: string; headers?: Record<string, string> }; /** This page of the commit list fails. */ badCommitPage?: number }
/** GitHub sends no patch for a picture. */
const PICTURE: string[] = []

/** GitHub as it answers once the pull request is merged. */
function github(w: World) {
  const files = (f: Record<string, string[]>) => Object.entries(f).map(([filename, lines]) => (lines.length > 0 ? { filename, changes: lines.length, patch: patch(lines) } : { filename, changes: 0 }))
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
    if (w.down) return json({ message: 'Server Error' }, 502)
    const path = new URL(String(url)).pathname.replace(`/repos/${REPO}`, '')
    if (path === '/pulls/71' && w.refused) return new Response(JSON.stringify({ message: w.refused.message ?? 'Not Found' }), { status: w.refused.status, headers: w.refused.headers })
    if (path === '/pulls/71') return json({ number: 71, state: 'closed', merged_at: '2026-12-22T15:46:43Z', title: 'fix: batch', body: w.body, html_url: PR, head: { ref: 'fix/reports', sha: sha('9') }, base: { ref: 'main' } })
    const page = Number(new URL(String(url)).searchParams.get('page') ?? 1)
    if (path === '/pulls/71/commits' && page === w.badCommitPage) return json({ message: 'Server Error' }, 502)
    if (path === '/pulls/71/commits') return json(w.commits.slice((page - 1) * 100, page * 100).map((c) => ({ sha: c.sha, commit: { message: c.message }, parents: c.merge ? [{ sha: sha('0') }, { sha: sha('8') }] : [{ sha: sha('0') }] })))
    if (path === '/pulls/71/files') return json(files(w.final))
    const one = w.commits.find((c) => path === `/commits/${c.sha}`)
    if (one) return json({ sha: one.sha, files: files(one.files ?? {}) })
    return json({}, 404)
  }))
}

const FIRST_BODY = `Fixes two reports.\n\nMushi report: ${R1}\nMushi report: ${R2}`

/** The first version of the pull request names both reports, so it becomes the fix of both. */
async function adopted(): Promise<FakeDb> {
  const db = makeFakeDb(
    {
      reports: [
        { id: R1, project_id: P, status: 'classified', source: 'widget', custom_metadata: null, reporter_token_hash: null },
        { id: R2, project_id: P, status: 'classified', source: 'widget', custom_metadata: null, reporter_token_hash: null },
      ],
      fix_attempts: [],
      fix_events: [],
      usage_events: [],
      project_settings: [{ project_id: P, release_ring: 0 }],
      release_flags: [],
    },
    { autoId: true, uniques: { fix_events: ['dedupe_key'] } },
  )
  const res = await adoptOutsideFixPr(
    db as never,
    { action: 'opened', repository: { full_name: REPO }, pull_request: { html_url: PR, number: 71, draft: false, body: FIRST_BODY, head: { ref: 'fix/reports', sha: sha('1'), repo: { full_name: REPO } } } },
    async () => [P],
  )
  expect(res.adopted.map((a) => a.reportId)).toEqual([R1, R2])
  return db
}

const attemptOf = (db: FakeDb, report: string) => db.tables.fix_attempts!.find((a) => a.report_id === report)!
const statusOf = (db: FakeDb, report: string) => db.tables.reports!.find((r) => r.id === report)!.status
const merge = (db: FakeDb, report: string) =>
  finalizeFixMerge(db as never, attemptOf(db, report) as never, { prUrl: PR, prNumber: 71, repository: REPO, mergedAt: new Date(Date.now() - 60_000).toISOString(), source: 'github_webhook' })
const eventsOf = (db: FakeDb, report: string) => (db.tables.fix_events ?? []).filter((e) => e.fix_attempt_id === attemptOf(db, report).id)

const FIX_1: Commit = { sha: sha('a'), message: 'fix(pay): a failed lookup offers a retry\n\nMushi: aaaa1111', files: { 'src/pay.tsx': RETRY } }
const FIX_2: Commit = { sha: sha('b'), message: `fix(guide): the link keeps the language\n\nMushi report: ${R2}`, files: { 'src/guide.tsx': OTHER } }
const TAKE_OUT: Commit = { sha: sha('9'), message: 'revert: take one fix with an unfinished review out of this batch', files: {} }

beforeEach(() => {
  h.token = 't'
  resetRolloutCache()
  vi.clearAllMocks()
})

describe('a fix taken back out before the merge', () => {
  const world: World = {
    body: `Fixes one report.\n\nMushi report: ${R2}\n\n## Taken out\n\nThe fix for aaaa1111 was in the first version. Its code is reverted here and that report stays open.`,
    commits: [FIX_1, FIX_2, TAKE_OUT],
    final: { 'src/guide.tsx': OTHER },
  }

  it('leaves its report open, says why, and closes the report whose change is in', async () => {
    const db = await adopted()
    github(world)
    await merge(db, R1)
    await merge(db, R2)

    expect(statusOf(db, R1)).toBe('classified')
    expect(statusOf(db, R2)).toBe('fixed')
    const why = eventsOf(db, R1)
    expect(why).toHaveLength(1)
    expect(why[0]).toMatchObject({ kind: 'pr_state_changed', status: 'fail', label: 'Merged without this fix' })
    expect(String(why[0]!.detail)).toContain('#71')
    expect(String(why[0]!.detail)).toContain('says this fix is not in it')
  })

  it('counts nothing as a merged fix: no usage, no notice, no outside issue resolved', async () => {
    const db = await adopted()
    github(world)
    const res = await merge(db, R1)
    expect(res).toEqual({ justMerged: false, reportStatus: 'classified' })
    expect(attemptOf(db, R1)).toMatchObject({ status: 'cancelled', pr_url: null, pr_number: null, pr_state: null })
    expect(attemptOf(db, R1).merged_at ?? null).toBeNull()
    expect(db.tables.usage_events).toEqual([])
    expect(resolveLinkedSentryIssues).not.toHaveBeenCalled()
    expect(notifyTeamFixEvent).not.toHaveBeenCalled()
  })

  it('a second look at the same merge changes nothing', async () => {
    const db = await adopted()
    github(world)
    const seen = { ...attemptOf(db, R1) }
    await merge(db, R1)
    await finalizeFixMerge(db as never, seen as never, { prUrl: PR, prNumber: 71, source: 'ci_sync' })
    expect(statusOf(db, R1)).toBe('classified')
    expect(eventsOf(db, R1)).toHaveLength(1)
  })

  it('a later pull request can become the fix', async () => {
    const db = await adopted()
    github(world)
    await merge(db, R1)
    const next = await adoptOutsideFixPr(
      db as never,
      { action: 'opened', repository: { full_name: REPO }, pull_request: { html_url: `https://github.com/${REPO}/pull/80`, number: 80, body: `Mushi report: ${R1}`, head: { ref: 'fix/retry', sha: sha('7'), repo: { full_name: REPO } } } },
      async () => [P],
    )
    expect(next.adopted.map((a) => a.reportId)).toEqual([R1])
  })

  it('a report in Fixing goes back with the next sweep: nothing live is behind it, and no merge', async () => {
    const db = await adopted()
    github(world)
    await merge(db, R1)
    const verdict = decideFixingReport({ report: { status: 'fixing', updated_at: '2026-12-01T00:00:00Z', processing_error: null }, attempts: [attemptOf(db, R1)] as never, now: new Date() })
    expect(verdict.action).toBe('revert')
  })
})

describe('what the pull request text and its commits must show', () => {
  const both = { 'src/pay.tsx': RETRY, 'src/guide.tsx': OTHER }
  const close = async (w: World) => {
    const db = await adopted()
    github(w)
    await merge(db, R1)
    return { status: statusOf(db, R1), why: String(eventsOf(db, R1)[0]?.detail ?? '') }
  }

  it('named, and its lines are in the final diff: Fixed', async () => {
    expect((await close({ body: FIRST_BODY, commits: [FIX_1, FIX_2], final: both })).status).toBe('fixed')
  })

  it('named, no commit names a report and nothing was taken back: Fixed, as before', async () => {
    const plain = { ...FIX_1, message: 'fix(pay): a failed lookup offers a retry' }
    expect((await close({ body: `Mushi report: ${R1}`, commits: [plain], final: { 'src/pay.tsx': RETRY } })).status).toBe('fixed')
  })

  it('the text still names it, but a later commit removed its lines without saying so', async () => {
    const res = await close({ body: FIRST_BODY, commits: [FIX_1, FIX_2, { sha: sha('9'), message: 'chore: tidy up' }], final: { 'src/guide.tsx': OTHER } })
    expect(res.status).toBe('classified')
    expect(res.why).toContain('0 of 3')
  })

  it('a merge of the main branch that names the report through the branch name is not its fix', async () => {
    const mergeMain: Commit = { sha: sha('d'), merge: true, message: `Merge branch 'main' into fix/${R1}`, files: { 'src/other.ts': ['const fromMain = 1', 'const alsoFromMain = 2', 'const andThis = 3', 'const andThat = 4'] } }
    expect((await close({ body: FIRST_BODY, commits: [FIX_1, FIX_2, mergeMain], final: both })).status).toBe('fixed')
  })

  it('git revert of its commit', async () => {
    const res = await close({ body: FIRST_BODY, commits: [FIX_1, FIX_2, { sha: sha('9'), message: `Revert "fix(pay): a failed lookup offers a retry"\n\nThis reverts commit ${FIX_1.sha}.` }], final: { 'src/guide.tsx': OTHER } })
    expect(res.status).toBe('classified')
    expect(res.why).toContain('later commit')
  })

  it('reverted, then done again in another way: Fixed', async () => {
    const again: Commit = { sha: sha('c'), message: 'fix(pay): the retry sits in the sheet\n\nMushi: aaaa1111', files: { 'src/sheet.tsx': RETRY } }
    const res = await close({ body: FIRST_BODY, commits: [FIX_1, FIX_2, { sha: sha('9'), message: `Revert "x"\n\nThis reverts commit ${FIX_1.sha}.` }, again], final: { 'src/sheet.tsx': RETRY, 'src/guide.tsx': OTHER } })
    expect(res.status).toBe('fixed')
  })

  it('something was taken back out and no commit says for which report: open', async () => {
    const plain = { ...FIX_1, message: 'fix(pay): a failed lookup offers a retry' }
    const res = await close({ body: FIRST_BODY, commits: [plain, TAKE_OUT], final: { 'src/guide.tsx': OTHER } })
    expect(res.status).toBe('classified')
    expect(res.why).toContain('no commit says')
  })

  // Nothing to compare is not proof: a picture, or a file too large for a patch.
  it('its commit changes only a picture: Fixed while the picture is in the final diff, open when it is gone', async () => {
    const picture: Commit = { sha: sha('a'), message: 'fix(pay): the right card picture\n\nMushi: aaaa1111', files: { 'public/card.webp': PICTURE } }
    const tidy: Commit = { sha: sha('9'), message: 'chore: tidy up' }
    expect((await close({ body: FIRST_BODY, commits: [picture, FIX_2], final: { 'public/card.webp': PICTURE, 'src/guide.tsx': OTHER } })).status).toBe('fixed')
    const gone = await close({ body: FIRST_BODY, commits: [picture, FIX_2, tidy], final: { 'src/guide.tsx': OTHER } })
    expect(gone.status).toBe('classified')
    expect(gone.why).toContain('files of this fix')
  })

  it('an empty commit that names it proves nothing', async () => {
    const empty: Commit = { sha: sha('a'), message: 'fix(pay): note\n\nMushi: aaaa1111' }
    expect((await close({ body: FIRST_BODY, commits: [empty, FIX_2], final: { 'src/guide.tsx': OTHER } })).status).toBe('classified')
  })

  // A rebase can drop the commit with no revert to show for it.
  it('the commits name the other listed report and not this one: open', async () => {
    const res = await close({ body: FIRST_BODY, commits: [FIX_2], final: { 'src/guide.tsx': OTHER } })
    expect(res.status).toBe('classified')
    expect(res.why).toContain('name other reports')
  })

  it('a report someone closed meanwhile is not called open', async () => {
    const db = await adopted()
    db.tables.reports!.find((r) => r.id === R1)!.status = 'dismissed'
    github({ body: `Mushi report: ${R2}`, commits: [FIX_1, FIX_2], final: both })
    await merge(db, R1)
    expect(statusOf(db, R1)).toBe('dismissed')
    expect(String(attemptOf(db, R1).error)).not.toContain('stays open')
  })

  it('the text no longer names it', async () => {
    const res = await close({ body: `Mushi report: ${R2}`, commits: [FIX_1, FIX_2], final: both })
    expect(res.status).toBe('classified')
    expect(res.why).toContain('no longer names')
  })

  it('named at the end and under "Not included": the text disagrees with itself, so open', async () => {
    const res = await close({ body: `## Not included\n\n- aaaa1111: waits for its own review\n\n## Reports\n\nMushi report: ${R1}`, commits: [FIX_1], final: both })
    expect(res.status).toBe('classified')
  })
})

describe('GitHub cannot be read at the merge', () => {
  it('closes nothing, drops nothing, and the next check decides', async () => {
    const db = await adopted()
    github({ body: FIRST_BODY, commits: [], final: {}, down: true })
    attemptOf(db, R1).pr_state = 'merged' // the webhook wrote it a moment ago
    expect(await merge(db, R1)).toEqual({ justMerged: false, reportStatus: 'classified' })
    const a = attemptOf(db, R1)
    // ci-sync reads rows whose state is unknown, open or draft: a "merged" one would never be read again.
    expect(a).toMatchObject({ pr_url: PR, pr_state: null, status: 'completed' })
    expect(eventsOf(db, R1)).toEqual([])
    const verdict = decideFixingReport({ report: { status: 'fixing', updated_at: '2026-12-01T00:00:00Z', processing_error: null }, attempts: [{ ...a, completed_at: new Date().toISOString() }] as never, now: new Date() })
    expect(verdict.action).toBe('keep')

    github({ body: FIRST_BODY, commits: [FIX_1], final: { 'src/pay.tsx': RETRY } })
    await merge(db, R1)
    expect(statusOf(db, R1)).toBe('fixed')
  })

  it('no GitHub access counts as not read', async () => {
    const db = await adopted()
    h.token = null
    github({ body: FIRST_BODY, commits: [FIX_1], final: { 'src/pay.tsx': RETRY } })
    await merge(db, R1)
    expect(statusOf(db, R1)).toBe('classified')
    expect(attemptOf(db, R1).pr_url).toBe(PR)
    // It could stay like this for good, so the timeline says why, once.
    await merge(db, R1)
    expect(eventsOf(db, R1)).toHaveLength(1)
    expect(eventsOf(db, R1)[0]).toMatchObject({ kind: 'pr_state_changed', status: 'pending', label: 'Merge not checked' })
  })

  // The undo sits on the page that failed: a list cut short must not read as "nothing was taken back".
  it('a commit list that is only partly read counts as not read', async () => {
    const db = await adopted()
    const plain = Array.from({ length: 100 }, (_, i): Commit => ({ sha: i.toString(16).padStart(40, 'c'), message: `chore: step ${i}` }))
    const world: World = { body: FIRST_BODY, commits: [...plain, TAKE_OUT], final: { 'src/guide.tsx': OTHER } }
    github({ ...world, badCommitPage: 2 })
    expect(await merge(db, R1)).toEqual({ justMerged: false, reportStatus: 'classified' })
    expect(attemptOf(db, R1).pr_url).toBe(PR)
    expect(eventsOf(db, R1)).toEqual([])
    github(world)
    await merge(db, R1)
    expect(statusOf(db, R1)).toBe('classified')
    expect(eventsOf(db, R1)[0]).toMatchObject({ status: 'fail', label: 'Merged without this fix' })
  })

  it.each([
    [404, 'Not Found'],
    [403, 'Resource not accessible by integration'],
    [401, 'Bad credentials'],
  ])('a pull request GitHub refuses with %i is said on the timeline, once', async (status, message) => {
    const db = await adopted()
    github({ body: FIRST_BODY, commits: [], final: {}, refused: { status, message } })
    await merge(db, R1)
    await merge(db, R1)
    expect(statusOf(db, R1)).toBe('classified')
    expect(attemptOf(db, R1).pr_url).toBe(PR)
    expect(eventsOf(db, R1)).toHaveLength(1)
    expect(eventsOf(db, R1)[0]).toMatchObject({ kind: 'pr_state_changed', status: 'pending', label: 'Merge not checked' })
  })

  it.each([
    ['a used-up quota', { status: 403, message: 'API rate limit exceeded', headers: { 'x-ratelimit-remaining': '0' } }],
    ['too many calls at once', { status: 403, message: 'You have exceeded a secondary rate limit', headers: { 'retry-after': '60' } }],
    ['too many requests', { status: 429, message: 'Too Many Requests' }],
    ['a server error', { status: 503, message: 'Unavailable' }],
  ])('%s passes by itself, so it stays silent', async (_name, refused) => {
    const db = await adopted()
    github({ body: FIRST_BODY, commits: [], final: {}, refused })
    await merge(db, R1)
    expect(attemptOf(db, R1).pr_url).toBe(PR)
    expect(eventsOf(db, R1)).toEqual([])
  })
})
