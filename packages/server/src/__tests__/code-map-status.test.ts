/**
 * UW-IDX: a new app read "Code map is ready · 3 files ready" with 41 of its 372 code files indexed
 * and no front end; a fix then failed because the agent could not see the page it had to change.
 * "ready" now needs a sweep that measured the repository as covered.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { codeMapGapReason, codeMapReadiness } from '../../supabase/functions/_shared/code-map-status.ts'

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => currentDb }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({
  adminOrApiKey: () => async (_c: unknown, next: () => Promise<void>) => next(),
  jwtAuth: async (_c: unknown, next: () => Promise<void>) => next(),
}))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))
vi.mock('../../supabase/functions/api/shared.ts', () => ({
  dbError: vi.fn(),
  callerProjectIds: async () => [PID],
  resolveOwnedProject: async () => ({ project: { id: PID, name: 'Studio' } }),
  callerCanAccessProject: async () => ({ allowed: true, role: 'owner' }),
}))

const PID = '1000000a-0000-4000-8000-000000000001'
let currentDb: unknown = null

type Routes = typeof import('../../supabase/functions/api/routes/project-codebase.ts')
let routes: Routes
beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: (k: string) => process.env[k] } }
  routes = await import('../../supabase/functions/api/routes/project-codebase.ts')
})

/** A chain where every filter returns itself; heads give `count`, maybeSingle the row, limit or range the list. */
function fakeDb(repo: Record<string, unknown>, files: Array<{ file_path: string; language: string }>, count: number) {
  return {
    from(table: string) {
      let head = false
      const result = () => (head ? { count, error: null } : { data: [], error: null })
      const chain: Record<string, unknown> = {}
      for (const m of ['eq', 'is', 'not', 'in', 'order']) chain[m] = () => chain
      chain.select = (_c?: string, opts?: { head?: boolean }) => { head = !!opts?.head; return chain }
      chain.maybeSingle = async () => ({ data: table === 'project_repos' ? repo : table === 'project_settings' ? { codebase_index_enabled: true } : null, error: null })
      chain.limit = async () => ({ data: files, error: null })
      chain.range = async () => ({ data: files, count: files.length, error: null })
      chain.then = (r: (v: unknown) => void) => r(result())
      return chain
    },
  }
}

async function exploreStats() {
  let handler: ((c: unknown) => Promise<unknown>) | null = null
  const app = {
    get: (p: string, ...h: Array<(c: unknown, next?: () => Promise<void>) => Promise<unknown>>) => { if (p === '/v1/admin/explore/stats') handler = h[h.length - 1] as never },
    post: () => {}, put: () => {}, patch: () => {}, delete: () => {},
  }
  routes.registerProjectCodebaseRoutes(app as never)
  const c = {
    req: { param: () => undefined, query: () => undefined, header: () => undefined, json: async () => ({}) },
    get: (k: string) => (k === 'userId' ? 'user-a' : undefined),
    json: (body: unknown, status = 200) => ({ body, status }),
  }
  const res = (await handler!(c)) as { body: { data: { topPriority: string; topPriorityLabel: string } } }
  return res.body.data
}

const REPO = {
  repo_url: 'https://github.com/acme/studio',
  last_indexed_at: null,
  last_index_error: null,
  last_index_attempt_at: new Date().toISOString(),
  indexing_enabled: true,
  index_swept_at: new Date().toISOString(),
  index_file_cap: 300,
  index_tree_truncated: false,
}
const BACKEND_ONLY = [{ file_path: 'server/app.py', language: 'python' }, { file_path: 'scripts/run.mjs', language: 'javascript' }]

