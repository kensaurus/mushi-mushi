/**
 * FILE: packages/server/src/__tests__/team-removal-takes-access.runtime.test.ts
 * PURPOSE: Migration 20261212600300 on a real Postgres (PGlite), MB-106 (lead 2026-12-07).
 *          Removing someone from a team, their leaving it, or their account close ends their
 *          access to that team's apps in the delete's own transaction, however the row is
 *          deleted; a demotion ends what their keys and apps could do beyond the new role.
 *          The last owner is still refused (om_last_owner, copied from production). Made-up ids.
 */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { beforeEach, describe, expect, it } from 'vitest'

const MIGRATION = readFileSync(resolve(__dirname, '../../supabase/migrations/20261212600300_team_removal_takes_access.sql'), 'utf8')

const OWNER = '00000000-0000-4000-8000-0000000000a1'
const OWNER2 = '00000000-0000-4000-8000-0000000000a2'
const LEAVER = '00000000-0000-4000-8000-0000000000b1'
const OTHER = '00000000-0000-4000-8000-0000000000b2'
/** On one app of TEAM by a per-app row only, never on the team (production's 6e01047a shape). */
const APP_ONLY = '00000000-0000-4000-8000-0000000000b3'
const TEAM = '00000000-0000-4000-8000-0000000000c1'
const ELSEWHERE = '00000000-0000-4000-8000-0000000000c2'
const APP_BY_LEAVER = '00000000-0000-4000-8000-0000000000d1'
const APP_BY_OWNER = '00000000-0000-4000-8000-0000000000d2'
const APP_ELSEWHERE = '00000000-0000-4000-8000-0000000000d3'
const k = (n: number) => `00000000-0000-4000-8000-0000000001${String(n).padStart(2, '0')}`

/** Production's tables, cut to the columns this migration reads, with production's two triggers. */
const SCHEMA = `
  create role anon; create role authenticated; create role service_role;
  create schema auth;
  create table auth.users (id uuid primary key);
  create table public.organizations (id uuid primary key, owner_id uuid);
  create table public.organization_members (organization_id uuid references public.organizations(id) on delete cascade,
    user_id uuid, role text not null, created_at timestamptz not null default now(), primary key (organization_id, user_id));
  create table public.projects (id uuid primary key, name text not null, owner_id uuid, organization_id uuid not null);
  create table public.project_members (project_id uuid references public.projects(id) on delete cascade, user_id uuid, role text not null, primary key (project_id, user_id));
  create table public.project_api_keys (id uuid primary key, project_id uuid, owner_user_id uuid, label text not null default 'key',
    scopes text[] not null, is_active boolean not null default true, revoked_at timestamptz, is_org_scoped boolean not null default false,
    allowed_project_ids uuid[], last_seen_at timestamptz);
  create table public.mcp_oauth_refresh_tokens (token_hash text primary key, api_key_id uuid not null, user_id uuid not null);
  create table public.mcp_oauth_requests (id serial primary key, api_key_id uuid, user_id uuid);
  create table public.audit_logs (id bigserial primary key, project_id uuid not null, actor_id uuid not null, actor_type text not null,
    action text not null, resource_type text not null, resource_id text, metadata jsonb, organization_id uuid, created_at timestamptz not null default now());

  create function public.sync_project_api_key_owner() returns trigger language plpgsql as $$
  begin
    if new.project_id is not null then select owner_id into new.owner_user_id from projects where id = new.project_id; end if;
    return new;
  end $$;
  create trigger trg_sync_project_api_key_owner before insert or update of project_id on public.project_api_keys
    for each row execute function public.sync_project_api_key_owner();

  create function public.guard_last_organization_owner() returns trigger language plpgsql set search_path to 'public', 'pg_catalog' as $$
  declare v_owner_count int;
  begin
    if (tg_op = 'DELETE' and old.role = 'owner') or (tg_op = 'UPDATE' and old.role = 'owner' and new.role <> 'owner') then
      if tg_op = 'DELETE' and not exists (select 1 from public.organizations where id = old.organization_id) then return old; end if;
      select count(*) into v_owner_count from public.organization_members where organization_id = old.organization_id and role = 'owner';
      if v_owner_count <= 1 then raise exception 'cannot_remove_last_owner' using errcode = 'P0001'; end if;
    end if;
    return coalesce(new, old);
  end $$;
  create trigger om_last_owner before delete or update on public.organization_members
    for each row execute function public.guard_last_organization_owner();

  create table public.audit_seed (resource_id text, actor_id uuid);
`

