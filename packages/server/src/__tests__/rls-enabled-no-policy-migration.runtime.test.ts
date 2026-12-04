/**
 * FILE: rls-enabled-no-policy-migration.runtime.test.ts
 * PURPOSE: Migration 20261204090000 closes Supabase advisor lint 0008
 *          (rls_enabled_no_policy) on public tables that have row level
 *          security on and no policy. Service-role-only tables in this
 *          repo used that shape on purpose (deny by default); the advisor
 *          still flags it. A PERMISSIVE deny-all policy silences the lint
 *          without opening a client path, and a later permissive policy
 *          can grant access. service_role keeps BYPASSRLS.
 *
 * OVERVIEW:
 * - Builds the advisor's catalog query on PGlite against a stub schema
 * - Shows the lint hits a table with RLS on and no policy
 * - Applies the migration as separate autocommitted statements, with no
 *   outer transaction, and checks lock_timeout is 5s while the policy is
 *   created and restored to the previous value afterwards
 * - Checks the deny-all policy is PERMISSIVE, skips tables that already
 *   have a policy, and is idempotent when the same case applies it twice
 * - Seeds a row and queries as anon, authenticated, and service_role after
 *   that case has applied the migration itself
 * - Adds a permissive client policy and checks that role can read and write
 * - Checks docs/stats.md records the SQL and Helm migration counts
 *
 * DEPENDENCIES:
 * - @electric-sql/pglite
 * - packages/server/supabase/migrations/20261204090000_rls_enabled_no_policy.sql
 * - deploy/helm/migrations/20261204090000_rls_enabled_no_policy.sql
 *
 * USAGE:
 * - pnpm --filter @mushi-mushi/server exec vitest run src/__tests__/rls-enabled-no-policy-migration.runtime.test.ts
 *
 * NOTES:
 * - Does not replay the full migration history. The fixture is the lint
 *   condition, not Mushi's live catalog.
 * - Each Postgres case builds a new database. psql -f autocommits every
 *   statement, and one PGlite exec of a whole file wraps them in one
 *   transaction, so the lock_timeout case runs the split statements.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const REPO_ROOT = resolve(__dirname, '../../../..');
const MIGRATION_PATH = resolve(
  __dirname,
  '../../supabase/migrations/20261204090000_rls_enabled_no_policy.sql',
);
const HELM_MIGRATION_PATH = resolve(
  REPO_ROOT,
  'deploy/helm/migrations/20261204090000_rls_enabled_no_policy.sql',
);
const MIGRATION = readFileSync(MIGRATION_PATH, 'utf8');
const HELM_MIGRATION = readFileSync(HELM_MIGRATION_PATH, 'utf8');

const PERMISSIVE_DENY =
  'CREATE POLICY %I ON public.%I AS PERMISSIVE FOR ALL TO public USING (false) WITH CHECK (false)';

/** Supabase database linter 0008: RLS enabled, no policy, public schema. */
const ADVISOR_0008 = `
select c.relname as relname
  from pg_catalog.pg_class c
  join pg_catalog.pg_namespace n on n.oid = c.relnamespace
 where n.nspname = 'public'
   and c.relkind in ('r', 'p')
   and c.relrowsecurity
   and not exists (select 1 from pg_catalog.pg_policy p where p.polrelid = c.oid)
 order by 1
`;

const FIXTURE = `
  create role anon nologin;
  create role authenticated nologin;
  create role service_role nologin bypassrls;
  create table public.open_cache (id int primary key, body text);
  create table public.already_gated (id int primary key);
  create table public.rls_off (id int primary key);
  alter table public.open_cache enable row level security;
  alter table public.already_gated enable row level security;
  create policy already_gated_member_select on public.already_gated for select to authenticated using (true);
  grant select, insert on public.open_cache to anon, authenticated, service_role;
  grant select on public.already_gated, public.rls_off to anon, authenticated, service_role;
  insert into public.open_cache (id, body) values (1, 'secret');
`;

/**
 * Split on semicolons the way `psql -f` does. Dollar quotes, strings, and
 * comments stay intact. One exec of the whole file would run every statement
 * in a single transaction and hide a timeout that only works inside the DO block.
 */
