/**
 * FILE: packages/server/src/__tests__/fix-folded-batch.test.ts
 * PURPOSE: Fixes folded into a big batch PR by hand are found (F1,
 *          2026-12-04). A batch of 1,080 files lists the report, but GitHub's
 *          file list stops at 300, so the diff never showed the fix; the fix's
 *          own files are read at the merge commit instead. A "Folded into #N"
 *          comment by someone with write access names the batch, never one by
 *          a passer-by. A fix reworked while folding is linked by a person in
 *          the console ("It shipped in PR #N"), only to a merged PR that names it.
 */
import { readFileSync } from 'node:fs'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createFakeDb, findQueries, type FakeQuery } from './__stubs__/fake-query-recorder.ts'

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/github.ts', () => ({
  fetchPullRequest: vi.fn(),
  markPullRequestReady: vi.fn(),
  updatePullRequestBranch: vi.fn(),
  parseGithubRepoUrl: (url: string | null | undefined) => {
    const m = /github\.com\/([^/\s]+)\/([^/\s#?]+)/.exec(url ?? '')
    return m ? { owner: m[1], repo: m[2] } : null
  },
}))
vi.mock('../../supabase/functions/_shared/plugins.ts', () => ({ dispatchPluginEventDetached: vi.fn(async () => undefined) }))
vi.mock('../../supabase/functions/_shared/team-notify.ts', () => ({ notifyTeamFixEvent: vi.fn(async () => undefined) }))
vi.mock('../../supabase/functions/_shared/report-status-notify.ts', () => ({ notifyReportStatusTransition: vi.fn(async () => undefined) }))
vi.mock('../../supabase/functions/_shared/integrations.ts', () => ({ resolveExternalIssue: vi.fn(async () => undefined) }))
vi.mock('../../supabase/functions/_shared/product-events.ts', () => ({ emitProductEvent: vi.fn() }))
vi.mock('../../supabase/functions/_shared/sentry-resolve-back.ts', () => ({ resolveLinkedSentryIssues: vi.fn(async () => undefined) }))
vi.mock('../../supabase/functions/_shared/background.ts', () => ({ keepAlive: () => undefined }))
vi.mock('../../supabase/functions/_shared/report-pipelines-close.ts', () => ({ closeReportPipelines: vi.fn(async () => undefined) }))
vi.mock('../../supabase/functions/_shared/funnel-steps.ts', () => ({
  decideFirstStep: () => 'not_first',
  emitFunnelStep: vi.fn(async () => undefined),
  funnelStepMemo: { claim: () => false, release: () => {} },
}))

import { findFoldingPr, findReleaseForClosedFix, linkShippedIn } from '../../supabase/functions/_shared/fix-release-ship.ts'
import { foldedIntoFromComments } from '../../supabase/functions/_shared/release-ship.ts'
import { ShipGithub, toPullFacts } from '../../supabase/functions/_shared/release-ship-github.ts'

const REPO = 'acme/app'
const NOW = new Date('2026-12-04T00:00:00Z')
const R_LISTED = '11111111-1111-4111-8111-111111111111'
const R_FOLDED = '22222222-2222-4222-8222-222222222222'
const R_REWORKED = '33333333-3333-4333-8333-333333333333'
const MERGE_A = 'a'.repeat(40)
const MERGE_B = 'b'.repeat(40)

const pr = (n: number, over: Record<string, unknown> = {}) => ({
  number: n,
  state: 'closed',
  merged_at: null,
  closed_at: '2026-12-03T06:00:00Z',
  created_at: '2026-12-02T10:00:00Z',
  updated_at: '2026-12-03T06:00:00Z',
  title: `fix: thing ${n}`,
  body: null,
  html_url: `https://github.com/${REPO}/pull/${n}`,
  head: { ref: `bugfix/MUSHI-${n}`, sha: String(n).padStart(40, '0') },
  base: { ref: 'main' },
  merge_commit_sha: null,
  ...over,
})

