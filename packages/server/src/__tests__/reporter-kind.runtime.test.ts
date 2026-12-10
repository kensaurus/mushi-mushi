/**
 * FILE: packages/server/src/__tests__/reporter-kind.runtime.test.ts
 * PURPOSE: Who wrote a report (reporter-kind.ts) and migration 20261207140000 on a real
 *          Postgres (PGlite): the insert trigger stores the same answer as reporterKindOf for
 *          every rule, keeps a kind the writer set, and refuses an unknown kind. The 2026-12-05
 *          case: an agent filing through the console API and an agent sweep through the widget
 *          counted as people's reports. Made-up rows only.
 *
 *          Migration 20261216200000 (review r7 S2): an end user's report written by a member of
 *          the app's organization is the operator's (reporter_user_id, or a JWT-verified end
 *          user's jwt_subject; never external_user_id), on insert and when the reporter is linked
 *          after insert; existing rows are recomputed once, idempotently, without touching
 *          updated_at. An agent account is TS only (the database cannot read the secret).
 */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { reportedByPerson, reporterKindOf, type ReporterKind } from '../../supabase/functions/_shared/reporter-kind.ts'

const MIGRATION = readFileSync(resolve(__dirname, '../../supabase/migrations/20261207140000_reports_reporter_kind.sql'), 'utf8')
const TEAM_MIGRATION = readFileSync(resolve(__dirname, '../../supabase/migrations/20261216200000_reporter_kind_team_members.sql'), 'utf8')

interface Case {
  name: string
  source: string | null
  meta?: string
  filedVia?: string
  platform?: string
  trigger?: string
  want: ReporterKind
}

const CASES: Case[] = [
  { name: 'a person sends the widget', source: 'widget', platform: 'web', want: 'end_user' },
  { name: 'a rage-click prompt the person still sends', source: 'widget', trigger: 'rage-click', want: 'end_user' },
  { name: 'the SDK captures an error on its own', source: 'widget', trigger: 'captureException', want: 'machine' },
  { name: 'the node SDK captures an error', source: 'api', trigger: 'node-uncaught', want: 'machine' },
  { name: 'a team member files in the console', source: 'api', meta: 'admin_file', filedVia: 'console', want: 'operator' },
  { name: 'an agent files with an API key', source: 'api', meta: 'admin_file', filedVia: 'api_key', want: 'agent' },
  { name: 'the console test report', source: 'widget', meta: 'admin_test_report', want: 'operator' },
  { name: 'a backlog import through the widget', source: 'widget', platform: 'repo', want: 'agent' },
  { name: 'an agent sweep through the widget', source: 'widget', meta: 'console-sweep-2026-01-01', want: 'agent' },
  { name: 'the older audit loop through the widget', source: 'widget', meta: 'audit-loop-2026-01-01', platform: 'audit', want: 'agent' },
  { name: 'a code-audit finding through the widget', source: 'widget', platform: 'audit', want: 'machine' },
  { name: 'Sentry', source: 'sentry', want: 'machine' },
  { name: 'a screen score', source: 'ux_scorecard', want: 'machine' },
  { name: 'a security check', source: 'security_check', want: 'machine' },
  { name: 'a fresh-eyes walk', source: 'fresh_eyes', want: 'agent' },
  { name: 'a skill run', source: 'skill_run', want: 'agent' },
  { name: 'an alarm', source: 'cloudwatch', want: 'machine' },
  { name: 'a Linear issue', source: 'linear', want: 'operator' },
  { name: 'a store review', source: 'store_review', want: 'end_user' },
  { name: 'a voice note', source: 'voice', want: 'end_user' },
  { name: 'the labelled sample bug', source: 'api', meta: 'mushi_sample', want: 'machine' },
  { name: 'an unknown internal source', source: 'some-internal-job', want: 'machine' },
]

