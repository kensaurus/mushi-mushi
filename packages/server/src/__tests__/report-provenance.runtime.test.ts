/**
 * How a report is known (ADR 0143), on Postgres (PGlite): migration 20261218210000 fills what a writer
 * left empty, after the reporter kind is set, and keeps what it said. And the one-off correction of the
 * reports an agent filed through a console session: only its own, with the old values kept.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
// @ts-expect-error a plain script without types
import { applySql, FIXED_RULE_SOURCES, fixedRuleSql, fixedRuleTargetSql, parseRatings, parseSecurityIds, ratingsSql, rollbackSql, securityIdsSql, securityIdsTargetSql, SITE_WATCH_MEASURED, targetSql } from '../../../../scripts/backfill-agent-report-provenance.mjs'

const read = (rel: string) => readFileSync(resolve(__dirname, rel), 'utf8')
const migration = (name: string) => read(`../../supabase/migrations/${name}`)
const FILE = '20261218210000_report_provenance.sql'
const P = '10000000-0000-4000-8000-000000000001'
const AGENT = '20000000-0000-4000-8000-00000000000a'
const OWNER = '20000000-0000-4000-8000-00000000000b'
let db: PGlite

beforeAll(async () => {
  db = new PGlite()
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema auth; create table auth.users (id uuid primary key);
    create table public.projects (id uuid primary key, organization_id uuid, owner_id uuid);
    create table public.organization_members (organization_id uuid, user_id uuid, role text);
    create table public.end_users (id uuid primary key, jwt_subject text, jwt_verified_at timestamptz);
    create table public.reports (id uuid primary key default gen_random_uuid(), project_id uuid, source text, custom_metadata jsonb, environment jsonb, proactive_trigger text,
      reporter_user_id text, end_user_id uuid, tester_id uuid, status text default 'classified', created_at timestamptz default now(), updated_at timestamptz default now());
    create table public.audit_logs (id uuid primary key default gen_random_uuid(), actor_id uuid, action text, resource_id text, metadata jsonb);
    insert into public.projects values ('${P}', null, '${OWNER}');
  `)
  for (const f of ['20261207140000_reports_reporter_kind.sql', '20261216200000_reporter_kind_team_members.sql', '20261218120000_reporter_kind_tester.sql', FILE, FILE]) await db.exec(migration(f))
})
afterAll(async () => db.close())

type Row = { id: string; reporter_kind: string; known_by: string; evidence_level: string | null; evidence_checks: string[] | null; checked_by: string | null; risk_kind: string | null; detector: string | null }
const insert = async (cols: Record<string, unknown>): Promise<Row> => {
  const all: Record<string, unknown> = { project_id: P, ...cols }
  const keys = Object.keys(all)
  return (await db.query<Row>(`insert into reports (${keys.join(', ')}) values (${keys.map((_, i) => `$${i + 1}`).join(', ')}) returning id, reporter_kind, known_by, evidence_level, evidence_checks, checked_by, risk_kind, detector`, Object.values(all))).rows[0]!
}

describe('migration 20261218210000', () => {
  it('the helm copy is byte-identical', () => {
    expect(read(`../../../../deploy/helm/migrations/${FILE}`)).toBe(migration(FILE))
  })

  it.each([
    ['a person sends the widget', { source: 'widget' }, { known_by: 'lived', evidence_level: null, risk_kind: null, detector: null }],
    ['a team member files in the console', { source: 'api', custom_metadata: { source: 'admin_file', filed_via: 'console' } }, { known_by: 'lived', evidence_level: null }],
    ['an agent files with an API key', { source: 'api', custom_metadata: { source: 'admin_file', filed_via: 'api_key' } }, { known_by: 'inferred', evidence_level: 'suspected', evidence_checks: [], detector: null }],
    ['Sentry saw it happen', { source: 'sentry' }, { known_by: 'observed', evidence_level: 'reproduced', detector: 'sentry' }],
    ['the SDK caught it in a session', { source: 'widget', proactive_trigger: 'captureException' }, { known_by: 'observed', evidence_level: 'reproduced', detector: null }],
    ['the security check read the live database', { source: 'security_check' }, { known_by: 'observed', evidence_level: 'verified', evidence_checks: ['fixed_rule'], checked_by: 'security_check', risk_kind: 'security', detector: 'security_check' }],
    ['the site watch measured an HTTP error', { source: 'site_watch', custom_metadata: { source: 'site_watch', problem: 'http_error' } }, { known_by: 'observed', evidence_level: 'verified', evidence_checks: ['fixed_rule'], checked_by: 'site_watch' }],
    ["the site watch's model judged a page broken", { source: 'site_watch', custom_metadata: { source: 'site_watch', problem: 'judged_broken' } }, { known_by: 'observed', evidence_level: 'suspected', evidence_checks: [], checked_by: null }],
    ['a model read the code', { source: 'code_audit' }, { known_by: 'inferred', evidence_level: 'suspected', risk_kind: null, detector: 'code_audit' }],
    ['a model looked at the running app', { source: 'fresh_eyes' }, { known_by: 'observed', evidence_level: 'suspected' }],
    ['a source nobody listed', { source: 'brand_new_check' }, { known_by: 'inferred', evidence_level: 'suspected', detector: 'brand_new_check' }],
  ])('%s', async (_name, cols, want) => {
    expect(await insert(cols)).toMatchObject(want)
  })

  it('stamps when the automatic week began counting, once, when it is applied', async () => {
    const at = (await db.query<{ t: Date }>('select attention_counting_since() as t')).rows[0]!.t
    expect(Math.abs(Date.now() - new Date(at).getTime())).toBeLessThan(10 * 60_000)
  })

  it('keeps what the writer said, and refuses a word it does not know', async () => {
    expect(await insert({ source: 'api', reporter_kind: 'agent', known_by: 'observed', evidence_level: 'reproduced', risk_kind: 'data_loss', detector: 'audit:plan-data-integrity' })).toMatchObject({ reporter_kind: 'agent', known_by: 'observed', evidence_level: 'reproduced', risk_kind: 'data_loss', detector: 'audit:plan-data-integrity' })
    for (const bad of [{ known_by: 'guessed' }, { evidence_level: 'certain' }, { risk_kind: 'money' }, { detector: 'Not A Slug' }]) await expect(insert({ source: 'api', ...bad })).rejects.toThrow(/violates check constraint/)
  })
})

describe('scripts/backfill-agent-report-provenance.mjs', () => {
  const filed = async (actor: string, via = 'console', meta: Record<string, unknown> = {}) => {
    const r = await insert({ source: 'api', custom_metadata: { source: 'admin_file', filed_via: via, ...meta } })
    await db.query(`insert into audit_logs (actor_id, action, resource_id, metadata) values ($1, 'report.created', $2, $3)`, [actor, r.id, { source: 'admin_file', via }])
    // As stored before the columns existed.
    await db.query('update reports set known_by = null, evidence_level = null where id = $1', [r.id])
    return r.id
  }
  const kind = async (id: string) => (await db.query<Omit<Row, 'id'>>('select reporter_kind, known_by, evidence_level, risk_kind from reports where id = $1', [id])).rows[0]!

  it("corrects only the agent's own console reports, keeps a copy, changes nothing twice, and can be undone", async () => {
    const mine = await filed(AGENT)
    const security = await filed(AGENT, 'console', { security_check: { later: { reason: 'Security hole: fixed in private first' } } })
    const privacy = await filed(AGENT, 'console', { security_check: { later: { reason: 'プライバシー: verified privacy problem (account switch)' } } })
    // Held for another reason: no security mark.
    const wrongRepo = await filed(AGENT, 'console', { security_check: { later: { reason: 'The fix goes to the wrong repository' } } })
    const owners = await filed(OWNER)
    const key = await filed(AGENT, 'api_key')
    expect((await db.query<{ id: string }>(targetSql(AGENT))).rows.map((r) => r.id).sort()).toHaveLength(4)

    await db.exec(applySql(AGENT))
    expect(await kind(mine)).toEqual({ reporter_kind: 'agent', known_by: 'inferred', evidence_level: 'suspected', risk_kind: null })
    expect(await kind(security)).toMatchObject({ reporter_kind: 'agent', risk_kind: 'security' })
    expect(await kind(privacy)).toMatchObject({ reporter_kind: 'agent', risk_kind: 'security' })
    expect(await kind(owners)).toEqual({ reporter_kind: 'operator', known_by: null, evidence_level: null, risk_kind: null })
    expect(await kind(key)).toMatchObject({ reporter_kind: 'agent', known_by: null })
    expect((await db.query('select * from report_provenance_backup')).rows).toHaveLength(4)
    expect(await kind(wrongRepo)).toMatchObject({ reporter_kind: 'agent', risk_kind: null })

    expect((await db.query(targetSql(AGENT))).rows).toEqual([])
    await db.exec(applySql(AGENT))
    expect((await db.query('select * from report_provenance_backup')).rows).toHaveLength(4)

    await db.exec(rollbackSql())
    expect(await kind(security)).toEqual({ reporter_kind: 'operator', known_by: null, evidence_level: null, risk_kind: null })
    expect((await db.query('select * from report_provenance_backup')).rows).toEqual([])
  })

  it('gives open fixed-rule findings filed before the migration the level the trigger gives new ones, and undoes it', async () => {
    // Filed before the migration: no level yet.
    const old = async (cols: Record<string, unknown>) => {
      const r = await insert({ reporter_kind: 'machine', ...cols })
      await db.query('update reports set evidence_level = null, evidence_checks = null, checked_by = null where id = $1', [r.id])
      return r.id
    }
    const advisory = await old({ source: 'security_advisory', status: 'classified' })
    const measured = await old({ source: 'site_watch', status: 'new', custom_metadata: { source: 'site_watch', problem: 'load_error' } })
    const judged = await old({ source: 'site_watch', status: 'new', custom_metadata: { source: 'site_watch', problem: 'judged_broken' } })
    const closed = await old({ source: 'security_check', status: 'fixed' })
    const audit = await old({ source: 'code_audit', status: 'classified' })
    expect((await db.query<{ id: string }>(fixedRuleTargetSql())).rows.map((r) => r.id).sort()).toEqual([advisory, measured].sort())

    await db.exec(fixedRuleSql())
    const row = async (id: string) => (await db.query('select evidence_level, evidence_checks, checked_by from reports where id = $1', [id])).rows[0]
    expect(await row(advisory)).toEqual({ evidence_level: 'verified', evidence_checks: ['fixed_rule'], checked_by: 'security_advisory' })
    expect(await row(measured)).toEqual({ evidence_level: 'verified', evidence_checks: ['fixed_rule'], checked_by: 'site_watch' })
    for (const id of [judged, closed, audit]) expect(await row(id)).toEqual({ evidence_level: null, evidence_checks: null, checked_by: null })
    await db.exec(fixedRuleSql())
    expect((await db.query(fixedRuleTargetSql())).rows).toEqual([])

    await db.exec(rollbackSql())
    expect(await row(advisory)).toEqual({ evidence_level: null, evidence_checks: null, checked_by: null })
    expect((await db.query('select * from report_provenance_backup')).rows).toEqual([])
  })

  it('marks the listed audit findings as security, open or not, keeps the old value, and undoes it', async () => {
    const open = await insert({ source: 'api', reporter_kind: 'agent', custom_metadata: { source: 'admin_file' } })
    const closed = await insert({ source: 'api', reporter_kind: 'agent', status: 'fixed', custom_metadata: { source: 'admin_file' } })
    const marked = await insert({ source: 'security_check' })
    const other = await insert({ source: 'api', reporter_kind: 'agent', custom_metadata: { source: 'admin_file' } })
    const ids = parseSecurityIds(`# tenancy run\n${open.id} ${closed.id.toUpperCase()}\n# a note ${other.id}\n${marked.id}, ${open.id}`)
    expect(ids.sort()).toEqual([open.id, closed.id, marked.id].sort())
    expect((await db.query<{ id: string }>(securityIdsTargetSql(ids))).rows.map((r) => r.id).sort()).toEqual([open.id, closed.id].sort())

    await db.exec(securityIdsSql(ids))
    const risk = async (id: string) => (await db.query<{ risk_kind: string | null }>('select risk_kind from reports where id = $1', [id])).rows[0]!.risk_kind
    expect([await risk(open.id), await risk(closed.id), await risk(marked.id), await risk(other.id)]).toEqual(['security', 'security', 'security', null])
    expect((await db.query(securityIdsTargetSql(ids))).rows).toEqual([])

    await db.exec(rollbackSql())
    expect([await risk(open.id), await risk(closed.id), await risk(marked.id)]).toEqual([null, null, 'security'])
    expect((await db.query('select * from report_provenance_backup')).rows).toEqual([])
    expect(() => parseSecurityIds('# nothing here')).toThrow(/names no report id/)
  })

  it("the script's fixed rules are the trigger's", () => {
    const body = migration(FILE)
    const list = /fixed_check boolean := src in \(([^)]*)\)/.exec(body)![1]!
    expect([...list.matchAll(/'([^']+)'/g)].map((m) => m[1])).toEqual(FIXED_RULE_SOURCES)
    const measured = /src = 'site_watch' and coalesce\(new\.custom_metadata ->> 'problem', ''\) in \(([^)]*)\)/.exec(body)![1]!
    expect([...measured.matchAll(/'([^']+)'/g)].map((m) => m[1])).toEqual(SITE_WATCH_MEASURED)
  })

  it('writes the reviewed ratings to the reports they name, keeps the old values, and undoes them', async () => {
    const a = await filed(AGENT)
    const b = await filed(AGENT)
    const ratings = parseRatings({ _note: 'x', reproduced: { [a.slice(0, 8)]: 'claude; happened live, no second model' }, suspected: { [b.slice(0, 8)]: 'author model not recorded; checked by claude only' } })
    await db.exec(applySql(AGENT))
    await db.exec(ratingsSql(AGENT, ratings))
    const row = async (id: string) => (await db.query('select evidence_level, evidence_checks, author_model, checked_by from reports where id = $1', [id])).rows[0]
    expect(await row(a)).toEqual({ evidence_level: 'reproduced', evidence_checks: ['reproduced'], author_model: 'claude', checked_by: null })
    expect(await row(b)).toEqual({ evidence_level: 'suspected', evidence_checks: [], author_model: null, checked_by: 'claude' })
    await db.exec(rollbackSql())
    expect(await row(a)).toEqual({ evidence_level: null, evidence_checks: null, author_model: null, checked_by: null })
    expect((await db.query('select * from report_provenance_backup')).rows).toEqual([])
  })

  it('reads a rating it does not understand as an error, never a guess', () => {
    expect(() => parseRatings({ verified: { 'grok -> claude': ['not-an-id'] } })).toThrow(/prefix/)
    expect(() => parseRatings({ maybe: {} })).toThrow(/unknown section/)
    expect(parseRatings({ verified: { 'grok -> claude': ['48bbd003'] } })).toEqual([{ prefix: '48bbd003', checks: ['second_model'], author: 'grok', checkedBy: 'claude', said: 'grok -> claude', level: 'verified' }])
  })

  it('refuses anything that is not a user id', () => {
    expect(() => targetSql("x' or true --")).toThrow(/user id/)
  })
})
