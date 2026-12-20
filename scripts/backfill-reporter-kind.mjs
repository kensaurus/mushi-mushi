#!/usr/bin/env node
/**
 * One-off, operator-run backfill of reports.reporter_kind (20261207140000) on rows stored before
 * the insert trigger existed. It uses the trigger's own SQL rules (public.report_reporter_kind_of,
 * then the team check public.report_reporter_on_team of 20261216200000: an end user's report
 * written by a member of the app's organization is the operator's; and 20261218120000: an end
 * user's report linked to a paid tester (tester_id) is the tester's, checked first), so a
 * backfilled row reads exactly as a new row would. Needs migrations 20261216200000 and
 * 20261218120000 applied first.
 *
 * Safe on a small database host:
 *   - at most 500 rows per statement, one statement per transaction, with a pause between;
 *   - each batch sets session_replication_role = replica for its own transaction only, so the
 *     reports_updated_at trigger does not stamp updated_at on rows whose content did not change
 *     (and no status trigger can fire: only reporter_kind is written);
 *   - only rows where reporter_kind IS NULL are touched; re-running is a no-op.
 * It prints the count per kind before and after.
 * Rollback: update public.reports set reporter_kind = null where id in (<the printed batches' ids>),
 * or for every row stored before the trigger: where created_at < '<trigger apply time>'.
 *
 * Usage (token from the environment, never printed):
 *   SUPABASE_ACCESS_TOKEN=... node scripts/backfill-reporter-kind.mjs --project <ref> [--batch 500] [--pause-ms 2000] [--dry]
 */

/** Largest batch the script allows (operator ruling 2026-12-06: <= 500 rows per statement). */
export const MAX_BATCH = 500

/** One batch: fills up to `batch` NULL rows from the trigger's rules and returns how many it wrote. */
export function batchSql(batch) {
  const n = Math.trunc(Number(batch))
  if (!Number.isFinite(n) || n < 1 || n > MAX_BATCH) throw new Error(`batch must be 1..${MAX_BATCH}`)
  return [
    'begin;',
    'set local session_replication_role = replica;',
    'with todo as (',
    '  select id, public.report_reporter_kind_of(',
    "           source, custom_metadata ->> 'source', custom_metadata ->> 'filed_via',",
    "           environment ->> 'platform', proactive_trigger) as kind",
    '    from public.reports where reporter_kind is null order by id limit ' + n,
    '), done as (',
    '  update public.reports r',
    "     set reporter_kind = case when todo.kind = 'end_user' and r.tester_id is not null then 'tester'",
    "                              when todo.kind = 'end_user'",
    '                               and public.report_reporter_on_team(r.project_id, r.reporter_user_id, r.end_user_id)',
    "                              then 'operator' else todo.kind end",
    '    from todo where r.id = todo.id',
    '  returning r.id',
    ')',
    'select count(*)::int as updated from done;',
    'commit;',
  ].join('\n')
}

export const COUNTS_SQL =
  "select coalesce(reporter_kind, 'null') as kind, count(*)::int as n from public.reports group by 1 order by 1"

function parseArgs(argv) {
  const out = { batch: MAX_BATCH, pauseMs: 2000, dry: false, project: '' }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--dry') out.dry = true
    else if (a === '--project') out.project = argv[++i] ?? ''
    else if (a === '--batch') out.batch = Number(argv[++i])
    else if (a === '--pause-ms') out.pauseMs = Number(argv[++i])
    else throw new Error(`unknown argument ${a}`)
  }
  if (!/^[a-z0-9]{20}$/.test(out.project)) throw new Error('--project <20-character project ref> is required')
  batchSql(out.batch)
  return out
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  const token = process.env.SUPABASE_ACCESS_TOKEN
  if (!token) throw new Error('SUPABASE_ACCESS_TOKEN is not set')
  const query = async (sql) => {
    const res = await fetch(`https://api.supabase.com/v1/projects/${args.project}/database/query`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: sql }),
    })
    const text = await res.text()
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 300)}`)
    return JSON.parse(text)
  }
  const before = await query(COUNTS_SQL)
  console.log('before', JSON.stringify(before))
  if (args.dry) return
  let total = 0
  for (let round = 1; ; round++) {
    const rows = await query(batchSql(args.batch))
    const updated = Number(rows?.[0]?.updated ?? 0)
    total += updated
    console.log(`batch ${round}: ${updated}`)
    if (updated < args.batch) break
    await new Promise((r) => setTimeout(r, args.pauseMs))
  }
  const after = await query(COUNTS_SQL)
  console.log('after', JSON.stringify(after))
  console.log(`total ${total}`)
}

if (import.meta.url === `file://${process.argv[1]?.replace(/\\/g, '/')}` || process.argv[1]?.endsWith('backfill-reporter-kind.mjs')) {
  main().catch((e) => {
    console.error(String(e?.message ?? e))
    process.exit(1)
  })
}