let db: PGlite

async function rows<T>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await db.query<T>(sql, params)).rows
}
const one = async <T,>(sql: string, params: unknown[] = []) => (await rows<T>(sql, params))[0]!
const active = async () => (await rows<{ id: string }>('select id from public.project_api_keys where is_active order by id')).map((r) => r.id)
const keyOwner = async (id: string) => (await one<{ o: string }>('select owner_user_id as o from public.project_api_keys where id = $1', [id])).o

beforeEach(async () => {
  db = new PGlite()
  await db.waitReady
  await db.exec(SCHEMA)
  await db.exec(`
    insert into auth.users values ('${OWNER}'), ('${OWNER2}'), ('${LEAVER}'), ('${OTHER}'), ('${APP_ONLY}');
    insert into public.organizations values ('${TEAM}', '${OWNER}'), ('${ELSEWHERE}', '${OTHER}');
    insert into public.organization_members (organization_id, user_id, role, created_at) values
      ('${TEAM}', '${OWNER}', 'owner', '2026-01-01'), ('${TEAM}', '${LEAVER}', 'admin', '2026-02-01'),
      ('${ELSEWHERE}', '${OTHER}', 'owner', '2026-01-01'), ('${ELSEWHERE}', '${LEAVER}', 'admin', '2026-01-01');
    insert into public.projects values
      ('${APP_BY_LEAVER}', 'Leaver app', '${LEAVER}', '${TEAM}'),
      ('${APP_BY_OWNER}', 'Owner app', '${OWNER}', '${TEAM}'),
      ('${APP_ELSEWHERE}', 'Elsewhere', '${OTHER}', '${ELSEWHERE}');
    insert into public.project_members values ('${APP_BY_OWNER}', '${LEAVER}', 'admin'), ('${APP_ELSEWHERE}', '${LEAVER}', 'admin'),
      ('${APP_BY_OWNER}', '${APP_ONLY}', 'owner');
  `)
  // Keys made before the migration: the maker is known only from the audit log.
  await db.exec(`
    insert into public.project_api_keys (id, project_id, scopes, label) values
      ('${k(1)}', '${APP_BY_LEAVER}', '{report:write}', 'Leaver app SDK'),
      ('${k(2)}', '${APP_BY_OWNER}', '{mcp:read,mcp:write}', 'CLI the leaver made'),
      ('${k(3)}', '${APP_BY_OWNER}', '{mcp:read}', 'Key nobody recorded'),
      ('${k(4)}', '${APP_BY_LEAVER}', '{report:write,mcp:read}', 'Mixed key the leaver made'),
      ('${k(5)}', '${APP_ELSEWHERE}', '{mcp:read}', 'Leaver key in another team'),
      ('${k(6)}', '${APP_BY_OWNER}', '{mcp:read}', 'Owner key'),
      ('${k(9)}', '${APP_BY_OWNER}', '{mcp:read,mcp:write}', 'cli-login the app-only person made'),
      ('${k(10)}', '${APP_BY_OWNER}', '{report:write}', 'SDK key still acting as the app-only person');
    -- Stale since the app changed hands: the key was never synced to the new creator.
    update public.project_api_keys set owner_user_id = '${APP_ONLY}' where id = '${k(10)}';
    insert into public.project_api_keys (id, project_id, owner_user_id, scopes, is_org_scoped, allowed_project_ids, label) values
      ('${k(7)}', null, '${LEAVER}', '{mcp:read}', true, '{${APP_BY_OWNER}}', 'Account key for this team only'),
      ('${k(8)}', null, '${LEAVER}', '{mcp:read}', true, null, 'Account key for every app');
    insert into public.audit_logs (project_id, actor_id, actor_type, action, resource_type, resource_id) values
      ('${APP_BY_LEAVER}', '${LEAVER}', 'user', 'api_key.created', 'project_api_key', '${k(1)}'),
      ('${APP_BY_OWNER}', '${LEAVER}', 'console', 'api_key.created', 'project_api_key', '${k(2)}'),
      ('${APP_BY_LEAVER}', '${LEAVER}', 'user', 'api_key.created', 'project_api_key', '${k(4)}'),
      ('${APP_ELSEWHERE}', '${LEAVER}', 'user', 'api_key.created', 'project_api_key', '${k(5)}'),
      ('${APP_BY_OWNER}', '${OWNER}', 'user', 'api_key.created', 'project_api_key', '${k(6)}'),
      ('${APP_BY_OWNER}', '${APP_ONLY}', 'cli', 'api_key.created', 'project_api_key', '${k(9)}');
    insert into public.mcp_oauth_refresh_tokens values ('t2', '${k(2)}', '${LEAVER}'), ('t5', '${k(5)}', '${LEAVER}');
  `)
  await db.exec(MIGRATION)
})

