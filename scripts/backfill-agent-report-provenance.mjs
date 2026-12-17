#!/usr/bin/env node
/**
 * One-off, operator-run correction of reports an AI agent's own account filed through a console
 * session (ADR 0143). Until 2026-12-17 the filing route stored them as the team's own reports
 * (reporter_kind 'operator'), so findings worked out from code read as felt by the team.
 *
 * Which rows: only those whose `report.created` audit row names the agent's account as the actor, filed
 * through the console, and still stored as 'operator'. A person's own console reports have another
 * actor and are never touched.
 *
 * What it sets: reporter_kind 'agent', known_by 'inferred', evidence_level 'suspected' (the words in a
 * report are no proof; a verification run or PUT .../evidence raises it), and risk_kind 'security' where
 * the report is held and the hold's reason says security (Home's rule, security-findings.ts: a hold
 * alone is no mark). Values already set are kept. Nothing else changes: not the status, the breakdown
 * or updated_at.
 *
 * `--ratings <file>`: a separate, reviewed input of how some of those findings were checked, by 8-character
 * id prefix (the shape of r5-evidence-levels.json: "author -> checker" is a second model's reading;
 * "+ ... test" or "happened live" is reproduced; an unknown author is never checked by "another"
 * family). The dry run prints how each line was read and which report it names; a prefix that names no
 * report of the list, or more than one, stops it.
 *
 * Open findings from a fixed rule (lead, 2026-12-17): reports filed before migration 20261218210000 by a
 * check that reads the thing itself with no model (FIXED_RULE_SOURCES; the site watch only for a failure
 * it measured) have no evidence level, so they read as not rated and a checked security finding among
 * them cannot go first. The trigger gives new ones `fixed_rule`, verified, checked by their source; this
 * gives the open old ones the same, and nothing else. A level already set is kept.
 *
 * `--security-ids <file>`: a reviewed list of report ids that security or tenancy audit runs found (any
 * text; every uuid in it counts, lines starting with # are notes). Each gets risk_kind 'security', open or
 * not, and nothing else; one already marked is left alone. An id that names no report stops the dry run.
 *
 * The old values go to public.report_provenance_backup in the same transaction, so a row is never changed
 * without its copy. Run again, it finds nothing left to do.
 *
 * Usage (token from the environment, never printed). The default only reads:
 *   SUPABASE_ACCESS_TOKEN=... node scripts/backfill-agent-report-provenance.mjs --project <ref> --agent <user id>
 *   ... --ratings r5-evidence-levels.json   also print, and with --apply write, the reviewed ratings
 *   ... --security-ids ids.txt   also mark those reports as security findings
 *   ... --apply      write it
 *   ... --rollback   put the old values back
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

export const BATCH = 'agent-filed-2026-12'

/** The words of _shared/security-words.ts: a hold reason with one is a security finding (a test compares). */
export const SECURITY_REASON_WORDS = ['security', 'privacy', 'セキュリティ', 'プライバシー']

/** The rows to correct. @param {string} agent */
export function targetSql(agent) {
  if (!UUID.test(agent)) throw new Error('--agent must be a user id')
  return [
    'select r.id, r.project_id, r.reporter_kind, r.known_by, r.evidence_level, r.evidence_checks, r.author_model, r.checked_by, r.risk_kind, r.status,',
    `       coalesce(r.custom_metadata #>> '{security_check,later,reason}', '') ~* '(${SECURITY_REASON_WORDS.join('|')})' as security`,
    '  from public.reports r',
    " where r.reporter_kind = 'operator'",
    "   and r.custom_metadata ->> 'source' = 'admin_file'",
    "   and r.custom_metadata ->> 'filed_via' = 'console'",
    '   and exists (select 1 from public.audit_logs a',
    "                where a.action = 'report.created' and a.resource_id = r.id::text",
    `                  and a.actor_id = '${agent}' and a.metadata ->> 'via' = 'console')`,
  ].join('\n')
}

const IN_TRANSACTION = ['begin;', 'set local session_replication_role = replica;']

/** The trigger's fixed rules (migration 20261218210000, reports_reporter_provenance_fill; a test compares). */
export const FIXED_RULE_SOURCES = ['security_check', 'security_advisory', 'site_audit', 'native_config', 'sdk_health']
export const SITE_WATCH_MEASURED = ['http_error', 'load_error']
const OPEN = "r.status not in ('fixed', 'resolved', 'verified', 'dismissed')"

