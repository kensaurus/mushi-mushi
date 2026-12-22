/**
 * FILE: packages/server/src/__tests__/release-ship.test.ts
 * PURPOSE: Release-train detection (console batch 4, W1). Live walk
 *          2026-12-01: fix PR #1214 was closed without merging on 21 Nov; the
 *          release PR #1217 ("release(console): … (#1210, …, #1216)") merged
 *          its change on 22 Nov. Mushi said "closed without merging", kept the
 *          bug open and offered the branch for clean-up.
 */
import { describe, expect, it } from 'vitest'
import {
  addedLinesByFile,
  addedLinesFromPatch,
  contentOverlap,
  findShippingRelease,
  isSignificantLine,
  looksLikeRelease,
  leftOutOfList,
  mushiReportIds,
  prReference,
  saysTakenOut,
  type MergedPrFacts,
} from '../../supabase/functions/_shared/release-ship.ts'

const FIX_SHA = 'f'.repeat(40)
const patch = (lines: string[]) => ['@@ -1,3 +1,9 @@', ' unchanged()', ...lines.map((l) => `+${l}`), '-removed()'].join('\n')

const FIX_LINES = [
  "export function cleanupLabel(n: number): string {",
  "  if (n === 0) return 'Nothing to clean'",
  "  const s = n === 1 ? '' : 'es'",
  "  return `Delete ${n} branch${s}`",
  "  // plain words for the owner",
  '}',
  '',
]

const fixFiles = addedLinesByFile([{ filename: 'apps/admin/src/lib/repoCleanup.ts', patch: patch(FIX_LINES) }])

function release(over: Partial<MergedPrFacts> = {}): MergedPrFacts {
  return {
    number: 1217,
    title: 'release(console): trust and focus batch (#1210, #1211, #1212, #1213, #1214, #1215, #1216) (#1217)',
    body: 'One release for the batch.',
    url: 'https://github.com/kensaurus/mushi-mushi/pull/1217',
    mergedAt: '2026-11-22T10:00:00Z',
    baseRef: 'master',
    headRef: 'release/console-batch',
    ...over,
  }
}

const FIX = { number: 1214, headSha: FIX_SHA, createdAt: '2026-11-20T09:00:00Z' }
/** The fix as it was read, and a release that carries its commit with its lines still in the final diff. */
const READ_FIX = { ...FIX, addedLines: fixFiles }
const CARRIES = { commitShas: ['a'.repeat(40), FIX_SHA], addedLines: fixFiles }

describe('line normalising', () => {
  it('drops blank, brace-only and diff header lines, collapses spaces', () => {
    expect(isSignificantLine('   ')).toBe(false)
    expect(isSignificantLine('  });')).toBe(false)
    expect(isSignificantLine('return x')).toBe(true)
    expect(addedLinesFromPatch('+++ b/file.ts\n+  const   a = 1\n+}\n-gone\n context')).toEqual(['const a = 1'])
    expect(addedLinesFromPatch(null)).toEqual([])
  })

  it('compares lines file by file', () => {
    const rel = addedLinesByFile([{ filename: 'apps/admin/src/lib/repoCleanup.ts', patch: patch(FIX_LINES.slice(0, 3)) }, { filename: 'other.ts', patch: patch(FIX_LINES) }])
    const ov = contentOverlap(fixFiles, rel)
    expect(ov.total).toBe(5)
    expect(ov.matched).toBe(3)
  })
})