describe('migration 20261212600300_team_removal_takes_access', () => {
  it("records each key's maker from the audit log, and an account key's owner as its maker", async () => {
    const made = Object.fromEntries((await rows<{ id: string; c: string | null }>('select id, created_by as c from public.project_api_keys')).map((r) => [r.id, r.c]))
    expect(made).toEqual({
      [k(1)]: LEAVER, [k(2)]: LEAVER, [k(3)]: null, [k(4)]: LEAVER, [k(5)]: LEAVER, [k(6)]: OWNER, [k(7)]: LEAVER, [k(8)]: LEAVER,
      [k(9)]: APP_ONLY, [k(10)]: null,
    })
  })

  it('removal: apps move, report-only keys keep sending, other keys and sign-ins end, rows go, all audited', async () => {
    const plan = (await one<{ p: Record<string, unknown> }>(`select public.team_remove_member($1, $2, $3) as p`, [TEAM, LEAVER, OWNER])).p
    expect(plan.removed).toBe(true)
    expect(plan.heir).toBe(OWNER)
    expect(await one('select owner_id from public.projects where id = $1', [APP_BY_LEAVER])).toEqual({ owner_id: OWNER })
    // Revoked: the CLI key they made here, and their account key limited to this team.
    // Kept: the SDK key (now the owner's), the unrecorded key (listed, not ticked), the owner's key,
    // their key in another team and their account key for every app (access checks stop it here).
    expect(await active()).toEqual([k(1), k(3), k(4), k(5), k(6), k(8), k(9), k(10)])
    expect(await keyOwner(k(1))).toBe(OWNER)
    expect(await rows('select token_hash from public.mcp_oauth_refresh_tokens')).toEqual([{ token_hash: 't5' }])
    expect(await rows('select project_id from public.project_members where user_id = $1', [LEAVER])).toEqual([{ project_id: APP_ELSEWHERE }])
    const audit = await rows<{ project_id: string; actor_id: string; actor_type: string }>(
      `select project_id, actor_id, actor_type from public.audit_logs where action = 'team_member.access_removed' order by project_id`)
    expect(audit).toEqual([APP_BY_LEAVER, APP_BY_OWNER].sort().map((p) => ({ project_id: p, actor_id: OWNER, actor_type: 'user' })))
    expect((plan.keys_maker_unknown as Array<{ id: string }>).map((x) => x.id)).toEqual([k(3)])
    // The mixed key they made keeps sending reports and nothing else, as the team's owner (lead 2026-12-07).
    expect((plan.keys_narrowed as Array<{ id: string }>).map((x) => x.id)).toEqual([k(4)])
    expect((plan.keys_revoked as Array<{ id: string }>).map((x) => x.id)).not.toContain(k(4))
    expect(await one('select scopes, owner_user_id from public.project_api_keys where id = $1', [k(4)])).toEqual({ scopes: ['report:write'], owner_user_id: OWNER })
  })

  it('revokes a key whose maker was never recorded only when the person removing them ticks it', async () => {
    await db.query(`select public.team_remove_member($1, $2, $3, $4)`, [TEAM, LEAVER, OWNER, [k(3), k(5), k(6)]])
    // k(3) was ticked and has no maker: revoked. k(5) is another team's, k(6) has a maker: untouched.
    expect(await active()).toEqual([k(1), k(4), k(5), k(6), k(8), k(9), k(10)])
  })

  it('a plain delete, as an account close or any route does it, does the same, as the system', async () => {
    await db.exec(`delete from public.organization_members where organization_id = '${TEAM}' and user_id = '${LEAVER}'`)
    expect(await active()).toEqual([k(1), k(3), k(4), k(5), k(6), k(8), k(9), k(10)])
    expect(await one('select owner_id from public.projects where id = $1', [APP_BY_LEAVER])).toEqual({ owner_id: OWNER })
    const types = await rows<{ actor_id: string; actor_type: string }>(`select distinct actor_id, actor_type from public.audit_logs where action like 'team_member.%'`)
    expect(types).toEqual([{ actor_id: LEAVER, actor_type: 'system' }])
    // The per-app rows went with the team change, once: no second set of audit rows for them.
    expect(await rows(`select 1 from public.audit_logs where action = 'app_member.access_removed'`)).toEqual([])
  })

  it('demotion to member: their keys and apps lose what the new role may not do; their per-app rows stay', async () => {
    const plan = (await one<{ p: Record<string, unknown> }>(`select public.team_set_member_role($1, $2, 'member', $3) as p`, [TEAM, LEAVER, OWNER])).p
    expect(plan.changed).toBe(true)
    expect(await one('select role from public.organization_members where organization_id = $1 and user_id = $2', [TEAM, LEAVER])).toEqual({ role: 'member' })
    expect(await active()).toEqual([k(1), k(3), k(4), k(5), k(6), k(8), k(9), k(10)])
    expect(await one('select owner_id from public.projects where id = $1', [APP_BY_LEAVER])).toEqual({ owner_id: OWNER })
    expect(await rows('select project_id from public.project_members where user_id = $1 order by project_id', [LEAVER])).toHaveLength(2)
    expect(await rows(`select 1 from public.audit_logs where action = 'team_member.access_lowered'`)).toHaveLength(2)
  })

  it('a promotion, or a change between member and viewer, takes nothing', async () => {
    await db.query(`select public.team_set_member_role($1, $2, 'owner', $3)`, [TEAM, LEAVER, OWNER])
    await db.query(`select public.team_set_member_role($1, $2, 'admin', $3)`, [TEAM, LEAVER, OWNER])
    await db.exec(`insert into public.organization_members (organization_id, user_id, role) values ('${TEAM}', '${OTHER}', 'member')`)
    await db.exec(`update public.organization_members set role = 'viewer' where organization_id = '${TEAM}' and user_id = '${OTHER}'`)
    expect(await active()).toHaveLength(10)
  })

  it('the team owner leaving hands the team to the next owner; the last owner is refused and nothing moves', async () => {
    await db.exec(`insert into public.organization_members (organization_id, user_id, role, created_at) values ('${TEAM}', '${OWNER2}', 'owner', '2026-03-01')`)
    await db.exec(`delete from public.organization_members where organization_id = '${TEAM}' and user_id = '${OWNER}'`)
    expect(await one('select owner_id from public.organizations where id = $1', [TEAM])).toEqual({ owner_id: OWNER2 })
    expect(await one('select owner_id from public.projects where id = $1', [APP_BY_OWNER])).toEqual({ owner_id: OWNER2 })
    // The key the leaving owner made is revoked, not handed on.
    expect(await active()).not.toContain(k(6))
    await expect(db.exec(`delete from public.organization_members where organization_id = '${TEAM}' and user_id = '${OWNER2}'`)).rejects.toThrow(/cannot_remove_last_owner/)
    expect(await one('select owner_id from public.projects where id = $1', [APP_BY_OWNER])).toEqual({ owner_id: OWNER2 })
  })

  it('deleting the whole team hands nothing over and does not refuse', async () => {
    await db.exec(`delete from public.projects where organization_id = '${TEAM}'`)
    await db.exec(`delete from public.organizations where id = '${TEAM}'`)
    expect(await rows('select 1 from public.organization_members where organization_id = $1', [TEAM])).toEqual([])
  })

  it('losing a per-app row while not on the team: the app and the SDK key go to the team owner, other keys they made end', async () => {
    await db.exec(`update public.projects set owner_id = '${APP_ONLY}' where id = '${APP_BY_OWNER}'`)
    await db.exec(`insert into public.mcp_oauth_refresh_tokens values ('t9', '${k(9)}', '${APP_ONLY}')`)
    await db.exec(`delete from public.project_members where project_id = '${APP_BY_OWNER}' and user_id = '${APP_ONLY}'`)
    expect(await one('select owner_id from public.projects where id = $1', [APP_BY_OWNER])).toEqual({ owner_id: OWNER })
    expect(await active()).not.toContain(k(9))
    expect(await active()).toContain(k(10))
    expect(await keyOwner(k(10))).toBe(OWNER)
    expect(await rows(`select token_hash from public.mcp_oauth_refresh_tokens where token_hash = 't9'`)).toEqual([])
    expect(await rows(`select project_id, actor_type from public.audit_logs where action = 'app_member.access_removed'`)).toEqual([{ project_id: APP_BY_OWNER, actor_type: 'system' }])
    // The leaver's keys on that app are none of this change's business.
    expect(await active()).toContain(k(2))
  })

  it('losing a per-app row while still on the team takes nothing: the team role keeps their access', async () => {
    await db.exec(`delete from public.project_members where project_id = '${APP_BY_OWNER}' and user_id = '${LEAVER}'`)
    expect(await active()).toHaveLength(10)
    expect(await rows(`select 1 from public.audit_logs where action = 'app_member.access_removed'`)).toEqual([])
  })

  it('an editor sign-in key with no recorded maker is still theirs when they approved the sign-in', async () => {
    await db.exec(`
      insert into public.project_api_keys (id, project_id, scopes, label) values ('${k(30)}', '${APP_BY_OWNER}', '{mcp:read,mcp:write}', 'oauth: an editor');
      insert into public.mcp_oauth_requests (api_key_id, user_id) values ('${k(30)}', '${LEAVER}');
    `)
    const plan = (await one<{ p: { keys_revoked: Array<{ id: string }>; keys_maker_unknown: Array<{ id: string }> } }>(
      `select public.team_access_plan($1, $2, 'remove') as p`, [TEAM, LEAVER])).p
    expect(plan.keys_revoked.map((x) => x.id)).toContain(k(30))
    expect(plan.keys_maker_unknown.map((x) => x.id)).not.toContain(k(30))
    await db.query(`select public.team_remove_member($1, $2, $3)`, [TEAM, LEAVER, OWNER])
    expect(await active()).not.toContain(k(30))
  })

    it('a key made from now on names its maker: an account key by itself, an app key from the mint path', async () => {
    await db.exec(`
      insert into public.project_api_keys (id, project_id, owner_user_id, scopes, is_org_scoped, label) values ('${k(20)}', null, '${OWNER}', '{mcp:read}', true, 'new account key');
      insert into public.project_api_keys (id, project_id, scopes, created_by, label) values ('${k(21)}', '${APP_BY_OWNER}', '{mcp:read}', '${LEAVER}', 'new app key');
    `)
    expect(await rows('select created_by from public.project_api_keys where id in ($1, $2) order by id', [k(20), k(21)])).toEqual([{ created_by: OWNER }, { created_by: LEAVER }])
    // The app key still acts as the app's owner (production's trigger); its maker is kept apart.
    expect(await keyOwner(k(21))).toBe(OWNER)
  })

  it('only the service role may run the entry points, and nobody may run the trigger function', async () => {
    const can = async (role: string, fn: string) =>
      (await one<{ ok: boolean }>(`select has_function_privilege('${role}', '${fn}', 'execute') as ok`)).ok
    for (const fn of ['public.team_remove_member(uuid, uuid, uuid, uuid[])', 'public.team_set_member_role(uuid, uuid, text, uuid, uuid[])', 'public.team_access_plan(uuid, uuid, text, uuid)']) {
      expect([await can('anon', fn), await can('authenticated', fn), await can('service_role', fn)], fn).toEqual([false, false, true])
    }
    // account-close.ts asks for the heir, so the service role may; nobody else.
    expect([await can('authenticated', 'public.team_heir(uuid, uuid)'), await can('service_role', 'public.team_heir(uuid, uuid)')]).toEqual([false, true])
    expect(await can('authenticated', 'public.api_key_made_by(uuid, uuid, uuid)')).toBe(false)
    expect(await can('authenticated', 'public.team_access_change()')).toBe(false)
    expect(await can('authenticated', 'public.app_member_removed()')).toBe(false)
  })

  it('account close as account-close.ts does it goes through the trigger: own team deleted, shared team handed on, then the sweep', async () => {
    const PERSONAL = '00000000-0000-4000-8000-0000000000c9'
    const PERSONAL_APP = '00000000-0000-4000-8000-0000000000d9'
    await db.exec(`
      insert into public.organizations values ('${PERSONAL}', '${LEAVER}');
      insert into public.organization_members (organization_id, user_id, role) values ('${PERSONAL}', '${LEAVER}', 'owner');
      insert into public.projects values ('${PERSONAL_APP}', 'Personal app', '${LEAVER}', '${PERSONAL}');
      -- The leaver owns the shared team too; a second owner is the heir.
      update public.organization_members set role = 'owner' where organization_id = '${TEAM}' and user_id = '${LEAVER}';
      update public.organizations set owner_id = '${LEAVER}' where id = '${TEAM}';
      insert into public.organization_members (organization_id, user_id, role, created_at) values ('${TEAM}', '${OWNER2}', 'owner', '2026-03-01');
    `)
    // 1. A team only they are in: its apps, then the team; members go by cascade with the team gone.
    await db.exec(`delete from public.projects where organization_id = '${PERSONAL}'; delete from public.organizations where id = '${PERSONAL}'`)
    // 2. leaveTeam: the team's owner_id goes to the heir first, then one membership row is deleted.
    await db.exec(`update public.organizations set owner_id = '${OWNER2}' where id = '${TEAM}'`)
    await db.exec(`delete from public.organization_members where organization_id = '${TEAM}' and user_id = '${LEAVER}'`)
    expect(await one('select owner_id from public.projects where id = $1', [APP_BY_LEAVER])).toEqual({ owner_id: OWNER2 })
    expect(await keyOwner(k(1))).toBe(OWNER2)
    // 3. The final sweep revokes whatever still acts as them (keys outside any team, account keys).
    await db.exec(`update public.project_api_keys set is_active = false, revoked_at = now() where owner_user_id = '${LEAVER}' and is_active`)
    // The SDK key moved first, so the app's bug reports keep arriving; nothing of theirs is left active.
    expect(await active()).toContain(k(1))
    expect(await rows('select id from public.project_api_keys where is_active and owner_user_id = $1', [LEAVER])).toEqual([])
    expect(await rows(`select 1 from public.audit_logs where action = 'team_member.access_removed' and organization_id = '${PERSONAL}'`)).toEqual([])
  })

  it("team_heir: the team's owner while still an owner, else the oldest other owner by when they joined", async () => {
    const LATE = '00000000-0000-4000-8000-0000000000a3'
    await db.exec(`
      insert into auth.users values ('${LATE}');
      insert into public.organization_members (organization_id, user_id, role, created_at) values
        ('${TEAM}', '${LATE}', 'owner', '2026-06-01'), ('${TEAM}', '${OWNER2}', 'owner', '2026-03-01');
    `)
    const heir = async (user: string) => (await one<{ h: string | null }>('select public.team_heir($1, $2) as h', [TEAM, user])).h
    expect(await heir(LEAVER)).toBe(OWNER)
    // The team's owner leaving: the oldest other owner, not the one listed first.
    expect(await heir(OWNER)).toBe(OWNER2)
    await db.exec(`update public.organization_members set role = 'admin' where organization_id = '${TEAM}' and user_id = '${OWNER}'`)
    // owner_id still names someone who is no longer an owner: the oldest owner instead.
    expect(await heir(LEAVER)).toBe(OWNER2)
  })

  it('runs twice without harm', async () => {
    await db.exec(MIGRATION)
    expect(await active()).toHaveLength(10)
  })
})