/** Open reports from a fixed rule with no level yet. */
export function fixedRuleTargetSql() {
  return [
    'select r.id, r.source, r.status, r.evidence_level, r.evidence_checks, r.checked_by',
    '  from public.reports r',
    ` where ${OPEN} and r.evidence_level is null`,
    "   and coalesce(r.reporter_kind, '') not in ('end_user', 'operator', 'tester')",
    `   and (r.source in (${FIXED_RULE_SOURCES.map((s) => `'${s}'`).join(', ')})`,
    `        or (r.source = 'site_watch' and coalesce(r.custom_metadata ->> 'problem', '') in (${SITE_WATCH_MEASURED.map((s) => `'${s}'`).join(', ')})))`,
  ].join('\n')
}

export function fixedRuleSql() {
  return [
    ...IN_TRANSACTION,
    `with todo as (${fixedRuleTargetSql()}),`,
    'saved as (',
    '  insert into public.report_provenance_backup (batch, report_id, old)',
    `  select '${BATCH}-fixed-rule', id, jsonb_build_object('evidence_level', evidence_level, 'evidence_checks', evidence_checks, 'checked_by', checked_by) from todo`,
    '  on conflict (batch, report_id) do nothing returning report_id',
    ')',
    'update public.reports r',
    "   set evidence_level = 'verified', evidence_checks = array['fixed_rule'], checked_by = coalesce(r.checked_by, r.source)",
    '  from todo join saved on saved.report_id = todo.id',
    ' where r.id = todo.id;',
    'commit;',
  ].join('\n')
}

const UUID_ANYWHERE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g

/** Every report id in a reviewed list, once; notes after # are skipped. @param {string} text */
export function parseSecurityIds(text) {
  const ids = [...new Set(text.split('\n').filter((l) => !l.trim().startsWith('#')).join(' ').toLowerCase().match(UUID_ANYWHERE) ?? [])]
  if (ids.length === 0) throw new Error('--security-ids: the file names no report id')
  return ids
}

/** The listed reports not marked as security yet. @param {string[]} ids */
export function securityIdsTargetSql(ids) {
  for (const id of ids) if (!UUID.test(id)) throw new Error(`not a report id: ${id}`)
  return `select r.id, r.risk_kind from public.reports r where r.id in (${ids.map((id) => `'${id}'`).join(', ')}) and r.risk_kind is distinct from 'security'`
}

/** @param {string[]} ids */
export function securityIdsSql(ids) {
  return [
    ...IN_TRANSACTION,
    `with todo as (${securityIdsTargetSql(ids)}),`,
    'saved as (',
    '  insert into public.report_provenance_backup (batch, report_id, old)',
    `  select '${BATCH}-security-ids', id, jsonb_build_object('risk_kind', risk_kind) from todo`,
    '  on conflict (batch, report_id) do nothing returning report_id',
    ')',
    "update public.reports r set risk_kind = 'security'",
    '  from todo join saved on saved.report_id = todo.id',
    ' where r.id = todo.id;',
    'commit;',
  ].join('\n')
}

/** @param {string} agent */
export function applySql(agent) {
  return [
    ...IN_TRANSACTION,
    `with todo as (${targetSql(agent)}),`,
    'saved as (',
    '  insert into public.report_provenance_backup (batch, report_id, old)',
    `  select '${BATCH}', id, jsonb_build_object('reporter_kind', reporter_kind, 'known_by', known_by, 'evidence_level', evidence_level, 'risk_kind', risk_kind, 'evidence_checks', evidence_checks, 'author_model', author_model, 'checked_by', checked_by) from todo`,
    '  on conflict (batch, report_id) do nothing returning report_id',
    ')',
    'update public.reports r',
    "   set reporter_kind = 'agent',",
    "       known_by = coalesce(r.known_by, 'inferred'),",
    "       evidence_level = coalesce(r.evidence_level, 'suspected'),",
    "       evidence_checks = coalesce(r.evidence_checks, array[]::text[]),",
    "       risk_kind = coalesce(r.risk_kind, case when todo.security then 'security' end)",
    '  from todo join saved on saved.report_id = todo.id',
    ' where r.id = todo.id;',
    'commit;',
  ].join('\n')
}

