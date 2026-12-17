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
 * the Security page keeps its state on the report. Values already set are kept. Nothing else changes:
 * not the status, the breakdown or updated_at.
 *
 * The old values go to public.report_provenance_backup in the same transaction, so a row is never changed
 * without its copy. Run again, it finds nothing left to do.
 *
 * Usage (token from the environment, never printed). The default only reads:
 *   SUPABASE_ACCESS_TOKEN=... node scripts/backfill-agent-report-provenance.mjs --project <ref> --agent <user id>
 *   ... --apply      write it
 *   ... --rollback   put the old values back
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

export const BATCH = 'agent-filed-2026-12'

/** The rows to correct. @param {string} agent */
export function targetSql(agent) {
  if (!UUID.test(agent)) throw new Error('--agent must be a user id')
  return [
    'select r.id, r.project_id, r.reporter_kind, r.known_by, r.evidence_level, r.risk_kind, r.status,',
    "       coalesce(r.custom_metadata, '{}'::jsonb) ? 'security_check' as security",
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

/** @param {string} agent */
export function applySql(agent) {
  return [
    ...IN_TRANSACTION,
    `with todo as (${targetSql(agent)}),`,
    'saved as (',
    '  insert into public.report_provenance_backup (batch, report_id, old)',
    `  select '${BATCH}', id, jsonb_build_object('reporter_kind', reporter_kind, 'known_by', known_by, 'evidence_level', evidence_level, 'risk_kind', risk_kind) from todo`,
    '  on conflict (batch, report_id) do nothing returning report_id',
    ')',
    'update public.reports r',
    "   set reporter_kind = 'agent',",
    "       known_by = coalesce(r.known_by, 'inferred'),",
    "       evidence_level = coalesce(r.evidence_level, 'suspected'),",
    "       risk_kind = coalesce(r.risk_kind, case when todo.security then 'security' end)",
    '  from todo join saved on saved.report_id = todo.id',
    ' where r.id = todo.id;',
    'commit;',
  ].join('\n')
}

export function rollbackSql() {
  return [
    ...IN_TRANSACTION,
    'update public.reports r',
    "   set reporter_kind = b.old ->> 'reporter_kind', known_by = b.old ->> 'known_by',",
    "       evidence_level = b.old ->> 'evidence_level', risk_kind = b.old ->> 'risk_kind'",
    `  from public.report_provenance_backup b where b.batch = '${BATCH}' and b.report_id = r.id;`,
    `delete from public.report_provenance_backup where batch = '${BATCH}';`,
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
    const todo = await query(targetSql(agent), true)
    const by = (f) => Object.entries(todo.reduce((m, r) => ({ ...m, [f(r)]: (m[f(r)] ?? 0) + 1 }), {})).map(([k, n]) => `${k} ${n}`).join(', ') || 'none'
    console.log(`to correct: ${todo.length} reports; security: ${todo.filter((r) => r.security).length}; by status: ${by((r) => r.status)}`)
    if (!argv.includes('--apply')) return console.log('dry run: nothing was written. Add --apply to write it.')
    await query(applySql(agent), false)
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