describe('prReference', () => {
  it('reads the release title convention "(#a, #b, …)"', () => {
    expect(prReference(release().title, null, 1214)).toBe('listed')
    expect(prReference(release().title, null, 1219)).toBeNull()
    // #121 is not #1214.
    expect(prReference('release (#1214)', null, 121)).toBeNull()
  })

  it('reads "folds / includes / ships #N" and a bullet that starts with #N in the body', () => {
    expect(prReference('Release', 'This folds #1214 and #1215 into one PR.', 1214)).toBe('listed')
    expect(prReference('Release', '- #1214 fix(repo): clean-up copy', 1214)).toBe('listed')
    // A list line whose number is in bold, italics or code (Solo Boss #788, 2026-12-17: three fixes went unlinked).
    for (const line of ['- **#1214, corporate tax return:** the formula', '* __#1214__ copy', '1. *#1214* copy', '- `#1214` copy', '- [x] **#1214** done'])
      expect(prReference('Release', line, 1214), line).toBe('listed')
    // Emphasis is not a list: a bold number in a sentence still needs a word like "folds".
    expect(prReference('Release', 'See **#1214** for context.', 1214)).toBeNull()
    expect(prReference('Release', 'See #1214 for context.', 1214)).toBeNull()
  })

  it('"Supersedes / Replaces / Reverts #N" means replaced, never listed', () => {
    expect(prReference('fix: new approach (#1220)', 'Supersedes #1214.', 1214)).toBe('replaced')
    expect(prReference('Release (#1214)', 'Replaces #1214 with a smaller change.', 1214)).toBe('replaced')
    expect(prReference('Release', 'Reverts #1214', 1214)).toBe('replaced')
    expect(prReference('Release', 'Supersedes and closes #1214', 1214)).toBe('replaced')
  })

  // 2026-12-07 (R11): a batch PR said "Closes #1348" and carried all 11 of its lines. "Closes" was
  // read as "replaced", so the fix's report stayed in Fixing.
  it('"Closes #N" alone is its own answer: neither replaced nor listed', () => {
    expect(prReference('Release', 'Closes #1214', 1214)).toBe('closed')
    expect(prReference('Release (#1214)', 'Closes #1214', 1214)).toBe('closed')
    expect(prReference('Release', '- closed #1214 after folding', 1214)).toBe('closed')
  })

  it('knows a release by its title or branch', () => {
    expect(looksLikeRelease({ title: 'release(console): batch', headRef: 'feat/x' })).toBe(true)
    expect(looksLikeRelease({ title: 'fix: one thing', headRef: 'release/2026-11-22' })).toBe(true)
    expect(looksLikeRelease({ title: 'fix: one thing', headRef: 'fix/one' })).toBe(false)
  })
})

