/**
 * "Made outside your migrations" (ADR 0095 amendment 2026-12-04): live
 * policies and security definer functions that no SQL file in the app's
 * connected repo creates. A partial or missing repo read is "not checked",
 * never a pass.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'
import {
  declaredIn,
  definerSql,
  liveOnly,
  migrationPaths,
  policySql,
  SQL_DRIFT_NAMES,
  stripSqlComments,
} from '../../supabase/functions/_shared/security-check/drift.ts'
import { finalizeFindings, parseOverrides } from '../../supabase/functions/_shared/security-check/check.ts'
import { MAX_MIGRATION_BYTES, MAX_MIGRATION_FILES, readRepoMigrations, type RepoReaderDeps } from '../../supabase/functions/_shared/security-check/drift-repo.ts'

vi.mock('../../supabase/functions/_shared/db.ts', () => ({
  getServiceClient: () => {
    throw new Error('real getServiceClient must not be used in tests')
  },
}))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))

let run: typeof import('../../supabase/functions/_shared/security-check/run.ts')

beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: (k: string) => process.env[k] } }
  run = await import('../../supabase/functions/_shared/security-check/run.ts')
})

const P = '1000000c-0000-4000-8000-000000000000'
const REF = 'abcdefghijklmnopqrst'
const NOW = new Date('2026-12-04T06:00:00Z')
const SHA = 'a'.repeat(40)

describe('which repo files are migrations', () => {
  it('reads supabase/, migrations/ and schemas/ SQL, never node_modules', () => {
    expect(migrationPaths([
      { path: 'supabase/migrations/20260101_init.sql' },
      { path: 'packages/server/supabase/migrations/2026_x.sql' },
      { path: 'db/migrations/001.sql' },
      { path: 'prisma/migrations/20260101/migration.sql' },
      { path: 'supabase/schemas/auth.sql' },
      { path: 'supabase/seed.sql' },
      { path: 'node_modules/pkg/migrations/x.sql' },
      { path: 'docs/example.sql' },
      { path: 'supabase/migrations/readme.md' },
    ])).toEqual([
      'db/migrations/001.sql',
      'packages/server/supabase/migrations/2026_x.sql',
      'prisma/migrations/20260101/migration.sql',
      'supabase/migrations/20260101_init.sql',
      'supabase/schemas/auth.sql',
      'supabase/seed.sql',
    ])
  })
})

describe('what the repo SQL creates', () => {
  const sql = `
    create policy "Owners insert keys" on public.api_keys for insert with check (auth.uid() = owner_id);
    CREATE POLICY notes_read ON "Notes" FOR SELECT USING (true);
    -- create policy commented_out on public.x using (true);
    /* create policy block_commented on public.x using (true); */
    alter policy notes_read on "Notes" rename to notes_read_own;
    do $$ begin execute format('create policy %I on public.%I using (true)', 'dynamic_one', 'events'); end $$;
    create or replace function public.accept_invitation(p_token text) returns void language plpgsql security definer as $f$ begin -- it's fine
    end $f$;
    select '-- not a comment' as s;
  `
  const d = declaredIn([{ text: sql }])

  it('reads quoted and bare names as Postgres stores them, renames, and functions', () => {
    expect([...d.policies].sort()).toEqual(['Notes.notes_read', 'Notes.notes_read_own', 'api_keys.Owners insert keys'])
    expect([...d.functions]).toEqual(['accept_invitation'])
  })

  it('never counts a commented-out statement', () => {
    expect([...d.policies].some((p) => p.includes('commented'))).toBe(false)
  })

  it('keeps strings while removing comments', () => {
    expect(stripSqlComments("select '-- not a comment' as s; -- gone")).toBe("select '-- not a comment' as s; ")
  })

  it('a live policy is live-only unless a file creates it, renames to it, or names it in dynamic SQL', () => {
    const only = liveOnly({
      policies: [
        { schema: 'public', table: 'api_keys', name: 'Owners insert keys' },
        { schema: 'public', table: 'api_keys', name: 'api_keys_owner_insert' },
        { schema: 'public', table: 'Notes', name: 'notes_read_own' },
        { schema: 'public', table: 'events', name: 'dynamic_one' },
      ],
      definers: [
        { schema: 'public', name: 'accept_invitation', args: 'p_token text', oid: '1' },
        { schema: 'public', name: 'grant_admin', args: '', oid: '2' },
      ],
    }, d)
    expect(only.policies.map((p) => p.name)).toEqual(['api_keys_owner_insert'])
    expect(only.definers.map((f) => f.name)).toEqual(['grant_admin'])
  })
})

describe('policies made by dynamic SQL, as real repos write them', () => {
  // Patterns from a real repo whose 498 live policies first showed 100+ false "live-only" hits.
  const d = declaredIn([{ text: `
    do $$ declare t text; begin
      foreach t in array array['graph_edges','bug_ontology'] loop
        execute format('drop policy if exists "owner_select_%I" on %I', t, t);
        execute format('create policy "owner_select_%I" on %I for select using (true)', t, t);
        execute format('create policy nl_reader_select on public.%I as permissive for select to mushi_nl_reader using (true)', t);
        execute format('CREATE POLICY %I ON public.%I FOR SELECT TO authenticated USING (true)', t || '_member_select', t);
      end loop;
    end $$;
  ` }])
  const isLiveOnly = (table: string, name: string) => liveOnly({ policies: [{ schema: 'public', table, name }], definers: [] }, d).policies.length === 1

  it('a name template ("owner_select_%I") covers each table it was run for', () => {
    expect(isLiveOnly('graph_edges', 'owner_select_graph_edges')).toBe(false)
  })

  it('a fixed name on a placeholder table (on public.%I) covers that name on any table', () => {
    expect(isLiveOnly('fix_events', 'nl_reader_select')).toBe(false)
  })

  it("the table's name joined to a quoted string (t || '_member_select') covers that table", () => {
    expect(isLiveOnly('ci_jobs', 'ci_jobs_member_select')).toBe(false)
    // The same suffix on another table's name is not a match for this one.
    expect(isLiveOnly('ci_jobs', 'other_member_select')).toBe(true)
  })

  it('a name the repo never makes is still live-only', () => {
    expect(isLiveOnly('project_api_keys', 'api_keys_owner_insert')).toBe(true)
  })
})

describe('the draft writes each object down exactly as it is live', () => {
  it('a policy: drop if exists, then create with its roles, command and expressions', () => {
    expect(policySql({ schema: 'public', table: 'api_keys', name: 'api_keys_owner_insert', permissive: true, roles: ['authenticated'], cmd: 'INSERT', qual: null, with_check: '(auth.uid() = owner_id)' })).toBe(
      'drop policy if exists api_keys_owner_insert on public.api_keys;\n' +
      'create policy api_keys_owner_insert on public.api_keys\n  as permissive\n  for insert\n  to authenticated\n  with check ((auth.uid() = owner_id));',
    )
  })

  it('a definer: its definition, then its own EXECUTE grants; one too long to copy is left out', () => {
    const def = 'CREATE OR REPLACE FUNCTION public.grant_admin()\n RETURNS void\n LANGUAGE sql\n SECURITY DEFINER\nAS $function$ select 1 $function$\n'
    expect(definerSql({ schema: 'public', name: 'grant_admin', args: '', oid: '2', def, grantees: ['service_role'] })).toBe(
      `${def.trim()};\nrevoke all on function public.grant_admin() from public, anon, authenticated, service_role;\ngrant execute on function public.grant_admin() to service_role;`,
    )
    // Default grants (proacl null) are left as Postgres makes them.
    expect(definerSql({ schema: 'public', name: 'f', args: '', oid: '3', def, grantees: null })).toBe(`${def.trim()};`)
    expect(definerSql({ schema: 'public', name: 'f', args: '', oid: '3', def: 'x'.repeat(30_001), grantees: null })).toBeNull()
  })
})

// ── The run ──────────────────────────────────────────────────────────────────

interface Live {
  policies: Array<{ schema: string; table: string; name: string; permissive?: boolean; roles?: string[]; cmd?: string; qual?: string | null; with_check?: string | null }>
  definers: Array<{ name: string; args: string; oid: string; def: string; grantees: string[] | null }>
}

function seed(extra: Record<string, unknown[]> = {}): FakeDb {
  return makeFakeDb({
    project_settings: [{ project_id: P, supabase_project_ref: REF }],
    security_check_settings: [{ project_id: P, live_tests: false, overrides: {} }],
    security_check_runs: [],
    app_recipe_snapshots: [],
    site_watches: [],
    reports: [],
    ...extra,
  } as never, { autoId: true })
}

function deps(live: Live, repo: import('../../supabase/functions/_shared/security-check/drift-repo.ts').RepoMigrations | null, sqlLog: string[] = []) {
  const d: import('../../supabase/functions/_shared/security-check/run.ts').SecurityCheckDeps = {
    now: () => NOW,
    resolvePat: async () => 'sbp_test_token',
    mcpFor: () => ({
      async sql<T>(q: string) {
        sqlLog.push(q)
        if (q.includes("'policy' as kind")) {
          return [
            ...live.policies.map((p) => ({ kind: 'policy', schema: p.schema, table: p.table, name: p.name, args: null, oid: null })),
            ...live.definers.map((f) => ({ kind: 'function', schema: 'public', table: null, name: f.name, args: f.args, oid: f.oid })),
          ] as T[]
        }
        if (q.includes('from pg_policies where (schemaname::text')) {
          return live.policies.filter((p) => q.includes(`'${p.name}'`)).map((p) => ({ permissive: true, roles: ['authenticated'], cmd: 'INSERT', qual: null, with_check: '(auth.uid() = owner_id)', ...p })) as T[]
        }
        if (q.includes('pg_get_functiondef')) {
          return live.definers.filter((f) => q.includes(f.oid)).map((f) => ({ oid: f.oid, def: f.def, grantees: f.grantees })) as T[]
        }
        if (q.includes('pg_class')) return [] as T[]
        return [] as T[]
      },
      async tool(name: string) {
        if (name === 'get_advisors') return { status: 200, text: '{"lints":[]}', error: null }
        return { status: 200, text: null, error: 'unknown tool' }
      },
    }),
    readSecret: async () => null,
    probeFetch: async () => new Response('[]', { status: 200 }),
    fetchText: async () => null,
    ...(repo ? { repoMigrations: async () => repo } : {}),
  }
  return d
}

const LIVE_ONLY_POLICY: Live = {
  policies: [
    { schema: 'public', table: 'api_keys', name: 'api_keys_owner_read' },
    { schema: 'public', table: 'api_keys', name: 'api_keys_owner_insert' },
  ],
  definers: [],
}
const REPO_WITH_READ_ONLY = { ok: true as const, repo: 'acme/app', sha: SHA, files: [{ path: 'supabase/migrations/1_init.sql', text: 'create policy api_keys_owner_read on public.api_keys for select using (auth.uid() = owner_id);' }] }

describe('runSecurityCheck: made outside your migrations', () => {
  it('files one finding naming the live-only policy, with a draft that writes it down', async () => {
    const db = seed()
    const s = await run.runSecurityCheck(db as never, P, deps(LIVE_ONLY_POLICY, REPO_WITH_READ_ONLY), 'manual')
    expect(s.checked).toContain('drift')
    const f = s.findings.find((x) => x.ruleId === 'live_only')!
    expect(f).toMatchObject({ state: 'filed', severity: 'medium', target: { kind: 'drift', name: 'policy' }, targets: ['public.api_keys.api_keys_owner_insert'] })
    expect(f.message).toContain('is in no migration in acme/app@aaaaaaa')
    expect(f.migration).toContain('create policy api_keys_owner_insert on public.api_keys')
    expect(f.migration).toContain('-- drop policy if exists api_keys_owner_insert on public.api_keys;')
    // The declared policy is not named.
    expect(JSON.stringify(f)).not.toContain('api_keys_owner_read')
    expect(db.table('reports')).toHaveLength(1)
  })

  it('a definer function made by hand is named, with its grants in the draft', async () => {
    const live: Live = { policies: [], definers: [{ name: 'grant_admin', args: 'uid uuid', oid: '4242', def: 'CREATE OR REPLACE FUNCTION public.grant_admin(uid uuid)\n RETURNS void\n LANGUAGE sql\n SECURITY DEFINER\nAS $function$ select 1 $function$\n', grantees: ['service_role'] }] }
    const s = await run.runSecurityCheck(seed() as never, P, deps(live, { ...REPO_WITH_READ_ONLY }), 'manual')
    const f = s.findings.find((x) => x.ruleId === 'live_only')!
    expect(f.target).toEqual({ kind: 'drift', name: 'function' })
    expect(f.migration).toContain('grant execute on function public.grant_admin(uid uuid) to service_role;')
  })

  it('without a connected repo it is "not checked" with the reason, never a pass', async () => {
    const s = await run.runSecurityCheck(seed() as never, P, deps(LIVE_ONLY_POLICY, { ok: false, reason: 'No GitHub repo is connected to this app, so Mushi cannot compare your live database with your migrations. Connect it under Connect › GitHub.' }), 'manual')
    expect(s.checked).not.toContain('drift')
    expect(s.notChecked).toContainEqual({ check: 'drift', reason: expect.stringContaining('No GitHub repo is connected') })
    expect(s.findings.some((x) => x.ruleId === 'live_only')).toBe(false)
  })

  it('a server without the repo reader says so', async () => {
    const s = await run.runSecurityCheck(seed() as never, P, deps(LIVE_ONLY_POLICY, null), 'manual')
    expect(s.notChecked).toContainEqual({ check: 'drift', reason: 'This server cannot read GitHub repos yet.' })
  })

  it('closes, proven, once the repo creates it; and a failed repo read closes nothing', async () => {
    const db = seed()
    await run.runSecurityCheck(db as never, P, deps(LIVE_ONLY_POLICY, REPO_WITH_READ_ONLY), 'manual')
    expect(db.table('reports')[0]).toMatchObject({ status: 'classified' })
    // The repo can't be read: the open finding stays open.
    await run.runSecurityCheck(db as never, P, deps(LIVE_ONLY_POLICY, { ok: false, reason: 'GitHub is down.' }), 'manual')
    expect(db.table('reports')[0]).toMatchObject({ status: 'classified' })
    // The fix PR merged: the repo now creates it.
    const fixed = { ...REPO_WITH_READ_ONLY, files: [...REPO_WITH_READ_ONLY.files, { path: 'supabase/migrations/2_keys.sql', text: 'create policy api_keys_owner_insert on public.api_keys for insert with check (auth.uid() = owner_id);' }] }
    const s = await run.runSecurityCheck(db as never, P, deps(LIVE_ONLY_POLICY, fixed), 'manual')
    expect(s.closed.map((c) => c.reportId)).toEqual([db.table('reports')[0]!.id])
    expect(db.table('reports')[0]).toMatchObject({ status: 'verified' })
  })

  it('reads full definitions only for live-only objects, by literal names', async () => {
    const sqlLog: string[] = []
    const live: Live = { policies: [{ schema: 'public', table: 'odd', name: "it's live" }], definers: [] }
    await run.runSecurityCheck(seed() as never, P, deps(live, REPO_WITH_READ_ONLY, sqlLog), 'manual')
    const defs = sqlLog.find((q) => q.includes('from pg_policies where (schemaname::text'))!
    expect(defs).toContain("('public', 'odd', 'it''s live')")
  })

  it("never lists event trigger functions (Supabase's auto-enable RLS snippet) or extension-owned ones", () => {
    // rls_auto_enable() runs only on DDL and nobody can call it through the API.
    expect(SQL_DRIFT_NAMES).toContain("p.prorettype <> 'event_trigger'::regtype")
    expect(SQL_DRIFT_NAMES).toContain("d.deptype = 'e'")
  })
})

describe('accepting a list of live-only objects covers those objects only', () => {
  it('stays accepted for the same objects, and opens again when a new one appears', async () => {
    const accepted = parseOverrides({ accepted: [{ target: 'drift:policy', reason: 'made by the Supabase dashboard on purpose', at: '2026-12-04', only: ['public.api_keys.api_keys_owner_insert'] }] })
    const db = seed()
    const s1 = await run.runSecurityCheck(db as never, P, deps(LIVE_ONLY_POLICY, REPO_WITH_READ_ONLY), 'manual')
    const f = s1.findings.find((x) => x.ruleId === 'live_only')!
    // Same targets: accepted.
    const base = { ruleId: 'live_only' as const, key: f.key, target: { kind: 'drift' as const, name: 'policy' }, baseSeverity: 'medium' as const, severity: 'medium' as const, title: f.title, message: f.message, probe: null, evidence: null, migration: null, advisors: [] }
    expect(finalizeFindings([{ ...base, facts: { targets: ['public.api_keys.api_keys_owner_insert'], targetCount: 1 } }], accepted)[0]!.accepted).toMatchObject({ reason: 'made by the Supabase dashboard on purpose' })
    const lapsed = finalizeFindings([{ ...base, facts: { targets: ['public.api_keys.api_keys_owner_insert', 'public.notes.new_one'], targetCount: 2 } }], accepted)[0]!
    expect(lapsed.accepted).toBeNull()
    expect(lapsed.facts.newSinceAccepted).toEqual(['public.notes.new_one'])
  })
})

describe('reading the repo migrations', () => {
  const repo = { ref: { owner: 'acme', repo: 'app' }, token: 't', repoUrl: 'https://github.com/acme/app', defaultBranchHint: 'main' }
  const reader = (over: Partial<RepoReaderDeps> = {}): RepoReaderDeps => ({
    resolveRepo: async () => ({ ok: true, repo: repo as never }),
    getDefaultHead: async () => ({ branch: 'main', sha: SHA }),
    listTree: async () => ({ truncated: false, entries: [{ path: 'supabase/migrations/1.sql', size: 10, sha: 'b1' }, { path: 'supabase/migrations/2.sql', size: 500 * 1024, sha: 'b2' }, { path: 'src/app.ts', size: 10, sha: 'b3' }] }),
    readBlobs: async (_r, _s, paths) => new Map(paths.map((p) => [p, `-- ${p}`])),
    readBlobText: async (_r, blob) => (blob === 'b2' ? '-- big file' : null),
    ...over,
  })
  const db = {} as never

  it('reads every migration at the default branch head, large files one by one', async () => {
    const r = await readRepoMigrations(db, P, reader())
    expect(r).toEqual({ ok: true, repo: 'acme/app', sha: SHA, files: [{ path: 'supabase/migrations/1.sql', text: '-- supabase/migrations/1.sql' }, { path: 'supabase/migrations/2.sql', text: '-- big file' }] })
  })

  it('says why it could not, for each way a read falls short', async () => {
    const reason = async (over: Partial<RepoReaderDeps>) => {
      const r = await readRepoMigrations(db, P, reader(over))
      expect(r.ok).toBe(false)
      return (r as { reason: string }).reason
    }
    expect(await reason({ resolveRepo: async () => ({ ok: false, repoConnected: false, tokenAvailable: false, reason: 'x' }) })).toContain('No GitHub repo is connected')
    expect(await reason({ resolveRepo: async () => ({ ok: false, repoConnected: true, tokenAvailable: false, reason: 'No GitHub token is stored for this project.' }) })).toContain('Reconnect GitHub')
    expect(await reason({ listTree: async () => ({ truncated: true, entries: [] }) })).toContain('too large for GitHub to list')
    expect(await reason({ listTree: async () => ({ truncated: false, entries: [{ path: 'src/a.ts', size: 1, sha: 'x' }] }) })).toContain('No SQL migrations found in acme/app at aaaaaaa')
    expect(await reason({ readBlobs: async (_r, _s, paths) => new Map(paths.map((p) => [p, null])) })).toContain('could not read 1 of 2 SQL files')
    expect(await reason({ getDefaultHead: async () => { throw new Error('the stored GitHub token cannot read this repo') } })).toContain('could not read acme/app: the stored GitHub token cannot read this repo')
    // Past the caps the run would risk the function's CPU and memory limits: never read, "not checked" instead.
    expect(MAX_MIGRATION_BYTES).toBeLessThanOrEqual(16 * 1024 * 1024)
    const many = (n: number, size: number) => ({ truncated: false, entries: Array.from({ length: n }, (_, i) => ({ path: `supabase/migrations/${i}.sql`, size, sha: `s${i}` })) })
    let read = 0
    const counted = { readBlobs: async (_r: unknown, _s: unknown, paths: readonly string[]) => { read += paths.length; return new Map(paths.map((p) => [p, ''])) } }
    expect(await reason({ ...counted, listTree: async () => many(2, MAX_MIGRATION_BYTES / 2 + 1) })).toContain('more than the 16 MB Mushi reads in one run')
    expect(await reason({ ...counted, listTree: async () => many(MAX_MIGRATION_FILES + 1, 1) })).toContain(`more than the ${MAX_MIGRATION_FILES} Mushi reads`)
    expect(read).toBe(0)
  })
})
