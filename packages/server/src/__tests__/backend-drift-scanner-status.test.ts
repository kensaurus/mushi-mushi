/**
 * FILE: packages/server/src/__tests__/backend-drift-scanner-status.test.ts
 * PURPOSE: The daily drift scan's HTTP status. Linked projects that did not answer in time made
 *          the whole run a 500 (2026-12-06 and 12-07: 4 of 8 timed out, the rest were scanned).
 *          A timeout on a project with a snapshot under 3 days old is a warn the next run retries;
 *          a stale or never-read project, and every other failure, still pages.
 *          Apps on one shared database: another app's tables are that app's finding (2027-01-01).
 *          Runs the real handler with the database and the Supabase MCP reads faked.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb } from './__stubs__/fake-supabase.ts'

const h = vi.hoisted(() => ({
  handler: null as null | ((req: Request) => Promise<Response>),
  db: null as unknown,
  listTables: vi.fn(),
  resolvePat: vi.fn(),
  logError: vi.fn(),
  logWarn: vi.fn(),
  reportError: vi.fn(),
  diff: vi.fn(() => ({ added: [] as string[], removed: [] as string[], modified: [] as string[] })),
}))

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => h.db }))
vi.mock('../../supabase/functions/_shared/logger.ts', () => ({ log: { child: () => ({ info: vi.fn(), warn: h.logWarn, error: h.logError }) } }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: h.reportError, withSentry: (_name: string, fn: unknown) => fn }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({ requireServiceRoleAuth: () => null }))
vi.mock('../../supabase/functions/_shared/supabase-mcp-client.ts', () => ({
  listTables: h.listTables,
  resolveSupabasePat: h.resolvePat,
  hashSchema: async () => 'hash',
  schemaShape: (t: unknown) => t,
  diffSchemaShapes: () => h.diff(),
  onlyOptionalColumnsAdded: () => null,
}))

/**
 * `lastSnapshotAt`: the newest backend_schema_snapshots.captured_at of every
 * project (none by default, which makes a timeout page).
 */
function fakeDb(refs: string[], opts: { listError?: string; snapshotError?: string; lastSnapshotAt?: string } = {}) {
  const rows = refs.map((ref) => ({ project_id: `id-${ref}`, supabase_project_ref: ref, projects: { id: `id-${ref}`, name: ref } }))
  return {
    from(table: string) {
      const q: Record<string, unknown> = {}
      for (const m of ['select', 'not', 'eq', 'order', 'limit']) q[m] = () => q
      q.returns = async () => (opts.listError ? { data: null, error: { message: opts.listError } } : { data: rows, error: null })
      q.maybeSingle = async () => ({
        data: table === 'backend_schema_snapshots' && opts.lastSnapshotAt ? { captured_at: opts.lastSnapshotAt } : null,
        error: null,
      })
      q.insert = async () => ({ error: table === 'backend_schema_snapshots' && opts.snapshotError ? { message: opts.snapshotError } : null })
      return q
    },
  }
}

const timeout = () => new DOMException('Signal timed out.', 'TimeoutError')
/** A ref that starts with `slow` times out, `bad` gets an error, anything else answers. */
const answer = async ({ projectRef }: { projectRef: string }) => {
  if (projectRef.startsWith('slow')) throw timeout()
  if (projectRef.startsWith('bad')) throw new Error('Supabase MCP error: HTTP 401 — token sbp_secret')
  return []
}

async function scan() {
  const res = await h.handler!(new Request('https://x.test', { method: 'POST' }))
  const text = await res.text()
  return { status: res.status, text, body: JSON.parse(text) }
}

beforeAll(async () => {
  vi.stubGlobal('Deno', { serve: (fn: typeof h.handler) => { h.handler = fn }, env: { get: () => undefined } })
  await import('../../supabase/functions/backend-drift-scanner/index.ts')
})
beforeEach(() => {
  vi.clearAllMocks()
  h.listTables.mockImplementation(answer)
  h.resolvePat.mockResolvedValue('pat')
})

