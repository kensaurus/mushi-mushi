/**
 * FILE: packages/server/src/__tests__/upgrade-backfills-migration.runtime.test.ts
 * PURPOSE: Release 5's two upgrade backfills on a real Postgres (PGlite), public OSS rule
 *          (2026-12-05: apps that exist keep their behaviour):
 *          - 20261205190000: an app that posts to a team channel keeps its cards for
 *            automated findings (report.automated = true); an explicit choice stays;
 *          - 20261205815100: an app with a Cursor key and an empty model keeps running
 *            composer-2.5 (the old code default), written down; new rows get no default.
 *          Both keep the rows they changed in a mushi.*_pre_* table, and the documented
 *          down path restores them. Made-up rows.
 */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const dir = resolve(__dirname, '../../supabase/migrations')
const CARDS = readFileSync(resolve(dir, '20261205190000_report_cards_keep_automated.sql'), 'utf8')
const CURSOR = readFileSync(resolve(dir, '20261205815100_cursor_model_no_default.sql'), 'utf8')

const ORG_KEY = '00000000-0000-0000-0000-0000000000b1'
const ORG_NONE = '00000000-0000-0000-0000-0000000000b2'
const P = (n: number) => `00000000-0000-0000-0000-0000000001${String(n).padStart(2, '0')}`

let db: PGlite

async function ps(id: string): Promise<{ cursor_default_model: string | null; notification_prefs: Record<string, unknown> | null }> {
  const r = await db.query<{ cursor_default_model: string | null; notification_prefs: Record<string, unknown> | null }>(
    'select cursor_default_model, notification_prefs from public.project_settings where project_id = $1',
    [id],
  )
  return r.rows[0]!
}

describe('release 5 upgrade backfills on Postgres', () => {
  beforeAll(async () => {
    db = new PGlite()
    await db.waitReady
    await db.exec(`
      create role anon nologin;
      create role authenticated nologin;
      create table public.projects (id uuid primary key, organization_id uuid);
      create table public.organization_integration_settings (organization_id uuid primary key, cursor_api_key_ref text, cursor_default_model text);
      create table public.project_settings (
        project_id uuid primary key, cursor_default_model text default 'composer-2.5', cursor_api_key_ref text,
        notification_prefs jsonb default '{"report.classified": true}'::jsonb,
        slack_webhook_url text, slack_channel_id text, discord_webhook_url text, teams_webhook_url text
      );
      insert into public.organization_integration_settings values ('${ORG_KEY}', 'vault:org-key', null);
      insert into public.projects values
        ('${P(1)}', '${ORG_NONE}'), ('${P(2)}', '${ORG_KEY}'), ('${P(3)}', '${ORG_NONE}'),
        ('${P(4)}', '${ORG_NONE}'), ('${P(5)}', '${ORG_NONE}'), ('${P(6)}', '${ORG_NONE}'), ('${P(7)}', '${ORG_NONE}');
      insert into public.project_settings (project_id, cursor_default_model, cursor_api_key_ref, notification_prefs, slack_webhook_url, discord_webhook_url, teams_webhook_url) values
        ('${P(1)}', '', 'vault:p1', '{"report.classified": true}', 'https://hooks.example.test/1', null, null),
        ('${P(2)}', null, null, '{}', null, 'https://discord.example.test/2', null),
        ('${P(3)}', null, null, '{"report.automated": false}', null, null, 'https://teams.example.test/3'),
        ('${P(4)}', 'grok-4.7', 'vault:p4', null, null, null, null),
        ('${P(5)}', '  ', null, '{"report.classified": false}', null, null, null);
    `)
    await db.exec(CARDS)
    await db.exec(CURSOR)
    await db.exec(`insert into public.project_settings (project_id) values ('${P(6)}')`)
  })
  afterAll(async () => {
    await db.close()
  })

  it('keeps automated-finding cards on for an app that posts to a team channel', async () => {
    expect((await ps(P(1))).notification_prefs).toEqual({ 'report.classified': true, 'report.automated': true })
    expect((await ps(P(2))).notification_prefs).toEqual({ 'report.automated': true })
  })

  it('leaves an explicit choice, and apps without a channel, as they were', async () => {
    expect((await ps(P(3))).notification_prefs).toEqual({ 'report.automated': false })
    expect((await ps(P(4))).notification_prefs).toBeNull()
    expect((await ps(P(5))).notification_prefs).toEqual({ 'report.classified': false })
  })

  it('writes composer-2.5 for an app with a key (its own or its organization) and an empty model', async () => {
    expect((await ps(P(1))).cursor_default_model).toBe('composer-2.5')
    expect((await ps(P(2))).cursor_default_model).toBe('composer-2.5')
  })

  it('leaves a chosen model, and an app with no key, alone; new rows get no default', async () => {
    expect((await ps(P(4))).cursor_default_model).toBe('grok-4.7')
    expect((await ps(P(3))).cursor_default_model).toBeNull()
    expect((await ps(P(5))).cursor_default_model).toBe('  ')
    expect((await ps(P(6))).cursor_default_model).toBeNull()
  })

  it('keeps every changed row in its snapshot table, and the down paths restore them', async () => {
    const cards = await db.query<{ project_id: string }>('select project_id from mushi.project_settings_pre_20261205190000 order by project_id')
    expect(cards.rows.map((r) => r.project_id)).toEqual([P(1), P(2)])
    const models = await db.query<{ project_id: string }>('select project_id from mushi.project_settings_pre_20261205815100 order by project_id')
    expect(models.rows.map((r) => r.project_id)).toEqual([P(1), P(2)])
    await db.exec(`
      UPDATE public.project_settings ps SET notification_prefs = b.notification_prefs
        FROM mushi.project_settings_pre_20261205190000 b WHERE b.project_id = ps.project_id;
      UPDATE public.project_settings ps SET cursor_default_model = b.cursor_default_model
        FROM mushi.project_settings_pre_20261205815100 b WHERE b.project_id = ps.project_id;
    `)
    expect(await ps(P(1))).toEqual({ cursor_default_model: '', notification_prefs: { 'report.classified': true } })
    expect(await ps(P(2))).toEqual({ cursor_default_model: null, notification_prefs: {} })
  })

  it('runs twice without changing anything more', async () => {
    await db.exec(CARDS)
    const again = await db.query<{ n: number }>('select count(*)::int as n from mushi.project_settings_pre_20261205190000')
    expect(again.rows[0]!.n).toBe(2)
  })
})
