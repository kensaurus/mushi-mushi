/**
 * FILE: packages/server/src/__tests__/pr-check-compare-files.test.ts
 * PURPOSE: Mushi check reads a PR's change from GitHub compare base...head (the merge-base with the
 *          base branch as it is now). The PR's own files list diffs from its stored base sha, which
 *          stays old after the base branch moves: a merge of main into the PR then showed main's own
 *          changes as the PR's (hhtp #433, 2026-12-05). The compare answer stands in for the list
 *          only when it is whole (GitHub stops at 300 files).
 */

import { beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => { throw new Error('no real db') } }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))

let filesFromCompare: typeof import('../../supabase/functions/_shared/pr-check-github.ts')['filesFromCompare']
beforeAll(async () => {
  filesFromCompare = (await import('../../supabase/functions/_shared/pr-check-github.ts')).filesFromCompare
})

describe('filesFromCompare', () => {
  it('takes the files GitHub compare lists for base...head', () => {
    const body = {
      status: 'ahead',
      files: [
        { filename: 'scripts/landing/build.mjs', status: 'modified', patch: '@@ -1 +1 @@\n-a\n+b' },
        { filename: 'gen-landing/legal-html.mjs', status: 'added', patch: '@@ -0,0 +1 @@\n+x' },
        { filename: 'assets/logo.png', status: 'modified' },
      ],
    }
    expect(filesFromCompare(body)).toEqual({
      files: [
        { filename: 'scripts/landing/build.mjs', status: 'modified', patch: '@@ -1 +1 @@\n-a\n+b' },
        { filename: 'gen-landing/legal-html.mjs', status: 'added', patch: '@@ -0,0 +1 @@\n+x' },
        { filename: 'assets/logo.png', status: 'modified', patch: null },
      ],
      complete: true,
    })
  })

  it('an empty change is an empty list, not a failure', () => {
    expect(filesFromCompare({ status: 'identical', files: [] })).toEqual({ files: [], complete: true })
  })

  it('falls back to the PR files list at GitHub\'s 300-file cap or on an odd answer', () => {
    const many = { files: Array.from({ length: 300 }, (_, i) => ({ filename: `f${i}.ts`, status: 'modified', patch: '' })) }
    expect(filesFromCompare(many)).toBeNull()
    expect(filesFromCompare({ message: 'Not Found' })).toBeNull()
    expect(filesFromCompare(null)).toBeNull()
  })
})
