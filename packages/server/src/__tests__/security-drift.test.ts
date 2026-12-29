/**
 * "Made outside your migrations" (ADR 0095 amendment 2026-12-04): live
 * policies and security definer functions that no SQL file in the app's
 * connected repo creates. A partial or missing repo read is "not checked",
 * never a pass.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'
import {
  declaredIn,
  definerSql,
  driftChoices,
  evaluateDrift,
  liveOnly,
  migrationPaths,
  policySql,
  setDriftChoices,
  SQL_DRIFT_NAMES,
  stripSqlComments,
  withDraft,
} from '../../supabase/functions/_shared/security-check/drift.ts'
import { finalizeFindings, parseOverrides } from '../../supabase/functions/_shared/security-check/check.ts'
import { decideFindings } from '../../supabase/functions/_shared/security-check/decide.ts'
import { driftConfirmBlocks, driftRemovalAwaitingConfirm } from '../../supabase/functions/_shared/security-check/drift-confirm.ts'
import { MAX_MIGRATION_BYTES, MAX_MIGRATION_FILES, readRepoMigrations, type RepoReaderDeps } from '../../supabase/functions/_shared/security-check/drift-repo.ts'

vi.mock('../../supabase/functions/_shared/db.ts', () => ({
  getServiceClient: () => {
    throw new Error('real getServiceClient must not be used in tests')
  },
}))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))
const linear = vi.hoisted(() => ({ finish: vi.fn(async (..._args: unknown[]) => undefined) }))
vi.mock('../../supabase/functions/_shared/integrations.ts', () => ({ resolveExternalIssue: linear.finish }))

let run: typeof import('../../supabase/functions/_shared/security-check/run.ts')

beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: (k: string) => process.env[k] } }
  run = await import('../../supabase/functions/_shared/security-check/run.ts')
})

const P = '1000000c-0000-4000-8000-000000000000'
const REF = 'abcdefghijklmnopqrst'
const NOW = new Date('2026-12-04T06:00:00Z')
const SHA = 'a'.repeat(40)
/** A report id the fake db never makes (its ids are random v4). */
const OTHER_ID = '5000000d-aaaa-4000-8000-000000000000'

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

  it('follows a function a migration renames, in a later file and in a do block (b0b9db1f, 2026-12-29)', () => {
    const r = declaredIn([
      { text: 'create function public.erase_end_user(p uuid) returns void language sql as $$ select 1 $$;' },
      { text: `do $$ begin
          alter function public.erase_end_user(uuid) rename to erase_end_user_unchecked;
          alter function public.erase_end_user_unchecked rename to "Erase_v2";
          alter function public.erase_end_user(uuid) owner to postgres;
          alter function public.made_by_hand(uuid, numeric(10, 2)) rename to still_by_hand;
        end $$;` },
    ])
    expect([...r.functions]).toEqual(['erase_end_user', 'erase_end_user_unchecked', 'Erase_v2'])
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
    expect(f).toMatchObject({ state: 'filed', severity: 'medium', title: 'Policies and functions made outside your migrations', target: { kind: 'drift', name: 'objects' }, targets: ['public.api_keys.api_keys_owner_insert'] })
    expect(f.message).toContain('is in no migration in acme/app@aaaaaaa')
    expect(f.migration).toContain('create policy api_keys_owner_insert on public.api_keys')
    // Kept by default: the drop line stays in the object's block, commented out, for the other choice.
    expect(f.migration).toContain('-- object: public.api_keys.api_keys_owner_insert | keep')
    expect(f.migration).toContain('-- drop| drop policy if exists api_keys_owner_insert on public.api_keys;')
    // The declared policy is not named.
    expect(JSON.stringify(f)).not.toContain('api_keys_owner_read')
    expect(db.table('reports')).toHaveLength(1)
  })

  it('live-only policies and definer functions are ONE finding: one row, one Fix it, one pull request', async () => {
    const live: Live = { policies: LIVE_ONLY_POLICY.policies, definers: [{ name: 'execute_sql', args: 'sql text', oid: '4343', def: 'CREATE OR REPLACE FUNCTION public.execute_sql(sql text)\n RETURNS jsonb\n LANGUAGE sql\n SECURITY DEFINER\nAS $function$ select null $function$\n', grantees: ['service_role'] }] }
    const db = seed()
    const s = await run.runSecurityCheck(db as never, P, deps(live, REPO_WITH_READ_ONLY), 'manual')
    const drift = s.findings.filter((x) => x.ruleId === 'live_only')
    expect(drift).toHaveLength(1)
    expect(drift[0]).toMatchObject({ target: { kind: 'drift', name: 'objects' }, targets: ['public.api_keys.api_keys_owner_insert', 'public.execute_sql'] })
    expect(drift[0]!.message).toContain('1 row level security policy and 1 security definer function in your live database are in no migration')
    expect(driftChoices(drift[0]!.migration!).map((c) => c.target)).toEqual(['public.api_keys.api_keys_owner_insert', 'public.execute_sql'])
    expect(db.table('reports')).toHaveLength(1)
    // The report text the fix reads carries only the chosen lines, never the commented other choice.
    const d = db.table('reports')[0]!.description as string
    expect(d).toMatch(/^create policy api_keys_owner_insert on public\.api_keys$/m)
    expect(d).not.toContain('-- drop|')
    expect(d).not.toContain('-- keep|')
  })

  it('a definer function made by hand is named, with its grants in the draft', async () => {
    const live: Live = { policies: [], definers: [{ name: 'grant_admin', args: 'uid uuid', oid: '4242', def: 'CREATE OR REPLACE FUNCTION public.grant_admin(uid uuid)\n RETURNS void\n LANGUAGE sql\n SECURITY DEFINER\nAS $function$ select 1 $function$\n', grantees: ['service_role'] }] }
    const s = await run.runSecurityCheck(seed() as never, P, deps(live, { ...REPO_WITH_READ_ONLY }), 'manual')
    const f = s.findings.find((x) => x.ruleId === 'live_only')!
    expect(f.target).toEqual({ kind: 'drift', name: 'objects' })
    expect(f.migration).toContain('grant execute on function public.grant_admin(uid uuid) to service_role;')
  })

  it('without a connected repo it is "not checked" with the reason, never a pass', async () => {
    const s = await run.runSecurityCheck(seed() as never, P, deps(LIVE_ONLY_POLICY, { ok: false, reason: 'No GitHub repo is connected to this app, so Mushi Mushi cannot compare your live database with your migrations. Connect it under Connect › GitHub.' }), 'manual')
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

describe('keep or remove, per object', () => {
  const DEF = 'CREATE OR REPLACE FUNCTION public.grant_admin(uid uuid)\n RETURNS void\n LANGUAGE sql\n SECURITY DEFINER\nAS $function$ select 1 $function$\n'
  const LIVE_TWO: Live = {
    policies: [],
    definers: [
      { name: 'grant_admin', args: 'uid uuid', oid: '4242', def: DEF, grantees: ['service_role'] },
      { name: 'execute_sql', args: 'sql text', oid: '4343', def: DEF.replaceAll('grant_admin(uid uuid)', 'execute_sql(sql text)'), grantees: ['service_role'] },
    ],
  }

  it('the draft flips each object between kept and removed, and back to the same text', () => {
    const [f] = evaluateDrift('acme/app@aaaaaaa', [{ schema: 'public', table: 'api_keys', name: 'api_keys_owner_insert', permissive: true, roles: ['authenticated'], cmd: 'INSERT', qual: null, with_check: '(auth.uid() = owner_id)' }], [], (_m, _facts, migration) => ({ migration }) as never)
    const keep = f!.migration!
    expect(keep).toMatch(/^create policy api_keys_owner_insert on public\.api_keys$/m)
    const removed = setDriftChoices(keep, new Set(['public.api_keys.api_keys_owner_insert']))
    expect(removed).toContain('-- object: public.api_keys.api_keys_owner_insert | remove')
    expect(removed).toMatch(/^drop policy if exists api_keys_owner_insert on public\.api_keys;$/m)
    expect(removed).not.toMatch(/^create policy/m)
    expect(removed).toContain('-- keep| create policy api_keys_owner_insert on public.api_keys')
    // The drop sits right under its marker, so a draft cut short (the report text is capped) still has it.
    expect(removed).toContain('-- object: public.api_keys.api_keys_owner_insert | remove\ndrop policy if exists api_keys_owner_insert on public.api_keys;\n')
    expect(driftChoices(removed)).toEqual([{ target: 'public.api_keys.api_keys_owner_insert', choice: 'remove' }])
    expect(setDriftChoices(removed, new Set())).toBe(keep)
    // An object nobody named stays as it is; the report text gets the new draft in place.
    expect(setDriftChoices(keep, new Set(['public.other.x']))).toBe(keep)
    expect(withDraft('Why.\n```sql\nold\n```\nHow Mushi Mushi re-tests it: x', 'new')).toBe('Why.\n```sql\nnew\n```\nHow Mushi Mushi re-tests it: x')
  })

  it('a person removes one object and keeps the other; every later scan keeps that choice', async () => {
    const db = seed()
    await run.runSecurityCheck(db as never, P, deps(LIVE_TWO, REPO_WITH_READ_ONLY), 'manual')
    const rep = db.table('reports')[0]!
    // Only a person chooses: nothing fixes it on its own.
    expect(rep.custom_metadata).toEqual({ security_check: { person_only: true } })
    const out = await decideFindings(db as never, P, 'user-1', { action: 'remove', reportIds: [rep.id as string], reason: 'Nothing calls it any more', until: null, objects: ['public.execute_sql'] }, NOW)
    expect('results' in out && out.results).toEqual([expect.objectContaining({ outcome: 'chosen', detail: expect.stringContaining('Set to remove 1 (public.execute_sql); 1 kept.') })])
    const check = (r: Record<string, unknown>) => {
      const m = (r.environment as { securityCheck: { migration: string } }).securityCheck.migration
      expect(m).toContain('-- object: public.execute_sql | remove')
      expect(m).toMatch(/^drop function if exists public\.execute_sql\(sql text\);$/m)
      expect(m).toContain('-- object: public.grant_admin | keep')
      expect(m).toMatch(/^grant execute on function public\.grant_admin\(uid uuid\) to service_role;$/m)
      expect(r.description).toMatch(/^drop function if exists public\.execute_sql\(sql text\);$/m)
    }
    check(db.table('reports')[0]!)
    expect((db.table('reports')[0]!.custom_metadata as { security_check: { remove: unknown; person_only: boolean } }).security_check).toMatchObject({ person_only: true, remove: { objects: ['public.execute_sql'], reason: 'Nothing calls it any more', by: 'user-1', confirmed: true } })
    // The next scan redraws the draft from the live catalog: the choice stays.
    await run.runSecurityCheck(db as never, P, deps(LIVE_TWO, REPO_WITH_READ_ONLY), 'cron')
    check(db.table('reports')[0]!)
    // Keeping them all again writes both down.
    const back = await decideFindings(db as never, P, 'user-1', { action: 'remove', reportIds: [rep.id as string], reason: 'Kept after all', until: null, objects: [] }, NOW)
    expect('results' in back && back.results[0]!.outcome).toBe('chosen')
    expect((db.table('reports')[0]!.environment as { securityCheck: { migration: string } }).securityCheck.migration).not.toMatch(/^drop function/m)
  })

  describe('two apps on one Supabase project (drift-owner.ts)', () => {
    const OTHER = '1000000d-0000-4000-8000-000000000000'
    const ORG = '0000000a-0000-4000-8000-000000000000'
    const fn = (name: string, oid: string) => ({ name, args: '', oid, def: DEF.replaceAll('grant_admin(uid uuid)', `${name}()`), grantees: ['service_role'] })
    // App A declares app_a_*; app B declares app_b_*, including app_b_report.
    const repoOf = (names: string[]) => ({ ok: true as const, repo: 'acme/x', sha: SHA, files: [{ path: 'supabase/migrations/1.sql', text: names.map((n) => `create function public.${n}() returns void language sql security definer as $$ select 1 $$;`).join('\n') }] })
    const A = repoOf(['app_a_one', 'app_a_two', 'app_a_three'])
    const B = repoOf(['app_b_one', 'app_b_two', 'app_b_three', 'app_b_report'])
    // Live: A's hand-made function, B's own (declared by B), a tool's object, a shared helper, and A's declared one.
    const LIVE: Live = { policies: [{ schema: 'public', table: 'hear_hear_notes', name: 'Users can read own notes' }], definers: [fn('app_a_hand_made', '1'), fn('app_b_report', '2'), fn('kensaurus_wallet_check', '3'), fn('grant_admin', '4'), fn('app_a_one', '5')] }
    const twoApps = (otherRepo: typeof B | null) => {
      const db = seed({ projects: [{ id: P, name: 'app-a', organization_id: ORG }, { id: OTHER, name: 'app-b', organization_id: ORG }] })
      db.table('project_settings').push({ project_id: OTHER, supabase_project_ref: REF })
      const d = deps(LIVE, A)
      d.repoMigrations = async (_db, id) => (id === P ? A : otherRepo ?? { ok: false as const, reason: 'No GitHub repo is connected.' })
      return { db, d }
    }
    const reportOf = (db: FakeDb, target = 'objects') => db.table('reports').find((r) => {
      const sc = (r.environment as { securityCheck?: { ruleId?: string; target?: { name?: string } } }).securityCheck
      return sc?.ruleId === 'live_only' && sc.target?.name === target
    })!

    it("offers only A's own object for removal; B's object is left out; the rest are on the finding of objects no connected app made, never in a draft", async () => {
      const { db, d } = twoApps(B)
      await run.runSecurityCheck(db as never, P, d, 'manual')
      const r = reportOf(db)
      const sc = (r.environment as { securityCheck: { migration: string; facts: Record<string, unknown> } }).securityCheck
      expect(driftChoices(sc.migration).map((c) => c.target)).toEqual(['public.app_a_hand_made'])
      // No block, so no drop line and no write-down line, for anything that is not A's own.
      for (const other of ['app_b_report', 'kensaurus_wallet_check', 'grant_admin', 'hear_hear_notes']) expect(sc.migration).not.toContain(other)
      expect(sc.facts).toMatchObject({ sharedWith: ['app-b'], owned: ['public.app_a_hand_made'], excludedCount: 1, unclaimedCount: 0, ownerNote: null, otherApps: { 'app-b': 1 } })
      const outside = (reportOf(db, 'outside').environment as { securityCheck: { migration: string | null; facts: Record<string, unknown> } }).securityCheck
      expect(outside.migration).toBeNull()
      expect(outside.facts.unclaimed).toEqual(['public.hear_hear_notes.Users can read own notes', 'public.kensaurus_wallet_check', 'public.grant_admin'])
      expect(JSON.stringify(sc.facts)).not.toContain('app_b_report')
      // Removing an object that is not A's own is refused; A's own can be removed.
      const no = await decideFindings(db as never, P, 'user-1', { action: 'remove', reportIds: [r.id as string], reason: 'x', until: null, objects: ['public.grant_admin'], sharedLine: 'Shared.' }, NOW)
      expect('results' in no && no.results[0]!.outcome).toBe('skipped')
      expect(reportOf(db).description).not.toMatch(/^drop /m)
      const yes = await decideFindings(db as never, P, 'user-1', { action: 'remove', reportIds: [r.id as string], reason: 'unused', until: null, objects: ['public.app_a_hand_made'], sharedLine: 'Shared.' }, NOW)
      expect('results' in yes && yes.results[0]!.outcome).toBe('chosen')
      expect(reportOf(db).description).toMatch(/^drop function if exists public\.app_a_hand_made\(\);$/m)
      expect((reportOf(db).description as string).match(/^drop /gm)).toHaveLength(1)
    })

    it("B's repo cannot be read: nothing is A's own, nothing is in the draft, and the finding says why", async () => {
      const { db, d } = twoApps(null)
      await run.runSecurityCheck(db as never, P, d, 'manual')
      const sc = (reportOf(db).environment as { securityCheck: { migration: string | null; facts: Record<string, unknown> } }).securityCheck
      expect(sc.migration ?? '').not.toContain('-- object:')
      expect(sc.facts.owned).toEqual([])
      expect(sc.facts.ownerNote).toBe('Mushi Mushi could not read the migrations of app-b, which uses this database too.')
      expect(sc.facts.unclaimedCount).toBe(5)
      expect(reportOf(db, 'outside')).toBeUndefined()
    })

    it('two teams on one database: the other team\'s app is never read, named or pointed to, and nothing is offered', async () => {
      const { db, d } = twoApps(B)
      db.table('projects').find((p) => p.id === OTHER)!.organization_id = 'other-org'
      let readOther = false
      const inner = d.repoMigrations!
      d.repoMigrations = async (x, id) => { if (id === OTHER) readOther = true; return inner(x, id) }
      await run.runSecurityCheck(db as never, P, d, 'manual')
      expect(readOther).toBe(false)
      const sc = (reportOf(db).environment as { securityCheck: { facts: Record<string, unknown> } }).securityCheck
      expect(sc.facts.owned).toEqual([])
      expect(sc.facts.ownerNote).toBe('Mushi Mushi could not read the migrations of another app, which uses this database too.')
      expect(sc.facts.otherApps).toEqual({})
      expect(sc.facts.unclaimedCount).toBe(5)
      expect(reportOf(db, 'outside')).toBeUndefined()
      expect(JSON.stringify(db.table('reports'))).not.toContain('app-b')
    })
  })

  describe('one place per object on a shared database', () => {
    const OTHER = '1000000d-0000-4000-8000-000000000000'
    const ORG = '0000000a-0000-4000-8000-000000000000'
    const fn = (name: string, oid: string) => ({ name, args: '', oid, def: DEF.replaceAll('grant_admin(uid uuid)', `${name}()`), grantees: ['service_role'] })
    const repoOf = (names: string[], tables: string[] = []) => ({ ok: true as const, repo: 'acme/x', sha: SHA, files: [{ path: 'supabase/migrations/1.sql', text: [...names.map((n) => `create function public.${n}() returns void language sql security definer as $ select 1 $;`), ...tables.map((t) => `create table public.${t} (id int);`)].join('\n') }] })
    const A = repoOf(['app_a_one', 'app_a_two', 'app_a_three'])
    const B = repoOf(['app_b_one', 'app_b_two', 'app_b_three'], ['b_events'])
    // Live: A's own hand-made function; two of B's (its prefix, a policy on a table B creates);
    // three no connected app made (another product's table, a tool's function, a storage policy).
    const LIVE: Live = {
      policies: [
        { schema: 'public', table: 'b_events', name: 'b_events_insert_own' },
        { schema: 'public', table: 'hear_hear_notes', name: 'Users can read own notes' },
        { schema: 'storage', table: 'objects', name: 'tsumagoi_frigate_read' },
      ],
      definers: [fn('app_a_hand_made', '1'), fn('app_b_hand_made', '2'), fn('kenji_daily_digest', '3')],
    }
    const OUTSIDE = ['public.hear_hear_notes.Users can read own notes', 'storage.objects.tsumagoi_frigate_read', 'public.kenji_daily_digest']
    const twoApps = (opts: { firstConnected: 'a' | 'b' }) => {
      const a = { id: P, name: 'app-a', organization_id: ORG, created_at: opts.firstConnected === 'a' ? '2026-01-01T00:00:00Z' : '2026-03-01T00:00:00Z' }
      const b = { id: OTHER, name: 'app-b', organization_id: ORG, created_at: opts.firstConnected === 'b' ? '2026-01-01T00:00:00Z' : '2026-03-01T00:00:00Z' }
      const db = seed({ projects: [a, b] })
      db.table('project_settings').push({ project_id: OTHER, supabase_project_ref: REF })
      const d = deps(LIVE, A)
      d.repoMigrations = async (_db, id) => (id === P ? A : B)
      return { db, d }
    }
    const liveOnlyReports = (db: FakeDb) => db.table('reports').filter((r) => (r.environment as { securityCheck?: { ruleId?: string } }).securityCheck?.ruleId === 'live_only')
    const factsOf = (r: Record<string, unknown>) => (r.environment as { securityCheck: { facts: Record<string, unknown>; target: { name: string } } }).securityCheck

    it('the first-connected app: its own objects to decide on, the other app\'s only counted, and ONE finding of objects no connected app made', async () => {
      const { db, d } = twoApps({ firstConnected: 'a' })
      const s = await run.runSecurityCheck(db as never, P, d, 'manual')
      const own = s.findings.find((f) => f.ruleId === 'live_only' && f.target.name === 'objects')!
      expect(own.message).toContain('2 more belong to other connected apps (app-b 2) and are on their own findings.')
      expect(own.message).not.toContain('hear_hear')
      expect(driftChoices(own.migration!).map((c) => c.target)).toEqual(['public.app_a_hand_made'])
      const outside = s.findings.find((f) => f.ruleId === 'live_only' && f.target.name === 'outside')!
      expect(outside).toMatchObject({ title: 'Policies and functions no connected app made', severity: 'low', migration: null })
      expect(outside.message).toContain("3 policies and functions in this database are not in any connected app's migrations: hear_ 1 · kenji_ 1 · tsumagoi_ 1.")
      expect(outside.message).toContain('Shown on app-a because it was the first connected to this database.')
      expect([...(outside.targets ?? [])].sort()).toEqual([...OUTSIDE].sort())
      const rows = liveOnlyReports(db)
      expect(rows).toHaveLength(2)
      expect(factsOf(rows.find((r) => factsOf(r).target.name === 'objects')!).facts).toMatchObject({ owned: ['public.app_a_hand_made'], unclaimed: [], otherApps: { 'app-b': 2 } })
      // Nothing of B's and nothing outside is ever in a draft.
      for (const r of rows) for (const x of ['app_b_hand_made', 'b_events_insert_own', 'hear_hear_notes', 'kenji_daily_digest']) expect(String(r.description)).not.toMatch(new RegExp(`^(drop|create).*${x}`, 'm'))
    })

    it('an app that was not first: no list of outside objects, only where they are', async () => {
      const { db, d } = twoApps({ firstConnected: 'b' })
      const s = await run.runSecurityCheck(db as never, P, d, 'manual')
      expect(s.findings.some((f) => f.target.name === 'outside')).toBe(false)
      const own = s.findings.find((f) => f.ruleId === 'live_only')!
      expect(own.message).toContain('3 more that no connected app made are listed once, on app-b.')
      expect(own.targets).toEqual(['public.app_a_hand_made'])
    })

    it("a report from before (lets-talk's 1,014 objects): its objects moved, so it closes as moved, never as verified", async () => {
      const { db, d } = twoApps({ firstConnected: 'b' })
      // app-b's repo cannot be read yet: this app's one report lists every object as unclaimed.
      const noOwn = { ...LIVE, definers: LIVE.definers.filter((f) => f.name !== 'app_a_hand_made') }
      d.mcpFor = deps(noOwn, A).mcpFor
      const readBoth = d.repoMigrations!
      d.repoMigrations = async (x, id) => (id === P ? A : { ok: false as const, reason: 'No GitHub repo is connected.' })
      await run.runSecurityCheck(db as never, P, d, 'manual')
      const before = liveOnlyReports(db)
      expect(before).toHaveLength(1)
      expect(factsOf(before[0]!).facts.targets).toHaveLength(5)
      // Both repos read: nothing here is this app's, the rest is on app-b and on app-b's outside finding.
      d.repoMigrations = readBoth
      linear.finish.mockClear()
      const s = await run.runSecurityCheck(db as never, P, d, 'cron')
      const r = db.table('reports').find((x) => x.id === before[0]!.id)!
      expect(linear.finish).not.toHaveBeenCalled()
      expect(r).toMatchObject({ status: 'dismissed', closed_reason: 'moved_to_other_app' })
      expect(r.fixed_at ?? null).toBeNull()
      const res = (r.custom_metadata as { resolution: { kind: string; proof: string; still: number } }).resolution
      expect(res).toMatchObject({ kind: 'drift_moved', still: 5 })
      expect(res.proof).toBe("Moved, not fixed: 5 objects it listed still exist, now shown on app-b's finding of objects no connected app made and app-b's own finding.")
      expect(s.closed).toEqual([])
      expect(s.moved).toEqual([{ reportId: r.id, key: r.pattern_key, proof: res.proof }])
    })

    it('the finding of objects no connected app made goes when another repo cannot be read: the closed report says where they are now', async () => {
      const { db, d } = twoApps({ firstConnected: 'a' })
      await run.runSecurityCheck(db as never, P, d, 'manual')
      const outside = liveOnlyReports(db).find((r) => factsOf(r).target.name === 'outside')!
      d.repoMigrations = async (_db, id) => (id === P ? A : { ok: false as const, reason: 'No GitHub repo is connected.' })
      const s = await run.runSecurityCheck(db as never, P, d, 'cron')
      expect(db.table('reports').find((r) => r.id === outside.id)).toMatchObject({ status: 'dismissed', closed_reason: 'moved_to_other_app' })
      expect(s.moved).toEqual([expect.objectContaining({ proof: 'Moved, not fixed: 3 objects it listed still exist, now shown on this app\'s finding "Policies and functions made outside your migrations".' })])
    })

    it("another team's app joins the database: the old report stays open, and nothing says whose app it is", async () => {
      const { db, d } = twoApps({ firstConnected: 'a' })
      await run.runSecurityCheck(db as never, P, d, 'manual')
      const outside = liveOnlyReports(db).find((r) => factsOf(r).target.name === 'outside')!
      const [status, before] = [outside.status, JSON.stringify(outside)]
      const JOINED = '1000000e-0000-4000-8000-000000000000'
      db.table('projects').push({ id: JOINED, name: 'their-app', organization_id: 'other-org', created_at: '2026-04-01T00:00:00Z' })
      db.table('project_settings').push({ project_id: JOINED, supabase_project_ref: REF })
      const s = await run.runSecurityCheck(db as never, P, d, 'cron')
      const now = db.table('reports').find((r) => r.id === outside.id)!
      expect(now.status).toBe(status)
      expect(now.closed_reason ?? null).toBeNull()
      expect(JSON.stringify(now)).toBe(before)
      expect(s.moved).toBeUndefined()
      expect(s.closed).toEqual([])
      expect(s.warnings).toContain('3 objects an earlier report lists still exist, and Mushi Mushi cannot tell which app made them, so that report stays open.')
      expect(s.warnings.join(' ')).not.toMatch(/their-app|workspace|team/)
      expect(JSON.stringify(db.table('reports'))).not.toContain('their-app')
    })

    it('objects really dropped still close as verified', async () => {
      const { db, d } = twoApps({ firstConnected: 'a' })
      await run.runSecurityCheck(db as never, P, d, 'manual')
      expect(liveOnlyReports(db)).toHaveLength(2)
      d.mcpFor = deps({ policies: [], definers: [] }, A).mcpFor
      const s = await run.runSecurityCheck(db as never, P, d, 'cron')
      expect(liveOnlyReports(db).map((r) => r.status).sort()).toEqual(['verified', 'verified'])
      expect(s.moved).toBeUndefined()
      expect(s.closed).toHaveLength(2)
    })
  })

  it('a removal saved before the Security page asked again is not applied, and every dispatch reads it as waiting', async () => {
    const db = seed()
    await run.runSecurityCheck(db as never, P, deps(LIVE_TWO, REPO_WITH_READ_ONLY), 'manual')
    const rep = db.table('reports')[0]!
    // A plan saved before hotfix #1387: no `confirmed`.
    rep.custom_metadata = { security_check: { person_only: true, remove: { objects: ['public.execute_sql'], reason: 'old plan', at: '2026-12-04', by: 'user-1' } } }
    rep.environment = { securityCheck: { ...(rep.environment as { securityCheck: Record<string, unknown> }).securityCheck, migration: setDriftChoices((rep.environment as { securityCheck: { migration: string } }).securityCheck.migration, new Set(['public.execute_sql'])) } }
    expect(driftRemovalAwaitingConfirm(rep)).toEqual(['public.execute_sql'])
    expect((await driftConfirmBlocks(db as never, [rep.id as string])).get(rep.id as string)).toBe('Confirm these removals on the page "Is it safe to ship?" first: tick the objects to remove there and press Fix it. Waiting: public.execute_sql.')
    // The next scan redraws the draft without the unconfirmed drop; the plan stays, still waiting.
    await run.runSecurityCheck(db as never, P, deps(LIVE_TWO, REPO_WITH_READ_ONLY), 'cron')
    const after = db.table('reports')[0]!
    expect(driftChoices((after.environment as { securityCheck: { migration: string } }).securityCheck.migration).map((c) => c.choice)).toEqual(['keep', 'keep'])
    expect(after.description).not.toMatch(/^drop /m)
    expect(driftRemovalAwaitingConfirm(after)).toEqual(['public.execute_sql'])
    // Confirmed on the Security page (decide is console-only): no longer waiting, and the drop is back.
    await decideFindings(db as never, P, 'user-1', { action: 'remove', reportIds: [rep.id as string], reason: 'checked again', until: null, objects: ['public.execute_sql'] }, NOW)
    expect((db.table('reports')[0]!.custom_metadata as { security_check: { remove: { confirmed: boolean } } }).security_check.remove.confirmed).toBe(true)
    expect(driftRemovalAwaitingConfirm(db.table('reports')[0]!)).toBeNull()
    expect((await driftConfirmBlocks(db as never, [rep.id as string])).size).toBe(0)
    await run.runSecurityCheck(db as never, P, deps(LIVE_TWO, REPO_WITH_READ_ONLY), 'cron')
    expect(db.table('reports')[0]!.description).toMatch(/^drop function if exists public\.execute_sql\(sql text\);$/m)
    // Not a drift report, or a read error: never a false pass.
    expect(driftRemovalAwaitingConfirm({ environment: { securityCheck: { ruleId: 'rls_off_exposed' } }, custom_metadata: rep.custom_metadata })).toBeNull()
    const broken = makeFakeDb({} as never, { failRead: () => ({ code: 'XX000', message: 'down' }) })
    expect((await driftConfirmBlocks(broken as never, ['r1'])).get('r1')).toContain('could not check')
  })

  it('a scan that closes or notes the report keeps person_only and the choice: an API accept that lapses, a merged fix not applied', async () => {
    const db = seed()
    await run.runSecurityCheck(db as never, P, deps(LIVE_TWO, REPO_WITH_READ_ONLY), 'manual')
    const id = db.table('reports')[0]!.id as string
    await decideFindings(db as never, P, 'user-1', { action: 'remove', reportIds: [id], reason: 'Nothing calls it', until: null, objects: ['public.execute_sql'] }, NOW)
    const sc = () => (db.table('reports')[0]!.custom_metadata as { security_check: Record<string, unknown> }).security_check
    // Accepted through the API (the settings), not the console: the next scan closes the report itself.
    db.tables.security_check_settings[0]!.overrides = { accepted: [{ target: 'drift:objects', reason: 'reviewed', at: '2026-12-04', only: ['public.grant_admin', 'public.execute_sql'] }] }
    await run.runSecurityCheck(db as never, P, deps(LIVE_TWO, REPO_WITH_READ_ONLY), 'cron')
    expect(db.table('reports')[0]).toMatchObject({ status: 'dismissed', closed_reason: 'working_as_intended' })
    expect(sc()).toMatchObject({ person_only: true, remove: { objects: ['public.execute_sql'] }, accepted: { reason: 'reviewed' } })
    // A new live-only definer: the acceptance lapses and the report reopens, still for a person only.
    const LIVE_THREE: Live = { ...LIVE_TWO, definers: [...LIVE_TWO.definers, { name: 'grant_more', args: '', oid: '4444', def: DEF.replaceAll('grant_admin(uid uuid)', 'grant_more()'), grantees: null }] }
    await run.runSecurityCheck(db as never, P, deps(LIVE_THREE, REPO_WITH_READ_ONLY), 'cron')
    expect(db.table('reports')[0]).toMatchObject({ status: 'reopened' })
    expect(sc()).toMatchObject({ person_only: true })
    // Its fix merged but is not applied yet: the scan's still-open note keeps both.
    db.tables.reports[0]!.status = 'fixed'
    await run.runSecurityCheck(db as never, P, deps(LIVE_THREE, REPO_WITH_READ_ONLY), 'cron')
    expect(sc()).toMatchObject({ person_only: true, remove: { objects: ['public.execute_sql'] }, live: 'still_open' })
  })

  it('refuses objects the latest scan does not name, a running fix, and other findings', async () => {
    const db = seed()
    await run.runSecurityCheck(db as never, P, deps(LIVE_TWO, REPO_WITH_READ_ONLY), 'manual')
    const id = db.table('reports')[0]!.id as string
    const before = JSON.stringify(db.table('reports')[0])
    const decide = (objects: string[]) => decideFindings(db as never, P, 'user-1', { action: 'remove', reportIds: [id], reason: 'why', until: null, objects }, NOW)
    const outside = await decide(['public.execute_sql', 'public.drop_everything'])
    expect('results' in outside && outside.results[0]).toMatchObject({ outcome: 'skipped', detail: expect.stringContaining('public.drop_everything') })
    expect(JSON.stringify(db.table('reports')[0])).toBe(before)
    db.tables.reports[0]!.status = 'fixing'
    const running = await decide(['public.execute_sql'])
    expect('results' in running && running.results[0]).toMatchObject({ outcome: 'skipped', detail: expect.stringContaining('A fix is running') })
    // A second id that can never equal the first (the fake db's ids are random; editing one could collide).
    const other = id === OTHER_ID ? OTHER_ID.replace('aaaa', 'bbbb') : OTHER_ID
    expect(await decideFindings(db as never, P, 'user-1', { action: 'remove', reportIds: [id, other], reason: 'why', until: null, objects: [] }, NOW)).toEqual({ error: 'Choose what to remove on one finding at a time.' })
  })
})

describe('accepting a list of live-only objects covers those objects only', () => {
  it('stays accepted for the same objects, and opens again when a new one appears', async () => {
    const accepted = parseOverrides({ accepted: [{ target: 'drift:objects', reason: 'made by the Supabase dashboard on purpose', at: '2026-12-04', only: ['public.api_keys.api_keys_owner_insert'] }] })
    const db = seed()
    const s1 = await run.runSecurityCheck(db as never, P, deps(LIVE_ONLY_POLICY, REPO_WITH_READ_ONLY), 'manual')
    const f = s1.findings.find((x) => x.ruleId === 'live_only')!
    // Same targets: accepted.
    const base = { ruleId: 'live_only' as const, key: f.key, target: { kind: 'drift' as const, name: 'objects' }, baseSeverity: 'medium' as const, severity: 'medium' as const, title: f.title, message: f.message, probe: null, evidence: null, migration: null, advisors: [] }
    expect(finalizeFindings([{ ...base, facts: { targets: ['public.api_keys.api_keys_owner_insert'], targetCount: 1 } }], accepted)[0]!.accepted).toMatchObject({ reason: 'made by the Supabase dashboard on purpose' })
    const lapsed = finalizeFindings([{ ...base, facts: { targets: ['public.api_keys.api_keys_owner_insert', 'public.notes.new_one'], targetCount: 2 } }], accepted)[0]!
    expect(lapsed.accepted).toBeNull()
    expect(lapsed.facts.newSinceAccepted).toEqual(['public.notes.new_one'])
  })
})

describe('reading the repo migrations', () => {
  const repo = { ref: { owner: 'acme', repo: 'app' }, token: 't', repoUrl: 'https://github.com/acme/app', defaultBranchHint: 'main' }
  const reader = (over: Partial<RepoReaderDeps> = {}): RepoReaderDeps => ({
    resolveRepos: async () => [{ ok: true, repo: repo as never }],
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
    expect(await reason({ resolveRepos: async () => [{ ok: false, repoConnected: false, tokenAvailable: false, reason: 'x' }] })).toContain('No GitHub repo is connected')
    expect(await reason({ resolveRepos: async () => [{ ok: false, repoConnected: true, tokenAvailable: false, reason: 'No GitHub token is stored for this project.' }] })).toContain('Reconnect GitHub')
    expect(await reason({ listTree: async () => ({ truncated: true, entries: [] }) })).toContain('too large for GitHub to list')
    expect(await reason({ listTree: async () => ({ truncated: false, entries: [{ path: 'src/a.ts', size: 1, sha: 'x' }] }) })).toContain('No SQL migrations found in acme/app at aaaaaaa')
    expect(await reason({ readBlobs: async (_r, _s, paths) => new Map(paths.map((p) => [p, null])) })).toContain('could not read 1 of 2 SQL files')
    expect(await reason({ getDefaultHead: async () => { throw new Error('the stored GitHub token cannot read this repo') } })).toContain('could not read acme/app: the stored GitHub token cannot read this repo')
    // Past the caps the run would risk the function's CPU and memory limits: never read, "not checked" instead.
    expect(MAX_MIGRATION_BYTES).toBeLessThanOrEqual(16 * 1024 * 1024)
    const many = (n: number, size: number) => ({ truncated: false, entries: Array.from({ length: n }, (_, i) => ({ path: `supabase/migrations/${i}.sql`, size, sha: `s${i}` })) })
    let read = 0
    const counted = { readBlobs: async (_r: unknown, _s: unknown, paths: readonly string[]) => { read += paths.length; return new Map(paths.map((p) => [p, ''])) } }
    expect(await reason({ ...counted, listTree: async () => many(2, MAX_MIGRATION_BYTES / 2 + 1) })).toContain('more than the 16 MB Mushi Mushi reads in one run')
    expect(await reason({ ...counted, listTree: async () => many(MAX_MIGRATION_FILES + 1, 1) })).toContain(`more than the ${MAX_MIGRATION_FILES} Mushi Mushi reads`)
    expect(read).toBe(0)
  })

  describe('a website and a server in two repos', () => {
    const site = { ...repo, ref: { owner: 'acme', repo: 'site' } }
    const server = { ...repo, ref: { owner: 'acme', repo: 'server' } }
    const entry = (path: string, size = 10) => ({ path, size, sha: path })
    const two = (siteFiles: Array<ReturnType<typeof entry>>, serverFiles: Array<ReturnType<typeof entry>>, over: Partial<RepoReaderDeps> = {}) =>
      readRepoMigrations(db, P, reader({
        resolveRepos: async () => [{ ok: true, repo: site as never }, { ok: true, repo: server as never }],
        listTree: async (r) => ({ truncated: false, entries: r.ref.repo === 'site' ? siteFiles : serverFiles }),
        ...over,
      }))
    const SERVER = [entry('supabase/migrations/1.sql'), entry('supabase/migrations/2.sql')]

    it('reads both, and names the one with the most migrations: a fix belongs there', async () => {
      const r = await two([entry('supabase/old.sql')], SERVER)
      expect(r).toMatchObject({ ok: true, repo: 'acme/server' })
      expect(r.ok && r.files.map((f) => f.path)).toEqual(['supabase/old.sql', 'supabase/migrations/1.sql', 'supabase/migrations/2.sql'])
    })

    it('passes over a repo without SQL, and says so when neither has any', async () => {
      expect(await two([entry('src/a.ts')], SERVER)).toMatchObject({ ok: true, repo: 'acme/server' })
      expect(await two([entry('src/a.ts')], [entry('src/b.ts')])).toMatchObject({ ok: false, reason: expect.stringContaining('No SQL migrations found in acme/site') })
    })

    it('is not checked when either repo cannot be read: half the migrations cannot say what is missing', async () => {
      expect(await two([entry('supabase/old.sql')], SERVER, {
        getDefaultHead: async (r) => { if (r.ref.repo === 'server') throw new Error('no access'); return { branch: 'main', sha: SHA } },
      })).toMatchObject({ ok: false, reason: expect.stringContaining('could not read acme/server: no access') })
    })

    it('counts both repos against one limit', async () => {
      const mb5 = (n: number) => entry(`supabase/${n}.sql`, 5 * 1024 * 1024)
      expect(await two([mb5(1), mb5(2)], [mb5(3), mb5(4)], { readBlobText: async () => '' }))
        .toMatchObject({ ok: false, reason: expect.stringContaining("acme/server's SQL migrations, with those of your other repos, are 20 MB") })
    })
  })
})