// Review r5: the viewer account of a signed-in Screens check holds a viewer row on one app of a
// team it is not on (work-fresh-eyes.ts), and the daily sweep (fresh-eyes-cleanup.ts) deletes its
// own Personal team, then the user, which cascades the row through app_member_removed.
describe('a Screens check account: a viewer row on one app, not on the team', () => {
  const SCREENS = '00000000-0000-4000-8000-0000000000e1'
  const PERSONAL = '00000000-0000-4000-8000-0000000000c9'
  const snapshot = async () => ({
    keys: await rows('select id, is_active, scopes, owner_user_id from public.project_api_keys order by id'),
    owners: await rows('select id, owner_id from public.projects order by id'),
  })
  beforeEach(async () => {
    await db.exec(`
      insert into auth.users values ('${SCREENS}');
      insert into public.organizations values ('${PERSONAL}', '${SCREENS}');
      insert into public.organization_members (organization_id, user_id, role) values ('${PERSONAL}', '${SCREENS}', 'owner');
      insert into public.project_members values ('${APP_BY_OWNER}', '${SCREENS}', 'viewer');
    `)
  })

  it('deleting its viewer row raises nothing and changes no key or app', async () => {
    const before = await snapshot()
    await db.exec(`delete from public.project_members where project_id = '${APP_BY_OWNER}' and user_id = '${SCREENS}'`)
    expect(await rows(`select 1 from public.project_members where user_id = '${SCREENS}'`)).toEqual([])
    expect(await snapshot()).toEqual(before)
  })

  it('the sweep order (its own team, then the user) cascades the viewer row without raising', async () => {
    await db.exec(`
      alter table public.project_members add foreign key (user_id) references auth.users(id) on delete cascade;
      alter table public.organization_members add foreign key (user_id) references auth.users(id) on delete cascade;
    `)
    const before = await snapshot()
    await db.exec(`delete from public.organizations where id = '${PERSONAL}'`)
    await db.exec(`delete from auth.users where id = '${SCREENS}'`)
    expect(await rows(`select 1 from public.project_members where user_id = '${SCREENS}'`)).toEqual([])
    expect(await rows(`select 1 from public.organization_members where user_id = '${SCREENS}'`)).toEqual([])
    expect(await snapshot()).toEqual(before)
  })
})