export function rollbackSql() {
  return [
    ...IN_TRANSACTION,
    // The fixed rules: their own rows, apart from the agent's.
    'update public.reports r',
    "   set evidence_level = b.old ->> 'evidence_level', checked_by = b.old ->> 'checked_by',",
    "       evidence_checks = case when jsonb_typeof(b.old -> 'evidence_checks') = 'array' then array(select jsonb_array_elements_text(b.old -> 'evidence_checks')) end",
    `  from public.report_provenance_backup b where b.batch = '${BATCH}-fixed-rule' and b.report_id = r.id;`,
    `delete from public.report_provenance_backup where batch = '${BATCH}-fixed-rule';`,
    // The security marks: written after the main correction, so they go back to its values.
    "update public.reports r set risk_kind = b.old ->> 'risk_kind'",
    `  from public.report_provenance_backup b where b.batch = '${BATCH}-security-ids' and b.report_id = r.id;`,
    `delete from public.report_provenance_backup where batch = '${BATCH}-security-ids';`,
    // The ratings first: they were written after the main correction, so they go back to its values.
    'update public.reports r',
    "   set evidence_level = b.old ->> 'evidence_level', author_model = b.old ->> 'author_model', checked_by = b.old ->> 'checked_by',",
    "       evidence_checks = case when jsonb_typeof(b.old -> 'evidence_checks') = 'array' then array(select jsonb_array_elements_text(b.old -> 'evidence_checks')) end",
    `  from public.report_provenance_backup b where b.batch = '${BATCH}-ratings' and b.report_id = r.id;`,
    `delete from public.report_provenance_backup where batch = '${BATCH}-ratings';`,
    'update public.reports r',
    "   set reporter_kind = b.old ->> 'reporter_kind', known_by = b.old ->> 'known_by',",
    "       evidence_level = b.old ->> 'evidence_level', risk_kind = b.old ->> 'risk_kind',",
    "       evidence_checks = case when jsonb_typeof(b.old -> 'evidence_checks') = 'array' then array(select jsonb_array_elements_text(b.old -> 'evidence_checks')) end,",
    "       author_model = b.old ->> 'author_model', checked_by = b.old ->> 'checked_by'",
    `  from public.report_provenance_backup b where b.batch = '${BATCH}' and b.report_id = r.id;`,
    `delete from public.report_provenance_backup where batch = '${BATCH}';`,
    'commit;',
  ].join('\n')
}

/**
 * The reviewed ratings, as rows to write: { prefix, checks, author, checkedBy, said }. Throws on a line it
 * cannot read, so nothing is guessed. @param {unknown} json
 */
export function parseRatings(json) {
  const out = []
  const PREFIX = /^[0-9a-f]{8}$/
  const read = (prefix, said) => {
    if (!PREFIX.test(prefix)) throw new Error(`not an 8-character id prefix: ${prefix}`)
    const m = /^\s*([a-z0-9.-]+)\s*->\s*([a-z0-9.-]+)/i.exec(said)
    const reproduced = /\+\s*[\w-]+\s+test|happened live/i.test(said)
    const author = m ? m[1].toLowerCase() : /author model not recorded/i.test(said) ? null : (/^\s*([a-z0-9.-]+)\s*;/i.exec(said)?.[1]?.toLowerCase() ?? null)
    const checker = m ? m[2].toLowerCase() : (/checked by ([a-z0-9.-]+)/i.exec(said)?.[1]?.toLowerCase() ?? null)
    const checks = [...(m && author ? ['second_model'] : []), ...(reproduced ? ['reproduced'] : [])]
    out.push({ prefix, checks, author, checkedBy: checker, said })
  }
  const j = /** @type {Record<string, unknown>} */ (json ?? {})
  for (const [prefix, said] of Object.entries(/** @type {Record<string, string>} */ (j.reproduced ?? {}))) read(prefix, String(said))
  for (const [said, ids] of Object.entries(/** @type {Record<string, string[]>} */ (j.verified ?? {}))) for (const prefix of ids) read(prefix, said)
  for (const [prefix, said] of Object.entries(/** @type {Record<string, string>} */ (j.suspected ?? {}))) read(prefix, String(said))
  const level = (c) => (c.includes('reproduced') ? 'reproduced' : c.includes('second_model') ? 'verified' : 'suspected')
  for (const r of out) r.level = level(r.checks)
  for (const k of Object.keys(j)) if (!['_note', 'reproduced', 'verified', 'suspected'].includes(k)) throw new Error(`unknown section ${k}`)
  return out
}

/** One statement per rating, each naming exactly one report of the list. @param {string} agent @param {ReturnType<typeof parseRatings>} ratings */
export function ratingsSql(agent, ratings) {
  const q = (v) => (v === null ? 'null' : `'${String(v).replace(/'/g, "''")}'`)
  return [
    ...IN_TRANSACTION,
    ...ratings.map((r) => [
      'insert into public.report_provenance_backup (batch, report_id, old)',
      `select '${BATCH}-ratings', r.id, jsonb_build_object('evidence_level', r.evidence_level, 'evidence_checks', r.evidence_checks, 'author_model', r.author_model, 'checked_by', r.checked_by)`,
      `  from public.reports r where r.id::text like '${r.prefix}%' and r.id in (select id from (${targetSql(agent).replace("r.reporter_kind = 'operator'", "r.reporter_kind in ('operator', 'agent')")}) t)`,
      'on conflict (batch, report_id) do nothing;',
      `update public.reports set evidence_level = '${r.level}', evidence_checks = array[${r.checks.map(q).join(', ')}]::text[], author_model = ${q(r.author)}, checked_by = ${q(r.checkedBy)}`,
      `  where id::text like '${r.prefix}%' and id in (select report_id from public.report_provenance_backup where batch = '${BATCH}-ratings');`,
    ].join('\n')),
    'commit;',
  ].join('\n')
}

