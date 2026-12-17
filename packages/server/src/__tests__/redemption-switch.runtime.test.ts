/**
 * FILE: packages/server/src/__tests__/redemption-switch.runtime.test.ts
 * PURPOSE: Migration 20261218290000 on a real Postgres (PGlite), ADR 0146:
 *            - redemption opens only with a person's verified mark from the last five minutes; closing
 *              is never refused, and a hand-written UPDATE or INSERT cannot open it;
 *            - a gift-card budget of 0 (or no settings row) is closed, never unlimited.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

const FILE = '20261218290000_redemption_switch_and_gift_card_budget.sql'
const migration = (name: string) => readFileSync(resolve(__dirname, `../../supabase/migrations/${name}`), 'utf8')
const P = '10000000-0000-4000-8000-000000000001'
const NONE = '10000000-0000-4000-8000-000000000002'
const PERSON = '20000000-0000-4000-8000-000000000001'
const PROOF = '30000000-0000-4000-8000-000000000001'
let db: PGlite

beforeAll(async () => {
  db = new PGlite()
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema private;
    create table public.mushi_runtime_config (key text primary key, value text not null, updated_at timestamptz not null default now());
    create table public.person_proofs (id uuid primary key, user_id uuid, purpose text, items jsonb not null default '[]', created_at timestamptz not null default now());
    create table public.setting_marks (scope text, scope_id uuid, key text, from_value jsonb, to_value jsonb, set_by uuid,
      by_agent boolean not null default false, set_at timestamptz not null default now(), proof_id uuid, primary key (scope, scope_id, key));
    create table public.project_settings (project_id uuid primary key, marketplace_monthly_budget_usd numeric not null default 0);
    create table public.published_apps (id uuid primary key, project_id uuid);
    create table public.tester_app_subscriptions (tester_id uuid, app_id uuid);
    create table public.tester_redemptions (tester_id uuid, kind text, status text, face_value_usd numeric, requested_at timestamptz default now());
  `)
  // Twice: it must apply again cleanly.
  await db.exec(migration(FILE))
  await db.exec(migration(FILE))
})
afterAll(async () => db.close())
beforeEach(async () => {
  await db.exec(`delete from public.mushi_runtime_config; delete from public.setting_marks; delete from public.project_settings; delete from public.person_proofs;`)
  await proof()
})

const OTHER = '20000000-0000-4000-8000-000000000002'
/** The person's proof the console route claims for opening it (purpose setting_loosen, the change's item). */
const proof = (over: { id?: string; user?: string; purpose?: string; item?: string; ago?: string } = {}) =>
  db.query(`insert into public.person_proofs (id, user_id, purpose, items, created_at) values ($1, $2, $3, jsonb_build_array($4::text), now() - $5::interval)`, [
    over.id ?? PROOF, over.user ?? PERSON, over.purpose ?? 'setting_loosen', over.item ?? `bounty_redemptions:${PERSON}:false>true`, over.ago ?? '0 seconds',
  ])
const mark = (over: { to?: string; proof?: string | null; agent?: boolean; ago?: string } = {}) =>
  db.query(
    `insert into public.setting_marks (scope, scope_id, key, from_value, to_value, set_by, by_agent, set_at, proof_id)
     values ('user', $1, 'bounty_redemptions', 'false', $2::jsonb, $1, $3, now() - $4::interval, $5)`,
    [PERSON, over.to ?? 'true', over.agent ?? false, over.ago ?? '0 seconds', over.proof === undefined ? PROOF : over.proof],
  )
const open = () => db.query(`insert into public.mushi_runtime_config (key, value) values ('bounty_redemptions', 'on') on conflict (key) do update set value = 'on'`)

describe('opening tester redemption (ADR 0146)', () => {
  it('is refused with no mark, an unverified mark, an agent mark, an old mark or a mark that closed it', async () => {
    await expect(open()).rejects.toThrow(/authenticator check/)
    for (const over of [{ proof: null }, { agent: true, proof: null }, { ago: '10 minutes' }, { to: 'false' }]) {
      await db.exec('delete from public.setting_marks')
      await mark(over)
      await expect(open(), JSON.stringify(over)).rejects.toThrow(/authenticator check/)
    }
    // Not by renaming another key either.
    await db.query(`insert into public.mushi_runtime_config (key, value) values ('something_else', 'on')`)
    await expect(db.query(`update public.mushi_runtime_config set key = 'bounty_redemptions' where key = 'something_else'`)).rejects.toThrow(/authenticator check/)
  })

  it("refuses a mark that rests on another decision's proof, someone else's, an old one or another change's", async () => {
    const FORGED = '30000000-0000-4000-8000-000000000009'
    for (const over of [{ purpose: 'acceptance_check' }, { user: OTHER }, { ago: '10 minutes' }, { item: `release_ring:${PERSON}:"off">"ring0"` }]) {
      await db.exec('delete from public.setting_marks; delete from public.person_proofs')
      await proof({ id: FORGED, ...over })
      await mark({ proof: FORGED })
      await expect(open(), JSON.stringify(over)).rejects.toThrow(/authenticator check/)
    }
  })

  it("opens with a person's verified mark from the last five minutes, and always closes", async () => {
    await mark()
    await open()
    expect((await db.query(`select value from public.mushi_runtime_config where key = 'bounty_redemptions'`)).rows).toEqual([{ value: 'on' }])
    await db.exec('delete from public.setting_marks')
    await db.query(`update public.mushi_runtime_config set value = 'off' where key = 'bounty_redemptions'`)
    expect((await db.query(`select value from public.mushi_runtime_config where key = 'bounty_redemptions'`)).rows).toEqual([{ value: 'off' }])
    // Other keys are untouched by the rule.
    await db.query(`insert into public.mushi_runtime_config (key, value) values ('health_gate_mode', 'on')`)
  })
})

describe('check_marketplace_budget', () => {
  const budget = async (project: string, amount: number) =>
    (await db.query<{ b: { cap: number; closed: boolean; would_exceed: boolean } }>('select public.check_marketplace_budget($1, $2) as b', [project, amount])).rows[0]!.b

  it('reads a budget of 0, or none set, as closed, never unlimited', async () => {
    await db.query('insert into public.project_settings (project_id, marketplace_monthly_budget_usd) values ($1, 0)', [P])
    expect(await budget(P, 5)).toMatchObject({ closed: true, would_exceed: true })
    expect(await budget(P, 0)).toMatchObject({ closed: true, would_exceed: true })
    expect(await budget(NONE, 5)).toMatchObject({ cap: 0, closed: true, would_exceed: true })
  })

  it('pays within a budget and refuses past it', async () => {
    await db.query('insert into public.project_settings (project_id, marketplace_monthly_budget_usd) values ($1, 50)', [P])
    expect(await budget(P, 50)).toMatchObject({ closed: false, would_exceed: false })
    expect(await budget(P, 51)).toMatchObject({ closed: false, would_exceed: true })
  })
})
