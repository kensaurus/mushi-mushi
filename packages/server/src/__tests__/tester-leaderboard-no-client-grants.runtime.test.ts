/**
 * FILE: tester-leaderboard-no-client-grants.runtime.test.ts
 * PURPOSE: Run migration 20261204091000_tester_leaderboard_no_client_grants
 *          on real Postgres (PGlite) against a stub of the leaderboard
 *          matview in the state the security check flagged: anon and
 *          authenticated held column SELECT (tester_id withheld). After the
 *          migration they have no SELECT, service_role still does, and a
 *          second apply is a no-op.
 *
 * DEPENDENCIES: @electric-sql/pglite, vitest, the migration SQL
 *
 * USAGE: pnpm --filter @mushi-mushi/server exec vitest run src/__tests__/tester-leaderboard-no-client-grants.runtime.test.ts
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const MIGRATION = readFileSync(
  resolve(__dirname, '../../supabase/migrations/20261204091000_tester_leaderboard_no_client_grants.sql'),
  'utf8',
)

let db: PGlite

async function priv(role: string, rel: string): Promise<boolean> {
  const { rows } = await db.query<{ ok: boolean }>(
    `select has_any_column_privilege($1, $2::regclass, 'SELECT') as ok`,
    [role, rel],
  )
  return rows[0]!.ok
}

describe('migration 20261204091000_tester_leaderboard_no_client_grants on Postgres', () => {
  beforeAll(async () => {
    db = new PGlite()
    await db.waitReady
    await db.exec(`
      create role anon nologin;
      create role authenticated nologin;
      create role service_role nologin;
      create materialized view public.tester_leaderboard_30d as
        select '00000000-0000-4000-8000-000000000001'::uuid as tester_id,
               'ana'::text as public_handle,
               'Ana'::text as display_name,
               '{}'::text[] as expertise_tags,
               10 as reputation_score,
               80 as signal_pct,
               1 as rank,
               120 as total_points_30d,
               400 as total_points_lifetime,
               3 as submissions_30d,
               2 as accepted_30d,
               1 as apps_tested_30d;
      create view public.tester_leaderboard_30d_public as
        select public_handle, display_name, expertise_tags, reputation_score, signal_pct, rank,
               total_points_30d, total_points_lifetime, submissions_30d, accepted_30d, apps_tested_30d
          from public.tester_leaderboard_30d;
      grant select (
        public_handle, display_name, expertise_tags, reputation_score, signal_pct, rank,
        total_points_30d, total_points_lifetime, submissions_30d, accepted_30d, apps_tested_30d
      ) on public.tester_leaderboard_30d to anon, authenticated;
      grant select on public.tester_leaderboard_30d to service_role;
      grant select on public.tester_leaderboard_30d_public to anon, authenticated, service_role;
    `)
    expect(await priv('anon', 'public.tester_leaderboard_30d')).toBe(true)
    expect(await priv('anon', 'public.tester_leaderboard_30d_public')).toBe(true)
    await db.exec(MIGRATION)
    await db.exec(MIGRATION)
  }, 60_000)

  afterAll(async () => {
    await db?.close()
  })

  it('revokes client SELECT on the matview and the public wrapper', async () => {
    expect(await priv('anon', 'public.tester_leaderboard_30d')).toBe(false)
    expect(await priv('authenticated', 'public.tester_leaderboard_30d')).toBe(false)
    expect(await priv('anon', 'public.tester_leaderboard_30d_public')).toBe(false)
    expect(await priv('authenticated', 'public.tester_leaderboard_30d_public')).toBe(false)
  })

  it('leaves service_role able to read both, including tester_id', async () => {
    expect(await priv('service_role', 'public.tester_leaderboard_30d')).toBe(true)
    expect(await priv('service_role', 'public.tester_leaderboard_30d_public')).toBe(true)
    const { rows } = await db.query<{ tester_id: string }>(
      `select tester_id from public.tester_leaderboard_30d`,
    )
    expect(rows[0]!.tester_id).toBe('00000000-0000-4000-8000-000000000001')
  })
})