describe('findShippingRelease', () => {
  it('#1214 / #1217: the release PR carries the fix head commit', () => {
    const m = findShippingRelease(READ_FIX, [release(CARRIES)], { defaultBranch: 'master' })
    expect(m).toMatchObject({ evidence: 'commit', release: { number: 1217 } })
  })

  // 2026-12-06: a fold merged two fix PRs, then "revert(fold): drop …" took most of one back out. The
  // fix's commit was still in the fold's commit list, so its reports closed as fixed.
  it('carrying the fix commit is no proof when a later commit in the release undid it', () => {
    const undone = { 'apps/admin/src/lib/repoCleanup.ts': fixFiles['apps/admin/src/lib/repoCleanup.ts']!.slice(0, 1) }
    expect(findShippingRelease(READ_FIX, [release({ ...CARRIES, addedLines: undone })])).toBeNull()
    expect(findShippingRelease(READ_FIX, [release({ ...CARRIES, addedLines: {} })])).toBeNull()
    // Lines that were not read prove nothing either.
    expect(findShippingRelease(FIX, [release({ commitShas: [FIX_SHA] })])).toBeNull()
  })

  it('#1214 / #1217 squashed: listed in the title and most of its lines landed', () => {
    const rel = addedLinesByFile([{ filename: 'apps/admin/src/lib/repoCleanup.ts', patch: patch(FIX_LINES.slice(0, 4)) }])
    const m = findShippingRelease({ ...FIX, addedLines: fixFiles }, [release({ commitShas: [], addedLines: rel })], { defaultBranch: 'master' })
    expect(m).toMatchObject({ evidence: 'listed_content', release: { number: 1217 } })
    expect(m?.overlap).toBeCloseTo(0.8)
  })

  it('a title that lists it is not enough on its own', () => {
    const unrelated = addedLinesByFile([{ filename: 'apps/admin/src/lib/repoCleanup.ts', patch: patch(['something else entirely', 'and more']) }])
    expect(findShippingRelease({ ...FIX, addedLines: fixFiles }, [release({ commitShas: [], addedLines: unrelated })])).toBeNull()
    expect(findShippingRelease(FIX, [release({ commitShas: [] })])).toBeNull()
  })

  it('a cherry-pick: not listed, but 90%+ of its lines landed', () => {
    const rel = addedLinesByFile([{ filename: 'apps/admin/src/lib/repoCleanup.ts', patch: patch([...FIX_LINES, 'extra line in the release']) }])
    const m = findShippingRelease({ ...FIX, addedLines: fixFiles }, [release({ title: 'chore: weekly batch (#1230)', body: null, commitShas: [], addedLines: rel })])
    expect(m).toMatchObject({ evidence: 'content', overlap: 1 })
  })

  it('a tiny fix needs more than matching lines: 2 lines of content alone are noise', () => {
    const tiny = addedLinesByFile([{ filename: 'a.ts', patch: patch(['const x = 1', 'return x']) }])
    const rel = addedLinesByFile([{ filename: 'a.ts', patch: patch(['const x = 1', 'return x']) }])
    expect(findShippingRelease({ ...FIX, addedLines: tiny }, [release({ title: 'chore: tidy (#1230)', body: null, commitShas: [], addedLines: rel })])).toBeNull()
    // Listed as well: that is enough.
    expect(findShippingRelease({ ...FIX, addedLines: tiny }, [release({ commitShas: [], addedLines: rel })])).toMatchObject({ evidence: 'listed_content' })
  })

  it('"Supersedes #1214" with the same lines is a replacement, not a ship', () => {
    const rel = addedLinesByFile([{ filename: 'apps/admin/src/lib/repoCleanup.ts', patch: patch(FIX_LINES) }])
    const m = findShippingRelease({ ...FIX, addedLines: fixFiles }, [release({ title: 'fix(repo): smaller clean-up copy (#1220)', body: 'Supersedes #1214.', commitShas: [], addedLines: rel })])
    expect(m).toBeNull()
  })

  it('#1348: "Closes #N" with 90%+ of its lines (or its commit) ships; with less it does not', () => {
    const all = addedLinesByFile([{ filename: 'apps/admin/src/lib/repoCleanup.ts', patch: patch(FIX_LINES) }])
    const most = addedLinesByFile([{ filename: 'apps/admin/src/lib/repoCleanup.ts', patch: patch(FIX_LINES.slice(0, 4)) }])
    const closes = { title: 'release(console): batch (#1350)', body: 'Closes #1214', commitShas: [] as string[] }
    expect(findShippingRelease({ ...FIX, addedLines: fixFiles }, [release({ ...closes, addedLines: all })])).toMatchObject({ evidence: 'content', overlap: 1 })
    // 80%: enough when listed, not when the release only says it closes the PR.
    expect(findShippingRelease({ ...FIX, addedLines: fixFiles }, [release({ ...closes, addedLines: most })])).toBeNull()
    expect(findShippingRelease(READ_FIX, [release({ ...closes, commitShas: [FIX_SHA], addedLines: most })])).toMatchObject({ evidence: 'commit' })
  })

  it('a revert never counts, nor a PR merged before the fix existed, nor another base branch', () => {
    expect(findShippingRelease(READ_FIX, [release({ ...CARRIES, title: 'Revert "release(console): batch (#1214)"' })])).toBeNull()
    expect(findShippingRelease(READ_FIX, [release({ ...CARRIES, mergedAt: '2026-11-19T00:00:00Z' })])).toBeNull()
    expect(findShippingRelease(READ_FIX, [release({ ...CARRIES, baseRef: 'develop' })], { defaultBranch: 'master' })).toBeNull()
    expect(findShippingRelease(READ_FIX, [release({ ...CARRIES, number: 1214 })])).toBeNull()
  })

  it('picks the earliest release that shipped it', () => {
    const later = release({ ...CARRIES, number: 1230, mergedAt: '2026-11-25T00:00:00Z' })
    expect(findShippingRelease(READ_FIX, [later, release(CARRIES)])?.release.number).toBe(1217)
  })
})