describe('code map status (explore stats)', () => {
  it('41 of 372 code files and no front end is partial, never ready', async () => {
    currentDb = fakeDb({ ...REPO, index_files_indexed: 41, index_files_eligible: 372, index_coverage_state: 'filling' }, BACKEND_ONLY, 41)
    const d = await exploreStats()
    expect(d.topPriority).toBe('partial')
    expect(d.topPriorityLabel).toBe('Partly indexed: 41 of 372 code files, no front end. Answers only see those files.')
  })

  it('coverage never measured is partial too', async () => {
    currentDb = fakeDb({ ...REPO, index_files_indexed: null, index_files_eligible: null, index_coverage_state: null }, BACKEND_ONLY, 3)
    const d = await exploreStats()
    expect(d.topPriority).toBe('partial')
    expect(d.topPriorityLabel).toMatch(/^Partly indexed: 3 files so far; how much of the repository that is has not been measured yet\./)
  })

  it('review r8 #8: codeFilesIndexed is the sweep\'s count (the banner\'s), beside the whole-file rows', async () => {
    // The walk: banner "5,000 of 6,577 code files" above "Files 1141 Indexed file rows".
    currentDb = fakeDb({ ...REPO, index_files_indexed: 5000, index_files_eligible: 6577, index_coverage_state: 'capped' }, BACKEND_ONLY, 1141)
    const d = (await exploreStats()) as unknown as { indexedFiles: number; codeFilesIndexed: number | null; topPriorityLabel: string }
    expect(d.indexedFiles).toBe(1141)
    expect(d.codeFilesIndexed).toBe(5000)
    expect(d.topPriorityLabel).toContain('5,000 of 6,577 code files')
    currentDb = fakeDb({ ...REPO, index_files_indexed: null, index_files_eligible: null, index_coverage_state: null }, BACKEND_ONLY, 3)
    expect(((await exploreStats()) as unknown as { codeFilesIndexed: number | null }).codeFilesIndexed).toBeNull()
  })

  it('a covered repository is ready', async () => {
    currentDb = fakeDb({ ...REPO, last_indexed_at: new Date().toISOString(), index_files_indexed: 372, index_files_eligible: 372, index_coverage_state: 'complete' }, [{ file_path: 'ui/js/home.js', language: 'javascript' }], 372)
    const d = await exploreStats()
    expect(d.topPriority).toBe('ready')
  })
})

describe('codeMapReadiness and codeMapGapReason', () => {
  it('complete below 90% of eligible files is still partial', () => {
    expect(codeMapReadiness({ indexedFiles: 80, withEmbeddings: 80, coverage: { indexed_files: 80, eligible_files: 100, state: 'complete' }, uiFiles: 5 }).topPriority).toBe('partial')
    expect(codeMapReadiness({ indexedFiles: 95, withEmbeddings: 95, coverage: { indexed_files: 95, eligible_files: 100, state: 'complete' }, uiFiles: 5 }).topPriority).toBe('ready')
  })

  it('full at the plan limit: ready when few files are left out, partial when many are', () => {
    const at = (indexed_files: number, eligible_files: number, over: object = {}) => codeMapReadiness({ indexedFiles: indexed_files, withEmbeddings: 1, coverage: { indexed_files, eligible_files, state: 'capped', ...over }, uiFiles: 5 })
    expect(at(5000, 5021)).toEqual({ topPriority: 'ready', label: '5,000 of 5,021 code files, the most your plan keeps. Answers do not see the other 21.' })
    expect(at(300, 4700)).toEqual({ topPriority: 'partial', label: 'Partly indexed: 300 of 4,700 code files. Answers only see those files.' })
    // GitHub cut the list short: how many are left out is not known.
    expect(at(5000, 5021, { truncated: true }).topPriority).toBe('partial')
    // Not full: more files can still come, or the sweep is stuck.
    for (const state of ['filling', 'stalled']) expect(at(5000, 5021, { state }).topPriority).toBe('partial')
    // A fix that failed for missing code still hears about the files that are left out.
    expect(codeMapGapReason({ indexed_files: 5000, eligible_files: 5021, state: 'capped' }, 5)).toContain('5,000 of 5,021')
  })

  it('a failed fix names the gap only when the index was partial', () => {
    expect(codeMapGapReason({ indexed_files: 41, eligible_files: 372, state: 'filling' }, 0)).toBe(
      'Mushi Mushi had indexed only 41 of 372 code files (no front end), so the fix agent may not have seen the code it needed. Index the rest of the repository, then try again.',
    )
    expect(codeMapGapReason({ indexed_files: 372, eligible_files: 372, state: 'complete' }, 3)).toBeNull()
    expect(codeMapGapReason(null, null)).toBeNull()
  })
})