describe('reporterKindOf', () => {
  for (const c of CASES) {
    it(`${c.name} -> ${c.want}`, () => {
      expect(reporterKindOf({ source: c.source, metadata_source: c.meta ?? null, filed_via: c.filedVia ?? null, platform: c.platform ?? null, proactive_trigger: c.trigger ?? null })).toBe(c.want)
    })
  }

  it('a kind the writer stored wins', () => {
    expect(reporterKindOf({ reporter_kind: 'agent', source: 'widget' })).toBe('agent')
    expect(reporterKindOf({ reporter_kind: 'not-a-kind', source: 'widget' })).toBe('end_user')
  })

  it('only end users and team members are people', () => {
    expect(reportedByPerson({ source: 'widget' })).toBe(true)
    expect(reportedByPerson({ source: 'api', metadata_source: 'admin_file', filed_via: 'console' })).toBe(true)
    expect(reportedByPerson({ source: 'api', metadata_source: 'admin_file', filed_via: 'api_key' })).toBe(false)
    expect(reportedByPerson({ source: 'ux_scorecard' })).toBe(false)
  })
})

describe('migration 20261207140000_reports_reporter_kind on Postgres', () => {
  let db: PGlite

  beforeAll(async () => {
    db = new PGlite()
    await db.waitReady
    await db.exec(`
      create role anon; create role authenticated; create role service_role;
      create table public.reports (
        id serial primary key, source text, custom_metadata jsonb, environment jsonb, proactive_trigger text
      );
      insert into public.reports (source) values ('widget');
    `)
    await db.exec(MIGRATION)
  })
  afterAll(async () => {
    await db.close()
  })

  async function insert(c: Partial<Case> & { kind?: string }): Promise<string | null> {
    const meta: Record<string, string> = {}
    if (c.meta) meta.source = c.meta
    if (c.filedVia) meta.filed_via = c.filedVia
    const r = await db.query<{ reporter_kind: string | null }>(
      `insert into public.reports (source, custom_metadata, environment, proactive_trigger, reporter_kind)
       values ($1, $2::jsonb, $3::jsonb, $4, $5) returning reporter_kind`,
      [c.source ?? null, JSON.stringify(meta), JSON.stringify(c.platform ? { platform: c.platform } : {}), c.trigger ?? null, c.kind ?? null],
    )
    return r.rows[0]?.reporter_kind ?? null
  }

  it('the insert trigger stores the same kind as reporterKindOf, rule by rule', async () => {
    for (const c of CASES) {
      expect({ name: c.name, kind: await insert(c) }).toEqual({ name: c.name, kind: c.want })
    }
  })

  it('keeps a kind the writer set', async () => {
    expect(await insert({ source: 'widget', kind: 'agent' })).toBe('agent')
  })

  it('refuses a kind outside the four', async () => {
    await expect(insert({ source: 'widget', kind: 'robot' })).rejects.toThrow(/reports_reporter_kind_check/)
  })

  it('a row stored before the migration stays empty (no backfill)', async () => {
    const r = await db.query<{ reporter_kind: string | null }>(`select reporter_kind from public.reports where id = 1`)
    expect(r.rows[0]?.reporter_kind).toBeNull()
  })

  it('only the service role may call the classifier', async () => {
    const can = async (role: string) =>
      (await db.query<{ ok: boolean }>(`select has_function_privilege('${role}', 'public.report_reporter_kind_of(text, text, text, text, text)', 'execute') as ok`)).rows[0]?.ok
    expect(await can('anon')).toBe(false)
    expect(await can('authenticated')).toBe(false)
    expect(await can('service_role')).toBe(true)
  })
})

// ── Rule 6: the app's own team (migration 20261216200000) ───────────────────────────────────
const ORG = '0000000a-0000-4000-8000-00000000000a'
const OTHER_ORG = '0000000b-0000-4000-8000-00000000000b'
const PROJECT = '0000000c-0000-4000-8000-00000000000c'
const MEMBER = '1000000a-0000-4000-8000-00000000000a'
const OTHER_MEMBER = '1000000b-0000-4000-8000-00000000000b'
const OUTSIDER = '1000000c-0000-4000-8000-00000000000c'
const EU_VERIFIED_MEMBER = '2000000a-0000-4000-8000-00000000000a'
const EU_EXTERNAL_ONLY = '2000000b-0000-4000-8000-00000000000b'
const EU_VERIFIED_STRANGER = '2000000c-0000-4000-8000-00000000000c'