// A big batch that lists two reports by their Mushi report line.
const BATCH = pr(1339, {
  merged_at: '2026-12-03T05:40:00Z',
  title: 'release: security and trust batch',
  body: `One batch.\n\nMushi report: ${R_LISTED}\nMushi report: ${R_REWORKED}\n`,
  head: { ref: 'release/batch', sha: 'e'.repeat(40) },
  merge_commit_sha: MERGE_A,
})
// A batch that names its folded PRs only as a bare list of numbers.
const BATCH2 = pr(1346, {
  merged_at: '2026-12-03T12:00:00Z',
  title: 'release: console batch',
  body: '## Worker batch (3)\n#1326 #1332 #1333\n',
  head: { ref: 'release/console', sha: 'd'.repeat(40) },
  merge_commit_sha: MERGE_B,
})
const UNRELATED = pr(1341, { merged_at: '2026-12-03T07:00:00Z', title: 'docs: readme', merge_commit_sha: 'c'.repeat(40) })
// A contributor's PR from a fork that carried the fix (R11, lead 2026-12-07: a person may vouch for it).
const FORK_HEAD = { ref: 'patch-1', sha: '9'.repeat(40), repo: { full_name: 'someone/app' } }
const FORK = pr(1360, { merged_at: '2026-12-03T08:00:00Z', title: 'fix: contributor upload fix', body: `Mushi report: ${R_REWORKED}`, head: FORK_HEAD, base: { ref: 'main', repo: { full_name: REPO } }, merge_commit_sha: '8'.repeat(40) })
const FORK_OTHER_BASE = pr(1361, { merged_at: '2026-12-03T08:00:00Z', title: 'fix: contributor', body: `Mushi report: ${R_REWORKED}`, head: FORK_HEAD, base: { ref: 'develop', repo: { full_name: REPO } } })
const FORK_OPEN = pr(1362, { state: 'open', title: 'fix: contributor', body: `Mushi report: ${R_REWORKED}`, head: FORK_HEAD, base: { ref: 'main', repo: { full_name: REPO } } })
const OPEN = pr(1350, { state: 'open', title: 'release: next' })

const patch = (lines: string[]) => `@@ -0,0 +1,${lines.length} @@\n${lines.map((l) => `+${l}`).join('\n')}`
const FIX_LINES = ['const alpha = readAlpha(input)', 'const beta = readBeta(input)', 'export const gamma = alpha + beta', 'log.info("gamma", { gamma })', 'return gamma * 2']
const FILES: Record<number, Array<{ filename: string; patch: string }>> = {
  1307: [{ filename: 'src/gamma.ts', patch: patch(FIX_LINES) }],
  1332: [{ filename: 'src/delta.ts', patch: patch(FIX_LINES.map((l) => l.replace('gamma', 'delta'))) }],
  1308: [{ filename: 'src/eps.ts', patch: patch(FIX_LINES.map((l) => l.replace('gamma', 'eps'))) }],
}
const AT_MERGE: Record<string, string> = {
  // All five lines of #1307 are in master after the batch.
  [`${MERGE_A}:src/gamma.ts`]: `import x from 'y'\n${FIX_LINES.join('\n')}\n`,
  // Four of five lines of #1332 (one was changed while folding).
  [`${MERGE_B}:src/delta.ts`]: FIX_LINES.slice(0, 4).map((l) => l.replace('gamma', 'delta')).join('\n'),
  // #1308 was reworked: one line of five survived.
  [`${MERGE_A}:src/eps.ts`]: FIX_LINES[0]!.replace('gamma', 'eps'),
}

function github(comments: Record<number, Array<{ body: string; author_association: string }>> = {}) {
  const calls: string[] = []
  const fetchImpl = async (url: string) => {
    const u = new URL(url)
    calls.push(`${u.pathname}${u.search}`)
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'x-ratelimit-remaining': '4000' } })
    const base = `/repos/${REPO}`
    if (u.pathname === base) return json({ default_branch: 'main' })
    if (u.pathname === `${base}/pulls` && u.searchParams.get('state') === 'open') return json([OPEN])
    if (u.pathname === `${base}/pulls`) return json([BATCH, BATCH2, UNRELATED])
    const one = /^\/repos\/acme\/app\/pulls\/(\d+)$/.exec(u.pathname)
    if (one) {
      const n = Number(one[1])
      const known = [BATCH, BATCH2, UNRELATED, OPEN, FORK, FORK_OTHER_BASE, FORK_OPEN].find((p) => p.number === n)
      return json(known ?? pr(n))
    }
    if (/\/pulls\/\d+\/commits$/.test(u.pathname)) return json([{ sha: 'f'.repeat(40) }])
    const files = /\/pulls\/(\d+)\/files$/.exec(u.pathname)
    // The batches' file lists never reach the fix's files (GitHub cuts them off).
    if (files) return json(FILES[Number(files[1])] ?? [])
    const content = /^\/repos\/acme\/app\/contents\/(.+)$/.exec(u.pathname)
    if (content) {
      const text = AT_MERGE[`${u.searchParams.get('ref')}:${decodeURIComponent(content[1]!)}`]
      return text === undefined ? json({ message: 'Not Found' }, 404) : new Response(text, { headers: { 'content-type': 'application/vnd.github.raw; charset=utf-8' } })
    }
    const cm = /\/issues\/(\d+)\/comments$/.exec(u.pathname)
    if (cm) return json(comments[Number(cm[1])] ?? [])
    return json({}, 404)
  }
  return { gh: new ShipGithub(fetchImpl as never, 'ghs_token', 60), calls }
}

