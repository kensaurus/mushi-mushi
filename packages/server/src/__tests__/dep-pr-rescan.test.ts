/**
 * FILE: dep-pr-rescan.test.ts
 * PURPOSE: A merged dependency PR (a Dependabot bump) re-runs the vulnerability watch for the
 *          repo's apps, once per PR, only when a lockfile or manifest changed, and not during
 *          the operator's load freeze (user-walk 2026-12-06: fixed advisories stayed open until
 *          the next daily run).
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  DEP_PR_MAX_PROJECTS,
  dependencyFilesChanged,
  depPrTrigger,
  listPrFileNames,
  rescanAfterDependencyMerge,
  type DepPrFacts,
  type DepPrRescanDeps,
} from '../../supabase/functions/_shared/dep-pr-rescan.ts'

const P1 = '1000000e-0000-4000-8000-000000000001'
const P2 = '1000000e-0000-4000-8000-000000000002'

const pr = (over: Partial<DepPrFacts> = {}): DepPrFacts => ({
  repo: 'acme/app',
  number: 42,
  merged: true,
  baseRef: 'main',
  defaultBranch: 'main',
  projectIds: [P1],
  ...over,
})

function deps(over: Partial<DepPrRescanDeps> & { files?: string[] | null; scanned?: Set<string> } = {}) {
  const invoked: Array<[string, string]> = []
  const logs: string[] = []
  const scanned = over.scanned ?? new Set<string>()
  const d: DepPrRescanDeps = {
    listFiles: async () => (over.files === undefined ? ['pnpm-lock.yaml', 'package.json'] : over.files),
    loadFrozen: async () => false,
    alreadyScanned: async (projectId, trigger) => scanned.has(`${projectId}:${trigger}`),
    invoke: (projectId, trigger) => {
      invoked.push([projectId, trigger])
      scanned.add(`${projectId}:${trigger}`)
    },
    log: (m) => logs.push(m),
    ...over,
  }
  return { d, invoked, logs }
}

describe('dependency PR re-scan', () => {
  it('re-scans each app on the repo when a merged PR changed the lockfile', async () => {
    const { d, invoked } = deps()
    const out = await rescanAfterDependencyMerge(pr({ projectIds: [P1, P2] }), d)
    expect(out).toEqual({ rescanned: [P1, P2], skipped: null })
    expect(invoked).toEqual([[P1, 'pr#42'], [P2, 'pr#42']])
  })

  it('runs once per merged PR: a redelivered webhook does nothing', async () => {
    const scanned = new Set<string>()
    const first = deps({ scanned })
    await rescanAfterDependencyMerge(pr(), first.d)
    const again = deps({ scanned })
    const out = await rescanAfterDependencyMerge(pr(), again.d)
    expect(first.invoked).toHaveLength(1)
    expect(again.invoked).toEqual([])
    expect(out.rescanned).toEqual([])
  })

  it('skips a PR that changed no lockfile or manifest', async () => {
    const { d, invoked } = deps({ files: ['src/app.ts', 'README.md', 'node_modules/x/package.json'] })
    expect((await rescanAfterDependencyMerge(pr(), d)).skipped).toBe('no_dependency_change')
    expect(invoked).toEqual([])
  })

  it('skips with a log line while the load freeze is on', async () => {
    const { d, invoked, logs } = deps({ loadFrozen: async () => true })
    expect((await rescanAfterDependencyMerge(pr(), d)).skipped).toBe('load_frozen')
    expect(invoked).toEqual([])
    expect(logs.join('\n')).toMatch(/skipped: load freeze/)
  })

  it('lets an unknown freeze answer through, like the other heavy actions', async () => {
    const { d, invoked } = deps({ loadFrozen: async () => null })
    await rescanAfterDependencyMerge(pr(), d)
    expect(invoked).toHaveLength(1)
  })

  it('ignores a closed, unmerged PR and a merge into another branch', async () => {
    const a = deps()
    expect((await rescanAfterDependencyMerge(pr({ merged: false }), a.d)).skipped).toBe('not_merged')
    const b = deps()
    expect((await rescanAfterDependencyMerge(pr({ baseRef: 'release/1.x' }), b.d)).skipped).toBe('not_default_branch')
    expect([...a.invoked, ...b.invoked]).toEqual([])
  })

  it('caps the apps re-scanned for one PR', async () => {
    const ids = Array.from({ length: DEP_PR_MAX_PROJECTS + 3 }, (_, i) => `1000000e-0000-4000-8000-00000000010${i}`)
    const { d, invoked } = deps()
    await rescanAfterDependencyMerge(pr({ projectIds: ids }), d)
    expect(invoked).toHaveLength(DEP_PR_MAX_PROJECTS)
  })

  it('knows the files vuln-watch reads', () => {
    expect(dependencyFilesChanged(['apps/web/package-lock.json', 'go.mod', 'requirements-dev.txt', 'src/a.ts', 'vendor/x/go.sum'])).toEqual([
      'apps/web/package-lock.json',
      'go.mod',
      'requirements-dev.txt',
    ])
    expect(depPrTrigger(123456).length).toBeLessThanOrEqual(20)
  })

  it('reads every page of changed files, even a lockfile GitHub sends without a patch', async () => {
    const pages = [
      Array.from({ length: 100 }, (_, i) => ({ filename: `src/f${i}.ts`, patch: '@@ +1 @@\n+x' })),
      [{ filename: 'pnpm-lock.yaml' }],
    ]
    const urls: string[] = []
    const fetchFn = async (url: string) => {
      urls.push(url)
      const page = Number(new URL(url).searchParams.get('page'))
      return new Response(JSON.stringify(pages[page - 1] ?? []), { status: 200 })
    }
    const names = await listPrFileNames(fetchFn, 'tok', 'acme/app', 42)
    expect(names).toContain('pnpm-lock.yaml')
    expect(urls).toHaveLength(2)
    expect(await listPrFileNames(async () => new Response('no', { status: 404 }), 'tok', 'acme/app', 42)).toBeNull()
  })
})

describe('the GitHub webhook re-scans after a merged PR', () => {
  it('starts the re-scan for every merged pull_request, a Mushi fix included', () => {
    const src = readFileSync(resolve(__dirname, '../../supabase/functions/webhooks-github-indexer/index.ts'), 'utf8')
    // Right before the "not a Mushi fix" branch, outside it, so a merged fix PR re-scans too, and is asked about the fixes it replaces.
    expect(src).toMatch(
      /if \(payload\.action === 'closed' && payload\.pull_request\?\.merged\) \{\s*runInBackground\(rescanDependencyPr\(db, payload, foreign\), 'dep-pr-rescan'\);[^}]*runInBackground\(askAboutReplaced\(db, payload, foreign\), 'fix-replaced'\);\s*\}\s*if \(!attempt && payload\.action === 'closed' && payload\.pull_request\?\.merged\)/,
    )
    expect(src).toMatch(/alreadyScanned[\s\S]{0,300}\.eq\('triggered_by', trigger\)/)
  })
})