interface TeamCase {
  name: string
  source: string
  meta?: string
  trigger?: string
  reporter?: string
  endUser?: string
  /** What the caller's membership lookup answers for TS (the SQL trigger looks it up itself). */
  onTeam: boolean
  want: ReporterKind
}

const TEAM_CASES: TeamCase[] = [
  { name: 'a team member sends the widget', source: 'widget', reporter: MEMBER, onTeam: true, want: 'operator' },
  { name: 'a team member, id in capitals with spaces', source: 'widget', reporter: `  ${MEMBER.toUpperCase()} `, onTeam: true, want: 'operator' },
  { name: 'a team member through the SDK', source: 'sdk', reporter: MEMBER, onTeam: true, want: 'operator' },
  { name: 'a team member records a voice note', source: 'voice', reporter: MEMBER, onTeam: true, want: 'operator' },
  { name: 'someone outside the team', source: 'widget', reporter: OUTSIDER, onTeam: false, want: 'end_user' },
  { name: "a host app's own user id (not a uuid)", source: 'widget', reporter: 'user_42', onTeam: false, want: 'end_user' },
  { name: "a member of another organization", source: 'widget', reporter: OTHER_MEMBER, onTeam: false, want: 'end_user' },
  { name: "a verified end user whose JWT subject is a member", source: 'widget', endUser: EU_VERIFIED_MEMBER, onTeam: true, want: 'operator' },
  { name: 'an unverified end user whose host id equals a member id', source: 'widget', endUser: EU_EXTERNAL_ONLY, onTeam: false, want: 'end_user' },
  { name: 'a verified end user who is not on the team', source: 'widget', endUser: EU_VERIFIED_STRANGER, onTeam: false, want: 'end_user' },
  { name: "a member's SDK captures an error on its own", source: 'widget', reporter: MEMBER, trigger: 'captureException', onTeam: true, want: 'machine' },
  { name: "Sentry carrying a member's id", source: 'sentry', reporter: MEMBER, onTeam: true, want: 'machine' },
  { name: "a member's console test report", source: 'widget', meta: 'admin_test_report', reporter: MEMBER, onTeam: true, want: 'operator' },
  { name: "an agent sweep under a member's id", source: 'widget', meta: 'console-sweep-2026-01-01', reporter: MEMBER, onTeam: true, want: 'agent' },
]

const teamInput = (c: TeamCase) => ({ source: c.source, metadata_source: c.meta ?? null, proactive_trigger: c.trigger ?? null, reporter_on_team: c.onTeam })

describe('reporterKindOf rule 6: the app\'s own team', () => {
  for (const c of TEAM_CASES) {
    it(`${c.name} -> ${c.want}`, () => {
      expect(reporterKindOf(teamInput(c))).toBe(c.want)
    })
  }

  it("an AI agent's own account through the widget is the agent's (TS only)", () => {
    expect(reporterKindOf({ source: 'widget', reporter_is_agent: true, reporter_on_team: true })).toBe('agent')
    expect(reporterKindOf({ source: 'widget', reporter_is_agent: true })).toBe('agent')
    expect(reportedByPerson({ source: 'widget', reporter_is_agent: true })).toBe(false)
  })

  it("an agent account never turns a machine's or a check's report into the agent's", () => {
    expect(reporterKindOf({ source: 'widget', proactive_trigger: 'captureException', reporter_is_agent: true })).toBe('machine')
    expect(reporterKindOf({ source: 'ux_scorecard', reporter_is_agent: true })).toBe('machine')
  })

  it("a team member's report is still a person's", () => {
    expect(reportedByPerson({ source: 'widget', reporter_on_team: true })).toBe(true)
  })

  it('a stored kind still wins over the team check', () => {
    expect(reporterKindOf({ reporter_kind: 'end_user', source: 'widget', reporter_on_team: true })).toBe('end_user')
  })
})