const fixPull = (n: number) => toPullFacts(pr(n))!

describe('a fix folded into a big batch', () => {
  it('is found by its own files at the merge commit when the batch lists its report', async () => {
    const { gh } = github()
    const m = await findReleaseForClosedFix(gh, REPO, { ...fixPull(1307), reportId: R_LISTED }, NOW)
    expect(m).toMatchObject({ evidence: 'listed_content', overlap: 1, release: { number: 1339 } })
  })

  it('is not found by file contents when the batch does not name it', async () => {
    const { gh, calls } = github()
    expect(await findReleaseForClosedFix(gh, REPO, { ...fixPull(1307), reportId: null }, NOW)).toBeNull()
    expect(calls.some((c) => c.includes('/contents/'))).toBe(false)
  })

  it('is named by a "Folded into #N" comment from someone with write access', async () => {
    const owner = github({ 1332: [{ body: 'Mushi review: fix first', author_association: 'NONE' }, { body: 'Folded into the batch PR #1346.', author_association: 'OWNER' }] })
    expect(await findReleaseForClosedFix(owner.gh, REPO, { ...fixPull(1332), reportId: R_FOLDED }, NOW)).toMatchObject({ evidence: 'listed_content', overlap: 0.8, release: { number: 1346 } })
    const stranger = github({ 1332: [{ body: 'Folded into the batch PR #1346.', author_association: 'NONE' }] })
    expect(await findReleaseForClosedFix(stranger.gh, REPO, { ...fixPull(1332), reportId: R_FOLDED }, NOW)).toBeNull()
  })

  it('keeps the bug in Fixing behind an open batch named by a fold comment', async () => {
    const { gh } = github({ 1360: [{ body: 'Folded into #1350', author_association: 'MEMBER' }] })
    const fold = await findFoldingPr(gh, { report_id: R_FOLDED, pr_url: `https://github.com/${REPO}/pull/1360`, pr_number: 1360, created_at: '2026-12-02T10:00:00Z' }, NOW)
    expect(fold).toEqual({ number: 1350, url: `https://github.com/${REPO}/pull/1350` })
  })

  // R11 (lead, 2026-12-07): one rule on both paths. A batch that lists the report ships the fix only
  // with its content; being listed is not enough. #1307 (listed, all its lines at the merge commit)
  // ships; #1308 (listed, one line of five survived) waits for a person ("It shipped in PR #N").
  it('a listed fix ships with its content; a listed but reworked fix is not matched automatically', async () => {
    const { gh } = github()
    expect(await findReleaseForClosedFix(gh, REPO, { ...fixPull(1307), reportId: R_LISTED }, NOW)).toMatchObject({ evidence: 'listed_content', release: { number: 1339 } })
    expect(await findReleaseForClosedFix(gh, REPO, { ...fixPull(1308), reportId: R_REWORKED }, NOW)).toBeNull()
  })
})

describe('foldedIntoFromComments', () => {
  it('takes the newest fold comment by an owner, member or collaborator', () => {
    expect(foldedIntoFromComments([{ body: 'Folded into #10', author_association: 'COLLABORATOR' }, { body: 'Folded into #12 (merged as abc)', author_association: 'OWNER' }])).toBe(12)
    expect(foldedIntoFromComments([{ body: 'folded into #10', author_association: 'CONTRIBUTOR' }])).toBeNull()
    expect(foldedIntoFromComments([{ body: 'Not folded.', author_association: 'OWNER' }])).toBeNull()
  })
})

