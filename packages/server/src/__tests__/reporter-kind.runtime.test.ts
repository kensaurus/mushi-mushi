/**
 * FILE: packages/server/src/__tests__/reporter-kind.runtime.test.ts
 * PURPOSE: Who wrote a report (reporter-kind.ts) and migration 20261207140000 on a real
 *          Postgres (PGlite): the insert trigger stores the same answer as reporterKindOf for
 *          every rule, keeps a kind the writer set, and refuses an unknown kind. The 2026-12-05
 *          case: an agent filing through the console API and an agent sweep through the widget
 *          counted as people's reports. Made-up rows only.
 */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { reportedByPerson, reporterKindOf, type ReporterKind } from '../../supabase/functions/_shared/reporter-kind.ts'

const MIGRATION = readFileSync(resolve(__dirname, '../../supabase/migrations/20261207140000_reports_reporter_kind.sql'), 'utf8')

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