function splitSqlStatements(sql: string): string[] {
  const statements: string[] = [];
  let current = '';
  let i = 0;
  let dollar: string | null = null;
  while (i < sql.length) {
    if (dollar) {
      if (sql.startsWith(dollar, i)) {
        current += dollar;
        i += dollar.length;
        dollar = null;
        continue;
      }
      current += sql[i];
      i += 1;
      continue;
    }
    if (sql.startsWith('--', i)) {
      const nl = sql.indexOf('\n', i);
      const end = nl === -1 ? sql.length : nl + 1;
      current += sql.slice(i, end);
      i = end;
      continue;
    }
    if (sql.startsWith('/*', i)) {
      const end = sql.indexOf('*/', i + 2);
      const until = end === -1 ? sql.length : end + 2;
      current += sql.slice(i, until);
      i = until;
      continue;
    }
    if (sql[i] === "'") {
      current += "'";
      i += 1;
      while (i < sql.length) {
        current += sql[i];
        if (sql[i] === "'" && sql[i + 1] === "'") {
          current += sql[i + 1];
          i += 2;
          continue;
        }
        if (sql[i] === "'") {
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }
    if (sql[i] === '$') {
      const tag = /^\$[A-Za-z_]*\$/.exec(sql.slice(i))?.[0];
      if (tag) {
        dollar = tag;
        current += tag;
        i += tag.length;
        continue;
      }
    }
    if (sql[i] === ';') {
      const statement = current.trim();
      if (statement) statements.push(statement);
      current = '';
      i += 1;
      continue;
    }
    current += sql[i];
    i += 1;
  }
  const tail = current.trim();
  if (tail) statements.push(tail);
  return statements;
}

function sqlMigrationCount(dir: string): number {
  return readdirSync(dir).filter((name) => name.endsWith('.sql')).length;
}

let db: PGlite;

async function lockTimeout(): Promise<string> {
  const { rows } = await db.query<{ v: string }>(`select current_setting('lock_timeout') as v`);
  return rows[0]?.v ?? '';
}

async function inTransaction(): Promise<boolean> {
  const { rows } = await db.query<{ in_tx: boolean }>(
    `select txid_current_if_assigned() is not null as in_tx`,
  );
  return rows[0]?.in_tx === true;
}

/** Apply each top-level statement on its own. No BEGIN, so a timeout set before the DO block cannot leak into it. */
async function applyMigration(): Promise<void> {
  for (const statement of splitSqlStatements(MIGRATION)) {
    await db.exec(statement);
  }
}

async function asRole<T>(role: string, run: () => Promise<T>): Promise<T> {
  await db.exec(`set role ${role}`);
  try {
    return await run();
  } finally {
    await db.exec('reset role');
  }
}

async function selectOpenCache(): Promise<Array<{ id: number; body: string }>> {
  const { rows } = await db.query<{ id: number; body: string }>(
    `select id, body from public.open_cache order by id`,
  );
  return rows;
}

describe('migration 20261204090000_rls_enabled_no_policy source', () => {
  it('sets a transaction-local lock_timeout inside the DO block and restores it in both copies', () => {
    expect(HELM_MIGRATION).toBe(MIGRATION);
    const doAt = MIGRATION.indexOf('DO $$');
    const block = MIGRATION.slice(doAt, MIGRATION.indexOf('$$;', doAt));
    const savedAt = block.indexOf("prev_lock_timeout := current_setting('lock_timeout');");
    const setAt = block.indexOf("PERFORM set_config('lock_timeout', '5s', true);");
    const policyAt = block.indexOf(PERMISSIVE_DENY);
    const restoreAt = block.indexOf("PERFORM set_config('lock_timeout', prev_lock_timeout, true);");
    expect(doAt).toBeGreaterThanOrEqual(0);
    expect(savedAt).toBeGreaterThanOrEqual(0);
    expect(setAt).toBeGreaterThan(savedAt);
    expect(policyAt).toBeGreaterThan(setAt);
    expect(restoreAt).toBeGreaterThan(policyAt);
    expect(MIGRATION.slice(0, doAt)).not.toMatch(/set_config\s*\(|set\s+(local\s+)?lock_timeout/i);
    expect(MIGRATION).not.toMatch(/AS RESTRICTIVE/);
  });

  it('is one autocommitted statement, so the timeout is not a separate statement', () => {
    const sample = [
      '-- note',
      "set local lock_timeout = '5s';",
      'DO $$',
      'BEGIN',
      "  PERFORM set_config('lock_timeout', '5s', true);",
      'END',
      '$$;',
    ].join('\n');
    expect(splitSqlStatements(sample)).toEqual([
      "-- note\nset local lock_timeout = '5s'",
      "DO $$\nBEGIN\n  PERFORM set_config('lock_timeout', '5s', true);\nEND\n$$",
    ]);
    const statements = splitSqlStatements(MIGRATION);
    expect(statements).toHaveLength(1);
    expect(statements[0]).toContain('DO $$');
    expect(statements[0]).toContain("PERFORM set_config('lock_timeout', '5s', true);");
    expect(statements[0]).toContain("PERFORM set_config('lock_timeout', prev_lock_timeout, true);");
  });

  it('records the SQL and Helm migration counts in docs/stats.md', () => {
    const stats = readFileSync(resolve(REPO_ROOT, 'docs/stats.md'), 'utf8');
    const sqlCount = sqlMigrationCount(resolve(REPO_ROOT, 'packages/server/supabase/migrations'));
    const helmCount = sqlMigrationCount(resolve(REPO_ROOT, 'deploy/helm/migrations'));
    expect(stats).toContain(`| SQL migrations | ${sqlCount} |`);
    expect(stats).toContain(`| Helm migration mirror | ${helmCount} |`);
    expect(sqlCount).toBe(helmCount);
  });
});

describe('migration 20261204090000_rls_enabled_no_policy on Postgres', () => {
  beforeEach(async () => {
    db = new PGlite();
    await db.waitReady;
    await db.exec(FIXTURE);
  }, 30_000);

  afterEach(async () => {
    await db?.close();
  });

  it('reproduces lint 0008 on a public table with RLS on and no policy', async () => {
    const { rows } = await db.query<{ relname: string }>(ADVISOR_0008);
    expect(rows.map((r) => r.relname)).toEqual(['open_cache']);
  });

  it('applies a 5s lock_timeout while creating the policy, with no outer transaction', async () => {
    await db.exec(`
      create table lock_timeout_seen (val text);
      create function capture_lock_timeout() returns event_trigger language plpgsql as $fn$
      begin
        insert into lock_timeout_seen(val) values (current_setting('lock_timeout'));
      end
      $fn$;
      create event trigger capture_lock_timeout on ddl_command_end
        when tag in ('CREATE POLICY')
        execute function capture_lock_timeout();
    `);
    expect(await lockTimeout()).toBe('0');
    expect(await inTransaction()).toBe(false);
    await applyMigration();
    const seen = await db.query<{ val: string }>(`select val from lock_timeout_seen`);
    expect(seen.rows.map((r) => r.val)).toEqual(['5s']);
    expect(await lockTimeout()).toBe('0');
    expect(await inTransaction()).toBe(false);
    const { rows } = await db.query<{ relname: string }>(ADVISOR_0008);
    expect(rows).toEqual([]);
  });

  it('restores the surrounding transaction lock_timeout after the block', async () => {
    await db.exec('begin');
    await db.exec(`set local lock_timeout = '2s'`);
    await applyMigration();
    expect(await lockTimeout()).toBe('2s');
    const { rows } = await db.query<{ relname: string }>(ADVISOR_0008);
    expect(rows).toEqual([]);
    await db.exec('commit');
    expect(await lockTimeout()).toBe('0');
  });

  it('adds a permissive deny-all on that table, skips tables that already have a policy, and stays idempotent when applied twice', async () => {
    await applyMigration();
    await applyMigration();

    const { rows } = await db.query<{ relname: string }>(ADVISOR_0008);
    expect(rows).toEqual([]);

    const policies = await db.query<{
      tablename: string;
      policyname: string;
      cmd: string;
      permissive: string;
    }>(
      `select tablename, policyname, cmd, permissive from pg_policies where schemaname = 'public' order by 1, 2`,
    );
    expect(policies.rows).toEqual([
      {
        tablename: 'already_gated',
        policyname: 'already_gated_member_select',
        cmd: 'SELECT',
        permissive: 'PERMISSIVE',
      },
      {
        tablename: 'open_cache',
        policyname: 'deny_all_open_cache',
        cmd: 'ALL',
        permissive: 'PERMISSIVE',
      },
    ]);

    const off = await db.query<{ relrowsecurity: boolean }>(
      `select relrowsecurity from pg_class where relname = 'rls_off'`,
    );
    expect(off.rows[0]?.relrowsecurity).toBe(false);
  });

  it('blocks anon and authenticated, keeps service_role, and lets a later permissive policy grant access', async () => {
    await applyMigration();
    const applied = await db.query<{ policyname: string; permissive: string }>(
      `select policyname, permissive from pg_policies where schemaname = 'public' and tablename = 'open_cache'`,
    );
    expect(applied.rows).toEqual([{ policyname: 'deny_all_open_cache', permissive: 'PERMISSIVE' }]);

    expect(await asRole('anon', selectOpenCache)).toEqual([]);
    expect(await asRole('authenticated', selectOpenCache)).toEqual([]);
    expect(await asRole('service_role', selectOpenCache)).toEqual([{ id: 1, body: 'secret' }]);
    await expect(
      asRole('anon', () => db.query(`insert into public.open_cache (id, body) values (9, 'anon')`)),
    ).rejects.toThrow(/row-level security/);
    await expect(
      asRole('authenticated', () =>
        db.query(`insert into public.open_cache (id, body) values (8, 'auth')`),
      ),
    ).rejects.toThrow(/row-level security/);
    await asRole('service_role', () =>
      db.query(`insert into public.open_cache (id, body) values (2, 'svc')`),
    );
    expect(await asRole('service_role', selectOpenCache)).toEqual([
      { id: 1, body: 'secret' },
      { id: 2, body: 'svc' },
    ]);

    await db.exec(`
      create policy open_cache_authenticated_all
        on public.open_cache
        for all
        to authenticated
        using (true)
        with check (true);
    `);

    expect(await asRole('authenticated', selectOpenCache)).toEqual([
      { id: 1, body: 'secret' },
      { id: 2, body: 'svc' },
    ]);
    await asRole('authenticated', () =>
      db.query(`insert into public.open_cache (id, body) values (3, 'client')`),
    );
    expect(await asRole('authenticated', selectOpenCache)).toEqual([
      { id: 1, body: 'secret' },
      { id: 2, body: 'svc' },
      { id: 3, body: 'client' },
    ]);
    expect(await asRole('anon', selectOpenCache)).toEqual([]);
    await expect(
      asRole('anon', () =>
        db.query(`insert into public.open_cache (id, body) values (7, 'anon-again')`),
      ),
    ).rejects.toThrow(/row-level security/);
    expect(await asRole('service_role', selectOpenCache)).toEqual([
      { id: 1, body: 'secret' },
      { id: 2, body: 'svc' },
      { id: 3, body: 'client' },
    ]);

    await applyMigration();
    const policies = await db.query<{
      tablename: string;
      policyname: string;
      permissive: string;
    }>(
      `select tablename, policyname, permissive from pg_policies where schemaname = 'public' and tablename = 'open_cache' order by 2`,
    );
    expect(policies.rows).toEqual([
      { tablename: 'open_cache', policyname: 'deny_all_open_cache', permissive: 'PERMISSIVE' },
      {
        tablename: 'open_cache',
        policyname: 'open_cache_authenticated_all',
        permissive: 'PERMISSIVE',
      },
    ]);
    expect(await asRole('authenticated', selectOpenCache)).toEqual([
      { id: 1, body: 'secret' },
      { id: 2, body: 'svc' },
      { id: 3, body: 'client' },
    ]);
  });
});
