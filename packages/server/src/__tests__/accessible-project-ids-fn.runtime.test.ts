/**
 * FILE: packages/server/src/__tests__/accessible-project-ids-fn.runtime.test.ts
 * PURPOSE: Migration 20261206130000 on a real Postgres (PGlite). mushi_accessible_project_ids
 *          returns owned, project-member and organization projects in one call, reads live rows
 *          (a removed member loses access on the very next call), and only the service role may
 *          run it. Made-up ids.
 */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const MIGRATION = readFileSync(resolve(__dirname, '../../supabase/migrations/20261206130000_accessible_project_ids_fn.sql'), 'utf8')

const U = '00000000-0000-0000-0000-00000000000a'
const OTHER = '00000000-0000-0000-0000-00000000000b'
const ORG = '00000000-0000-0000-0000-0000000000c1'
const ORG2 = '00000000-0000-0000-0000-0000000000c2'
const P_OWNED = '00000000-0000-0000-0000-0000000000d1'
const P_MEMBER = '00000000-0000-0000-0000-0000000000d2'
const P_ORG_A = '00000000-0000-0000-0000-0000000000d3'
const P_ORG_B = '00000000-0000-0000-0000-0000000000d4'
const P_FOREIGN = '00000000-0000-0000-0000-0000000000d5'

let db: PGlite

async function visible(user: string): Promise<string[]> {
  const r = await db.query<{ ids: string[] }>('select public.mushi_accessible_project_ids($1) as ids', [user])
  return [...(r.rows[0]?.ids ?? [])].sort()
}

describe('migration 20261206130000_accessible_project_ids_fn on Postgres', () => {
  beforeAll(async () => {
    db = new PGlite()
    await db.waitReady
    await db.exec(`
      create role anon; create role authenticated; create role service_role;
      create table public.projects (id uuid primary key, owner_id uuid, organization_id uuid);
      create table public.project_members (project_id uuid, user_id uuid);
      create table public.organization_members (organization_id uuid, user_id uuid);
      insert into public.projects values
        ('${P_OWNED}', '${U}', null),
        ('${P_MEMBER}', '${OTHER}', null),
        ('${P_ORG_A}', '${OTHER}', '${ORG}'),
        ('${P_ORG_B}', '${OTHER}', '${ORG}'),
        ('${P_FOREIGN}', '${OTHER}', '${ORG2}');
      insert into public.project_members values ('${P_MEMBER}', '${U}'), ('${P_OWNED}', '${U}');
      insert into public.organization_members values ('${ORG}', '${U}'), ('${ORG2}', '${OTHER}');
    `)
    await db.exec(MIGRATION)
  })
  afterAll(async () => {
    await db.close()
  })

  it('returns owned, project-member and organization projects once each, and nothing else', async () => {
    expect(await visible(U)).toEqual([P_OWNED, P_MEMBER, P_ORG_A, P_ORG_B].sort())
  })

  it('a user with nothing gets an empty list, not null', async () => {
    expect(await visible('00000000-0000-0000-0000-0000000000ff')).toEqual([])
  })

  it('a removed member loses access on the very next call', async () => {
    await db.exec(`delete from public.organization_members where organization_id = '${ORG}' and user_id = '${U}'`)
    expect(await visible(U)).toEqual([P_OWNED, P_MEMBER].sort())
    await db.exec(`delete from public.project_members where project_id = '${P_MEMBER}' and user_id = '${U}'`)
    expect(await visible(U)).toEqual([P_OWNED])
  })

  it('only the service role may run it', async () => {
    const can = async (role: string) =>
      (await db.query<{ ok: boolean }>(`select has_function_privilege('${role}', 'public.mushi_accessible_project_ids(uuid)', 'execute') as ok`)).rows[0]?.ok
    expect(await can('anon')).toBe(false)
    expect(await can('authenticated')).toBe(false)
    expect(await can('service_role')).toBe(true)
  })
})