export const COUNTS_SQL = [
  "select coalesce(reporter_kind, 'null') as kind, coalesce(known_by, 'null') as known_by,",
  "       coalesce(evidence_level, 'null') as evidence, coalesce(risk_kind, 'none') as risk, count(*)::int as n",
  '  from public.reports group by 1, 2, 3, 4 order by 1, 2, 3, 4',
].join('\n')

async function main() {
  const argv = process.argv.slice(2)
  const value = (name) => (argv.includes(name) ? (argv[argv.indexOf(name) + 1] ?? '') : '')
  const project = value('--project')
  const agent = value('--agent')
  if (!/^[a-z0-9]{20}$/.test(project)) throw new Error('--project <20-character project ref> is required')
  const token = process.env.SUPABASE_ACCESS_TOKEN
  if (!token) throw new Error('SUPABASE_ACCESS_TOKEN is not set')
  const query = async (sql, readOnly) => {
    const res = await fetch(`https://api.supabase.com/v1/projects/${project}/database/query${readOnly ? '/read-only' : ''}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: sql }),
    })
    const text = await res.text()
    if (!res.ok) throw new Error(`query failed: ${res.status} ${text.slice(0, 300)}`)
    return JSON.parse(text)
  }
  console.log('before')
  console.table(await query(COUNTS_SQL, true))
  if (argv.includes('--rollback')) await query(rollbackSql(), false)
  else {
    const ratingsFile = value('--ratings')
    const ratings = ratingsFile ? parseRatings(JSON.parse((await import('node:fs')).readFileSync(ratingsFile, 'utf8'))) : []
    const todo = await query(targetSql(agent), true)
    for (const r of ratings) {
      const hits = todo.filter((t) => t.id.startsWith(r.prefix))
      console.log(`${r.prefix}: ${r.level} [${r.checks.join(', ') || 'no check'}] author ${r.author ?? 'not recorded'}, checked by ${r.checkedBy ?? 'nobody'}  <- "${r.said}"  -> ${hits.length === 1 ? hits[0].id : `${hits.length} reports`}`)
      if (hits.length !== 1) throw new Error(`${r.prefix} names ${hits.length} reports of the list: nothing is written`)
    }
    const by = (f) => Object.entries(todo.reduce((m, r) => ({ ...m, [f(r)]: (m[f(r)] ?? 0) + 1 }), {})).map(([k, n]) => `${k} ${n}`).join(', ') || 'none'
    console.log(`to correct: ${todo.length} reports; security: ${todo.filter((r) => r.security).length}; by status: ${by((r) => r.status)}`)
    const idsFile = value('--security-ids')
    const securityIds = idsFile ? parseSecurityIds((await import('node:fs')).readFileSync(idsFile, 'utf8')) : []
    if (securityIds.length) {
      const known = await query(`select id from public.reports where id in (${securityIds.map((id) => `'${id}'`).join(', ')})`, true)
      const missing = securityIds.filter((id) => !known.some((k) => k.id === id))
      if (missing.length) throw new Error(`--security-ids: ${missing.length} id(s) name no report (${missing.map((id) => id.slice(0, 8)).join(', ')}): nothing is written`)
      const marks = await query(securityIdsTargetSql(securityIds), true)
      console.log(`security ids: ${securityIds.length} listed, ${marks.length} to mark as security (the rest are marked already)`)
    }
    const fixed = await query(fixedRuleTargetSql(), true)
    console.log(`open fixed-rule findings to mark verified (checked by a fixed rule): ${fixed.length}; by source: ${Object.entries(fixed.reduce((m, r) => ({ ...m, [r.source]: (m[r.source] ?? 0) + 1 }), {})).map(([k, n]) => `${k} ${n}`).join(', ') || 'none'}`)
    if (!argv.includes('--apply')) return console.log('dry run: nothing was written. Add --apply to write it.')
    await query(applySql(agent), false)
    await query(fixedRuleSql(), false)
    if (securityIds.length) await query(securityIdsSql(securityIds), false)
    if (ratings.length) await query(ratingsSql(agent, ratings), false)
  }
  console.log('after')
  console.table(await query(COUNTS_SQL, true))
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/').split('/').pop())) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err))
    process.exit(1)
  })
}
