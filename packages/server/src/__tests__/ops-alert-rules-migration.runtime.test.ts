/**
 * FILE: packages/server/src/__tests__/ops-alert-rules-migration.runtime.test.ts
 * PURPOSE: Migration 20261205600000 on a real Postgres (PGlite), upgrade rule
 *          (2026-12-05): a workspace that already had Slack settings keeps its
 *          old behaviour (each release its own message, warnings posted at
 *          once, no reopen window); a workspace added after it gets the new
 *          defaults (daily, digest, 6 h). Made-up rows.
 */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { rulesFrom } from '../../supabase/functions/_shared/ops-rules.ts'

const MIGRATION = readFileSync(resolve(__dirname, '../../supabase/migrations/20261205600000_ops_alert_rules.sql'), 'utf8')
const OLD = '00000000-0000-0000-0000-0000000000a1'
const NEW = '00000000-0000-0000-0000-0000000000a2'

let db: PGlite

async function row(org: string): Promise<Record<string, unknown>> {
  const r = await db.query<Record<string, unknown>>('select * from public.ops_slack_settings where organization_id = $1', [org])
  return r.rows[0]!
}

describe('migration 20261205600000_ops_alert_rules on Postgres', () => {
  beforeAll(async () => {
    db = new PGlite()
    await db.waitReady
    await db.exec(`
      create table public.ops_events (
        id uuid primary key default gen_random_uuid(), organization_id uuid, parent_id uuid, category text,
        severity text, acked_at timestamptz, occurred_at timestamptz default now()
      );
      create table public.ops_slack_settings (organization_id uuid primary key, channel text);
      insert into public.ops_slack_settings (organization_id, channel) values ('${OLD}', 'C0OLD');
    `)
    // The migration's NOTIFY needs no listener; the cron block skips without pg_cron.
    await db.exec(MIGRATION)
    await db.exec(`insert into public.ops_slack_settings (organization_id, channel) values ('${NEW}', 'C0NEW');`)
  })
  afterAll(async () => {
    await db.close()
  })

  it('keeps the old behaviour for a workspace that existed before it', async () => {
    const r = await row(OLD)
    expect(r).toMatchObject({ release_mode: 'each', warn_delivery: 'post', reopen_window_min: 0 })
    expect(rulesFrom(r)).toMatchObject({ active: true, releaseMode: 'each', warnDelivery: 'post', reopenWindowMin: 0 })
  })

  it('gives a workspace added afterwards the new defaults', async () => {
    const r = await row(NEW)
    expect(r).toMatchObject({ release_mode: 'daily', warn_delivery: 'digest', reopen_window_min: 360 })
    expect(rulesFrom(r)).toMatchObject({ releaseMode: 'daily', warnDelivery: 'digest', reopenWindowMin: 360 })
  })
})