describe('backend-drift-scanner status', () => {
  it('answers 200 when some linked projects failed, and names each one', async () => {
    h.db = fakeDb(['a', 'b', 'slow1', 'slow2', 'bad1'])
    const r = await scan()
    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({ ok: true, data: { total: 5, scanned: 2, errors: 3 } })
    expect(r.body.data.failed).toEqual([
      { projectId: 'id-slow1', kind: 'timeout' },
      { projectId: 'id-slow2', kind: 'timeout' },
      { projectId: 'id-bad1', kind: 'remote' },
    ])
    expect(r.text).not.toContain('sbp_secret')
    expect(h.logError).toHaveBeenCalledTimes(3)
    expect(h.reportError).toHaveBeenCalledTimes(1)
  })

  it.each([['timed out', ['slow1', 'slow2']], ['was refused', ['bad1', 'bad2']]])('is a 500 when every project %s', async (_why, refs) => {
    h.db = fakeDb(refs)
    const r = await scan()
    expect(r.status).toBe(500)
    expect(r.body).toMatchObject({ ok: false, data: { scanned: 0, errors: 2 } })
  })

  it('a timeout on a project read in the last 3 days is a warn retried next run; others still page (MUSHI-MUSHI-SERVER-2A)', async () => {
    const recent = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString()
    h.db = fakeDb(['a', 'slow1', 'slow2'], { lastSnapshotAt: recent })
    const r = await scan()
    expect(r.status).toBe(200)
    expect(r.body.data.failed).toEqual([
      { projectId: 'id-slow1', kind: 'timeout' },
      { projectId: 'id-slow2', kind: 'timeout' },
    ])
    expect(h.logWarn).toHaveBeenCalledTimes(2)
    expect(h.logError).not.toHaveBeenCalled()
    expect(h.reportError).not.toHaveBeenCalled()

    // A refused read still pages, beside the quiet timeouts.
    vi.clearAllMocks()
    h.db = fakeDb(['a', 'slow1', 'bad1'], { lastSnapshotAt: recent })
    await scan()
    expect(h.logWarn).toHaveBeenCalledTimes(1)
    expect(h.logError).toHaveBeenCalledTimes(1)
    expect(h.reportError).toHaveBeenCalledTimes(1)
  })

  it('a timeout pages once the project has gone 3 days without a snapshot', async () => {
    h.db = fakeDb(['a', 'slow1'], { lastSnapshotAt: new Date(Date.now() - 4 * 24 * 60 * 60 * 1000).toISOString() })
    const r = await scan()
    expect(r.status).toBe(200)
    expect(h.logError).toHaveBeenCalledTimes(1)
    expect(h.logWarn).not.toHaveBeenCalled()
    expect(h.reportError).toHaveBeenCalledTimes(1)
  })

  it('is a 500 when Mushi could not save a scan, even if others were read', async () => {
    h.db = fakeDb(['a', 'b'])
    h.resolvePat.mockResolvedValueOnce('pat').mockRejectedValueOnce(new Error('vault read failed'))
    const r = await scan()
    expect(r.status).toBe(500)
    expect(r.body.data.failed).toEqual([{ projectId: 'id-b', kind: 'internal' }])
    h.db = fakeDb(['a'], { snapshotError: 'insert failed' })
    expect((await scan()).status).toBe(500)
  })

  it('is a 500 when the project list cannot be read', async () => {
    h.db = fakeDb([], { listError: 'no connection' })
    expect((await scan()).status).toBe(500)
  })

  it('answers 200 with nothing failed when every project answers or none is linked', async () => {
    for (const refs of [['a', 'b'], []]) {
      h.db = fakeDb(refs)
      const r = await scan()
      expect(r.status).toBe(200)
      expect(r.body.data).toMatchObject({ errors: 0, failed: [] })
    }
  })
})

/**
 * One linked project whose schema changed: the previous snapshot has another hash, and
 * h.diff names the tables. Records the status the scanner wrote on its schema_drift run.
 */
function driftDb() {
  const written: { status?: string; findings: string[] } = { findings: [] }
  return {
    written,
    from(table: string) {
      const q: Record<string, unknown> = {}
      for (const m of ['select', 'not', 'eq', 'order', 'limit']) q[m] = () => q
      q.returns = async () => ({ data: [{ project_id: 'id-a', supabase_project_ref: 'a', projects: { id: 'id-a', name: 'a' } }], error: null })
      q.maybeSingle = async () => ({ data: table === 'backend_schema_snapshots' ? { id: 's1', schema_hash: 'old', schema_json: [], captured_at: new Date().toISOString() } : null, error: null })
      q.insert = (row: { severity?: string }) => {
        if (table === 'gate_findings') written.findings.push(row.severity ?? '')
        const done = Promise.resolve({ error: null })
        return Object.assign(done, { select: () => ({ single: async () => ({ data: { id: 'run1' }, error: null }) }) })
      }
      q.update = (row: { status?: string }) => {
        if (table === 'gate_runs') written.status = row.status
        return { eq: async () => ({ error: null }) }
      }
      return q
    },
  }
}