const ATTEMPT = {
  id: 'fa-1308',
  project_id: 'proj-1',
  report_id: R_REWORKED,
  agent: 'cursor',
  branch: 'bugfix/MUSHI-1308',
  commit_sha: null,
  pr_url: `https://github.com/${REPO}/pull/1308`,
  pr_number: 1308,
  merged_at: null,
  pr_state: 'closed',
  created_at: '2026-12-02T10:00:00Z',
}

function db(opts: { siblingMerged?: number } = {}) {
  return createFakeDb((q: FakeQuery) => {
    if (q.table === 'fix_attempts' && q.op === 'select') return { data: null, count: opts.siblingMerged ?? 0 } as never
    if (q.table === 'fix_attempts' && q.op === 'update') return { data: { id: ATTEMPT.id } }
    if (q.table === 'reports' && q.op === 'select') return { data: { id: 'rep', status: 'fixing', reporter_token_hash: null, custom_metadata: null } }
    if (q.table === 'reports' && q.op === 'update') return { data: { id: 'rep' } }
    return { data: null }
  })
}

describe('linkShippedIn (a person says where it shipped)', () => {
  beforeEach(() => vi.clearAllMocks())

  it('links a reworked fix to the merged batch that lists its report, as confirmed', async () => {
    const { db: d, queries } = db()
    const { gh } = github()
    expect(await linkShippedIn(d as never, gh, ATTEMPT, 1339)).toEqual({ linked: true, release: { number: 1339, url: `https://github.com/${REPO}/pull/1339` } })
    // Shipped in the batch, not merged: its own PR stays closed (2026-12-05 split).
    const linked = findQueries(queries, 'fix_attempts', 'update')[0]!.payload as Record<string, unknown>
    expect(linked).toMatchObject({ shipped_at: '2026-12-03T05:40:00.000Z', merged_via_pr_number: 1339, shipped_as_is: false })
    expect(linked).not.toHaveProperty('merged_at')
    expect(linked).not.toHaveProperty('pr_state')
    const [event] = findQueries(queries, 'fix_events', 'insert')
    expect(event!.payload).toMatchObject({ label: 'Shipped in #1339', payload: { evidence: 'confirmed' } })
  })

  it('refuses a PR that does not name the fix, an open one, its own PR, and a second merged fix', async () => {
    const { gh } = github()
    expect(await linkShippedIn(db().db as never, gh, ATTEMPT, 1341)).toEqual({ linked: false, reason: 'not_named' })
    expect(await linkShippedIn(db().db as never, gh, ATTEMPT, 1350)).toEqual({ linked: false, reason: 'not_merged' })
    expect(await linkShippedIn(db().db as never, gh, ATTEMPT, 1308)).toEqual({ linked: false, reason: 'same_pr' })
    const sib = db({ siblingMerged: 1 })
    expect(await linkShippedIn(sib.db as never, gh, ATTEMPT, 1339)).toEqual({ linked: false, reason: 'sibling_merged' })
    expect(findQueries(sib.queries, 'fix_attempts', 'update')).toHaveLength(0)
  })

  // R11 (lead, 2026-12-07): the automatic paths never ship from a fork, but a person may vouch for a
  // contributor's fork PR: only an owner or admin (allowFork, from the route), only once it is merged
  // into the app's own repo's default branch; the route audits who linked it and that it was a fork.
  it('a fork PR links only for an owner or admin, and only merged into the default branch', async () => {
    const { gh } = github()
    expect(await linkShippedIn(db().db as never, gh, ATTEMPT, 1360)).toEqual({ linked: false, reason: 'fork_needs_owner' })
    expect(await linkShippedIn(db().db as never, gh, ATTEMPT, 1360, { allowFork: false })).toEqual({ linked: false, reason: 'fork_needs_owner' })
    expect(await linkShippedIn(db().db as never, gh, ATTEMPT, 1360, { allowFork: true })).toEqual({ linked: true, fromFork: true, release: { number: 1360, url: `https://github.com/${REPO}/pull/1360` } })
    expect(await linkShippedIn(db().db as never, gh, ATTEMPT, 1361, { allowFork: true })).toEqual({ linked: false, reason: 'not_default_branch' })
    expect(await linkShippedIn(db().db as never, gh, ATTEMPT, 1362, { allowFork: true })).toEqual({ linked: false, reason: 'not_merged' })
  })

  it('the route lets only an owner or admin vouch for a fork, passes it to ci-sync, and audits who and that it was a fork', () => {
    const route = readFileSync(new URL('../../supabase/functions/api/routes/query-fixes-repo.ts', import.meta.url), 'utf8')
    expect(route).toContain("const allowFork = access.role === 'owner' || access.role === 'admin';")
    expect(route).toContain('...(shippedIn !== null ? { shipped_in: shippedIn, allow_fork: allowFork } : {})')
    expect(route).toContain("await logAudit(db, attempt.project_id, userId, 'fix.merge', 'fix_attempt', fixId, { shippedIn: shippedIn, evidence: 'confirmed', fromFork: shipped.fromFork === true, role: access.role });")
    const ci = readFileSync(new URL('../../supabase/functions/ci-sync/index.ts', import.meta.url), 'utf8')
    expect(ci).toContain('linkShippedIn(db, new ShipGithub((u, i) => fetch(u, i), token, 12), row, shippedIn, { allowFork: body.allow_fork === true })')
  })

  // R11 (lead, 2026-12-07): after r16's deploy the dry run must come before any tick promotes.
  it('MUSHI_RELEASE_SHIP_SWEEP=off holds only the cron sweep; the dry run still runs', () => {
    const steps = readFileSync(new URL('../../supabase/functions/_shared/ci-steps.ts', import.meta.url), 'utf8')
    const ci = readFileSync(new URL('../../supabase/functions/ci-sync/index.ts', import.meta.url), 'utf8')
    const held = /if \(Deno\.env\.get\('MUSHI_RELEASE_SHIP_SWEEP'\) === 'off'\) \{\s*log\.info\('release-ship phase held \(MUSHI_RELEASE_SHIP_SWEEP=off\)'\)\s*return /
    expect(steps).toMatch(held)
    expect(steps.search(held)).toBeLessThan(steps.indexOf('await reconcileReleaseShips('))
    expect(ci).not.toContain('MUSHI_RELEASE_SHIP_SWEEP')
    // The operator's release_ships call (dry run or apply) is a separate branch and is not held.
    expect(ci).toContain('const ships = await reconcileReleaseShips(db, {')
  })

  it('accepts a batch named only by the fix PR\'s fold comment', async () => {
    const { gh } = github({ 1308: [{ body: 'Folded into #1346', author_association: 'OWNER' }] })
    expect(await linkShippedIn(db().db as never, gh, ATTEMPT, 1346)).toMatchObject({ linked: true })
  })
})

describe('a file at a merge commit', () => {
  const at = (body: BodyInit, contentType: string, status = 200) => {
    const accepts: Array<string | undefined> = []
    const gh = new ShipGithub((async (_url: string, init?: RequestInit) => {
      accepts.push((init?.headers as Record<string, string> | undefined)?.Accept)
      return new Response(body, { status, headers: { 'content-type': contentType } })
    }) as never, 'ghs_token', 5)
    return { gh, accepts }
  }
  const RAW = 'application/vnd.github.raw; charset=utf-8'

  it('is asked for as text and read as it came, JSON files included', async () => {
    const { gh, accepts } = at('{ "name": "caf\u00e9" }\n', RAW)
    expect(await gh.fileAt(REPO, 'package.json', MERGE_A)).toBe('{ "name": "caf\u00e9" }\n')
    expect(accepts).toEqual(['application/vnd.github.raw'])
    expect(await at('', RAW).gh.fileAt(REPO, 'empty.ts', MERGE_A)).toBe('')
  })

  it('is unknown for a folder, a missing file and a file over 1 MB', async () => {
    expect(await at('[{"name":"a.ts"}]', 'application/json; charset=utf-8').gh.fileAt(REPO, 'src', MERGE_A)).toBeNull()
    expect(await at('{"message":"Not Found"}', 'application/json; charset=utf-8', 404).gh.fileAt(REPO, 'gone.ts', MERGE_A)).toBeNull()
    expect(await at('a'.repeat(1_048_576), RAW).gh.fileAt(REPO, 'just-fits.txt', MERGE_A)).toHaveLength(1_048_576)
    expect(await at('a'.repeat(1_048_577), RAW).gh.fileAt(REPO, 'big.txt', MERGE_A)).toBeNull()
    // Counted in bytes, as GitHub counts them: 400,000 characters of 3 bytes are 1.2 MB.
    expect(await at('\u6f22'.repeat(400_000), RAW).gh.fileAt(REPO, 'big-ja.txt', MERGE_A)).toBeNull()
  })
})