describe('migration 20261216200000_reporter_kind_team_members on Postgres', () => {
  let db: PGlite
  const OLD = '2026-01-01T00:00:00.000Z'
  let seeded: Record<string, number> = {}

  async function seedRow(source: string, reporter: string | null, trigger: string | null = null): Promise<number> {
    const r = await db.query<{ id: number }>(
      `insert into public.reports (project_id, source, custom_metadata, environment, proactive_trigger, reporter_user_id, updated_at)
       values ($1, $2, '{}'::jsonb, '{}'::jsonb, $3, $4, $5) returning id`,
      [PROJECT, source, trigger, reporter, OLD],
    )
    return r.rows[0]!.id
  }

  beforeAll(async () => {
    db = new PGlite()
    await db.waitReady
    await db.exec(`
      create role anon; create role authenticated; create role service_role;
      create table public.projects (id uuid primary key, organization_id uuid);
      create table public.organization_members (organization_id uuid not null, user_id uuid not null, role text not null default 'member', primary key (organization_id, user_id));
      create table public.end_users (id uuid primary key, organization_id uuid, external_user_id text, jwt_subject text, jwt_verified_at timestamptz);
      create table public.reports (
        id serial primary key, project_id uuid, source text, custom_metadata jsonb, environment jsonb, proactive_trigger text,
        reporter_user_id text, end_user_id uuid, updated_at timestamptz not null default now()
      );
      create function public.set_updated_at() returns trigger language plpgsql as $$ begin new.updated_at := now(); return new; end $$;
      create trigger reports_updated_at before update on public.reports for each row execute function public.set_updated_at();
      insert into public.projects values ('${PROJECT}', '${ORG}');
      insert into public.organization_members (organization_id, user_id) values ('${ORG}', '${MEMBER}'), ('${OTHER_ORG}', '${OTHER_MEMBER}');
      insert into public.end_users values
        ('${EU_VERIFIED_MEMBER}', '${ORG}', 'host-1', '${MEMBER}', now()),
        ('${EU_EXTERNAL_ONLY}', '${ORG}', '${MEMBER}', null, null),
        ('${EU_VERIFIED_STRANGER}', '${ORG}', 'host-2', '${OUTSIDER}', now());
    `)
    await db.exec(MIGRATION)
    // Rows stored under the old rule: the recompute must relabel only the team's end-user row.
    seeded = {
      member: await seedRow('widget', MEMBER),
      outsider: await seedRow('widget', OUTSIDER),
      memberSentry: await seedRow('sentry', MEMBER),
    }
    await db.exec(TEAM_MIGRATION)
  })
  afterAll(async () => {
    await db.close()
  })

  const kindOf = async (id: number) =>
    (await db.query<{ reporter_kind: string | null; updated_at: Date }>(`select reporter_kind, updated_at from public.reports where id = $1`, [id])).rows[0]!

  it('recomputes stored end-user rows whose reporter is on the team, and only those', async () => {
    expect((await kindOf(seeded.member!)).reporter_kind).toBe('operator')
    expect((await kindOf(seeded.outsider!)).reporter_kind).toBe('end_user')
    expect((await kindOf(seeded.memberSentry!)).reporter_kind).toBe('machine')
  })

  it("leaves updated_at as it was (a derived column, not an edit)", async () => {
    expect((await kindOf(seeded.member!)).updated_at.toISOString()).toBe(OLD)
  })

  it('is idempotent: applying it again changes nothing', async () => {
    await db.exec(TEAM_MIGRATION)
    expect((await kindOf(seeded.member!)).reporter_kind).toBe('operator')
    expect((await kindOf(seeded.outsider!)).reporter_kind).toBe('end_user')
    const left = await db.query<{ n: number }>(
      `select count(*)::int as n from public.reports where reporter_kind = 'end_user' and public.report_reporter_on_team(project_id, reporter_user_id, end_user_id)`,
    )
    expect(left.rows[0]?.n).toBe(0)
  })

  it('the insert trigger agrees with reporterKindOf, rule by rule', async () => {
    for (const c of TEAM_CASES) {
      const meta = c.meta ? { source: c.meta } : {}
      const r = await db.query<{ reporter_kind: string | null }>(
        `insert into public.reports (project_id, source, custom_metadata, environment, proactive_trigger, reporter_user_id, end_user_id)
         values ($1, $2, $3::jsonb, '{}'::jsonb, $4, $5, $6) returning reporter_kind`,
        [PROJECT, c.source, JSON.stringify(meta), c.trigger ?? null, c.reporter ?? null, c.endUser ?? null],
      )
      expect({ name: c.name, kind: r.rows[0]?.reporter_kind }).toEqual({ name: c.name, kind: reporterKindOf(teamInput(c)) })
      expect({ name: c.name, kind: r.rows[0]?.reporter_kind }).toEqual({ name: c.name, kind: c.want })
    }
  })

  it('keeps a kind the writer set (the TS agent check at insert)', async () => {
    const r = await db.query<{ reporter_kind: string }>(
      `insert into public.reports (project_id, source, reporter_user_id, reporter_kind) values ($1, 'widget', $2, 'agent') returning reporter_kind`,
      [PROJECT, MEMBER],
    )
    expect(r.rows[0]?.reporter_kind).toBe('agent')
  })

  it('relabels an end-user report when its reporter is linked after insert', async () => {
    const a = await seedRow('widget', null)
    expect((await kindOf(a)).reporter_kind).toBe('end_user')
    await db.query(`update public.reports set reporter_user_id = $2 where id = $1`, [a, MEMBER])
    expect((await kindOf(a)).reporter_kind).toBe('operator')

    const b = await seedRow('widget', null)
    await db.query(`update public.reports set end_user_id = $2 where id = $1`, [b, EU_VERIFIED_MEMBER])
    expect((await kindOf(b)).reporter_kind).toBe('operator')

    const c = await seedRow('widget', null)
    await db.query(`update public.reports set end_user_id = $2, reporter_user_id = 'host-1' where id = $1`, [c, EU_EXTERNAL_ONLY])
    expect((await kindOf(c)).reporter_kind).toBe('end_user')
  })

  it('an update never turns another kind into a different one', async () => {
    const m = await seedRow('sentry', null)
    await db.query(`update public.reports set reporter_user_id = $2 where id = $1`, [m, MEMBER])
    expect((await kindOf(m)).reporter_kind).toBe('machine')
    const o = await seedRow('widget', MEMBER)
    expect((await kindOf(o)).reporter_kind).toBe('operator')
    await db.query(`update public.reports set reporter_user_id = $2 where id = $1`, [o, OUTSIDER])
    expect((await kindOf(o)).reporter_kind).toBe('operator')
  })

  it("the operator backfill (scripts/backfill-reporter-kind.mjs) applies the team check, as the trigger does", async () => {
    const member = await seedRow('widget', MEMBER)
    const outsider = await seedRow('widget', OUTSIDER)
    const sentry = await seedRow('sentry', MEMBER)
    // Rows stored before the trigger existed: no kind yet (the update trigger fires only on the reporter columns).
    await db.query(`update public.reports set reporter_kind = null where id = any($1::int[])`, [[member, outsider, sentry]])
    const stampedBefore = (await kindOf(member)).updated_at.toISOString()
    const { batchSql } = await import('../../../../scripts/backfill-reporter-kind.mjs')
    await db.exec(batchSql(500))
    expect((await kindOf(member)).reporter_kind).toBe('operator')
    expect((await kindOf(outsider)).reporter_kind).toBe('end_user')
    expect((await kindOf(sentry)).reporter_kind).toBe('machine')
    // The backfill writes under session_replication_role = replica: updated_at is not stamped.
    expect((await kindOf(member)).updated_at.toISOString()).toBe(stampedBefore)
    const left = await db.query<{ n: number }>(`select count(*)::int as n from public.reports where reporter_kind is null`)
    expect(left.rows[0]?.n).toBe(0)
  })

  it('only the service role may call the team check', async () => {
    const can = async (role: string) =>
      (await db.query<{ ok: boolean }>(`select has_function_privilege('${role}', 'public.report_reporter_on_team(uuid, text, uuid)', 'execute') as ok`)).rows[0]?.ok
    expect(await can('anon')).toBe(false)
    expect(await can('authenticated')).toBe(false)
    expect(await can('service_role')).toBe(true)
  })
})