// 2026-12-06: a batch PR listed 8 reports with "Mushi report:" lines and named 3 more in a sentence
// ("Not listed, so they stay open: ed7a85ba, …"). It carried the combined fix PRs' commits and named
// them ("the fold #1709 (#1705 + #1706)"), and all 11 reports were closed as fixed.
describe('a release that lists its reports ships only those', () => {
  const LISTED = '11111111-2222-4333-8444-555555555555'
  const LEFT_OUT = 'ed7a85ba-0000-4000-8000-000000000001'
  const body = [
    'batch: the fold #1709 (#1705 + #1706) minus two changes',
    '',
    `Mushi report: ${LISTED}`,
    '',
    `Not listed, so they stay open: ${LEFT_OUT.slice(0, 8)} (held for a native read). #170`,
    '',
    '| #1705, #1706 merges + 7 correction commits | everything from #1709 |',
  ].join('\n')
  const batch = release({ number: 1710, title: 'fix: batch (fold #1709)', body, ...CARRIES })
  const member = (reportId: string) => ({ ...READ_FIX, number: 1706, headSha: FIX_SHA, createdAt: '2026-11-20T09:00:00Z', reportId })

  it('a member named only by an 8-character id in a sentence is not shipped, by commit or by name', () => {
    expect(findShippingRelease(member(LEFT_OUT), [batch], { defaultBranch: 'master' })).toBeNull()
    expect(prReference(batch.title, batch.body, 1706, LEFT_OUT)).toBeNull()
  })

  it('a member on a "Mushi report:" line is shipped', () => {
    expect(findShippingRelease(member(LISTED), [batch], { defaultBranch: 'master' })).toMatchObject({ evidence: 'commit', release: { number: 1710 } })
    expect(prReference(batch.title, batch.body, 1706, LISTED)).toBe('listed')
  })

  it('a release with no "Mushi report:" lines keeps the old rules (commit, number)', () => {
    const plain = release({ number: 1710, body: '| #1705, #1706 merges |', ...CARRIES })
    expect(findShippingRelease(member(LEFT_OUT), [plain], { defaultBranch: 'master' })).toMatchObject({ evidence: 'commit' })
  })
})

describe('a part of the text that says "not in this pull request"', () => {
  const A = 'aaaa1111-0000-4000-8000-000000000001'
  const B = 'bbbb2222-0000-4000-8000-000000000002'
  const line = (id: string) => `Mushi report: ${id}`

  it.each([
    ['a heading', `${line(A)}\n\n## Taken out\n\n${line(B)}`],
    ['a sub-heading under it', `${line(A)}\n\n## Not in this batch, on purpose\n\n### Waiting for a review\n\n- ${line(B)}`],
    ['a bold label', `${line(A)}\n\n**Not included**\n${line(B)}`],
    ['a line that ends in a colon', `Two fixes are not in this pull request:\n\n- ${line(B)}\n\n${line(A)}`],
    ['a heading that closes before the list', `## Taken out\n\nThe fix for bbbb2222.\n\n## Reports\n\n${line(A)}`],
  ])('%s: the report under it is not listed, the other one is', (_name, body) => {
    expect(mushiReportIds(body)).toEqual([A])
    expect(saysTakenOut(body, B)).toBe(true)
    expect(saysTakenOut(body, A)).toBe(false)
    expect(leftOutOfList(body, B)).toBe(true)
    expect(leftOutOfList(body, A)).toBe(false)
  })

  it('a table under such a line counts too (#1598 listed its held fixes that way)', () => {
    const body = `A person has not decided on it, so it is not in this pull request:\n\n| PR | Report |\n| --- | --- |\n| #1480 | \`bbbb2222\` |\n\nThe rest closes aaaa1111.`
    expect(saysTakenOut(body, B)).toBe(true)
    expect(saysTakenOut(body, A)).toBe(false)
  })

  it('leaves a report out even when the text lists no report at all', () => {
    expect(leftOutOfList('## Taken out\n\nbbbb2222 waits.', B)).toBe(true)
    expect(leftOutOfList('## Summary\n\nbbbb2222 is fixed.', B)).toBe(false)
  })

  it('ordinary headings and words change nothing', () => {
    const body = `## What changed\n\nThe old dialog is taken out of the page.\n\n## Testing\n\nWith the fix reverted, the test fails.\n\n${line(A)}\n${line(B)}`
    expect(mushiReportIds(body)).toEqual([A, B])
    expect(saysTakenOut(body, A)).toBe(false)
  })
})