describe('backend-drift-scanner run status (walk r9 NEW 1)', () => {
  it('changed and added tables are warnings and notes: the run is warn, not fail', async () => {
    h.diff.mockReturnValue({ added: ['t_new'], removed: [], modified: ['t_a', 't_b'] })
    const db = driftDb()
    h.db = db
    expect((await scan()).status).toBe(200)
    expect(db.written.findings.sort()).toEqual(['info', 'warn', 'warn'])
    expect(db.written.status).toBe('warn')
  })

  it('a removed table is an error finding: the run fails', async () => {
    h.diff.mockReturnValue({ added: [], removed: ['t_gone'], modified: ['t_a'] })
    const db = driftDb()
    h.db = db
    await scan()
    expect(db.written.status).toBe('fail')
  })
})

describe('apps that share one database', () => {
  const recent = () => new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString()
  const app = (id: string, slug: string, org = 'org') => ({ project_id: id, supabase_project_ref: 'shared', projects: { id, name: slug, slug, organization_id: org } })
  const code = (projectId: string, text: string, n = 1) => Array.from({ length: n }, (_, i) => ({ id: `${projectId}-${text}-${i}`, project_id: projectId, tombstoned_at: null, content_preview: text }))

  /** The `shop` app reads `diff`; returns what its run told, and its status. */
  async function shopIsTold(
    diff: { added?: string[]; removed?: string[]; modified?: string[] },
    over: { apps?: unknown[]; code?: Array<Record<string, unknown>>; snapshotOfOther?: string; failRead?: (t: string) => string | null } = {},
  ) {
    h.diff.mockReturnValue({ added: [], removed: [], modified: [], ...diff })
    const db = makeFakeDb({
      project_settings: (over.apps ?? [app('shop', 'corner-shop'), app('diary', 'my-diary')]) as Array<Record<string, unknown>>,
      backend_schema_snapshots: [
        { id: 's1', project_id: 'shop', schema_hash: 'old', schema_json: [], captured_at: recent() },
        // The other app's own read: unchanged hash, so only the shop has a diff here.
        { id: 's2', project_id: 'diary', schema_hash: 'hash', schema_json: [], captured_at: over.snapshotOfOther ?? recent() },
      ],
      project_codebase_files: over.code ?? [...code('shop', "from('corner_shop_orders')"), ...code('diary', "from('dd_pages')", 25)],
      gate_runs: [],
      gate_findings: [],
    }, { autoId: true, failRead: over.failRead })
    h.db = db
    await scan()
    const run = db.table('gate_runs').find((r) => r.project_id === 'shop')
    return { told: db.table('gate_findings').filter((f) => f.project_id === 'shop').length, status: run?.status, summary: run?.summary as Record<string, unknown> }
  }

  it("another app's tables are left out, by its name or by the prefix its code uses", async () => {
    const r = await shopIsTold({ modified: ['my_diary_entries'], added: ['dd_pages'] })
    expect(r).toMatchObject({ told: 0, status: 'pass', summary: { total_changes: 0, other_apps_tables: 2 } })
  })

  it('its own tables and the ones nobody is known to own are still told', async () => {
    const r = await shopIsTold({ modified: ['my_diary_entries', 'corner_shop_orders'], removed: ['profiles'] })
    expect(r).toMatchObject({ told: 2, status: 'fail', summary: { total_changes: 2, other_apps_tables: 1 } })
  })

  it("keeps the finding when this app's code names the prefix", async () => {
    expect((await shopIsTold({ modified: ['my_diary_entries'] }, { code: code('shop', "from('my_diary_entries')") })).told).toBe(1)
  })

  it('keeps the finding when the other app is in another team, or its own daily read has stopped', async () => {
    expect((await shopIsTold({ modified: ['my_diary_entries'] }, { apps: [app('shop', 'corner-shop'), app('diary', 'my-diary', 'other')] })).told).toBe(1)
    const old = new Date(Date.now() - 5 * 24 * 60 * 60 * 1000).toISOString()
    // The diary is read in the same run and may save its snapshot first, so its read fails here.
    h.resolvePat.mockImplementation(async (_db: unknown, id: string) => (id === 'diary' ? null : 'pat'))
    expect((await shopIsTold({ modified: ['my_diary_entries'] }, { snapshotOfOther: old })).told).toBe(1)
  })

  it('keeps the finding when the code index cannot be read, and for an app whose code is not indexed', async () => {
    expect((await shopIsTold({ modified: ['my_diary_entries'] }, { failRead: (t) => (t === 'project_codebase_files' ? 'down' : null) })).told).toBe(1)
    // Not indexed: only a table with the other app's whole name is surely not this app's.
    const r = await shopIsTold({ modified: ['my_diary_entries', 'dd_pages'] }, { code: code('diary', "from('dd_pages')", 25) })
    expect(r).toMatchObject({ told: 1, summary: { other_apps_tables: 1 } })
  })
})
