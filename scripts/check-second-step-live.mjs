#!/usr/bin/env node
/**
 * check-second-step-live.mjs
 *
 * ADR 0093 on the live database: what signed-in people can reach without the
 * second-step rule. Read-only. The migration check (check-second-step-policy.mjs)
 * reads files; production is not built from them in order (migrations are
 * applied by hand, some dated earlier than ones already applied), so this asks
 * the database itself. deploy/selfhost/smoke.sh asks a fresh install the same.
 *
 * Finds:
 *   - a public table signed-in people can read or write without the restrictive
 *     second_step_required policy (or with row level security off);
 *   - a view they can read that runs with its owner's rights (a materialized
 *     view always does);
 *   - a public function with its owner's rights they can run that does not ask
 *     session_second_step_ok() itself.
 * Exits 1 on any, 2 when the database cannot be asked (never a silent pass).
 *
 * Usage:
 *   SUPABASE_ACCESS_TOKEN=… node scripts/check-second-step-live.mjs --project-ref <ref>
 */

import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/** One row per finding, `what` sorted; deploy/selfhost/smoke.sh runs the same text. */
export const OPEN_WITHOUT_SECOND_STEP_SQL = `select string_agg(what, ', ' order by what) from (
     select c.relname::text as what from pg_class c
      where c.relnamespace = 'public'::regnamespace and has_table_privilege('authenticated', c.oid, 'select,insert,update,delete')
        and case when c.relkind in ('r', 'p') then not c.relrowsecurity or not exists (
                        select 1 from pg_policy p where p.polrelid = c.oid and p.polname = 'second_step_required' and not p.polpermissive)
                 when c.relkind in ('v', 'm') then not coalesce(c.reloptions::text ~* 'security_invoker=(true|on)', false)
                 else false end
     union all
     select p.oid::regprocedure::text from pg_proc p
      where p.pronamespace = 'public'::regnamespace and p.prosecdef and has_function_privilege('authenticated', p.oid, 'execute')
        and p.proname <> 'session_second_step_ok' and p.prosrc not like '%session_second_step_ok%') q`

async function main() {
  const args = process.argv.slice(2)
  const at = args.indexOf('--project-ref')
  const ref = (at !== -1 && args[at + 1]) || process.env.SUPABASE_PROJECT_REF
  const token = process.env.SUPABASE_ACCESS_TOKEN
  if (!ref || !token) {
    console.error('Need SUPABASE_ACCESS_TOKEN and --project-ref (or SUPABASE_PROJECT_REF).')
    process.exit(2)
  }
  const res = await fetch(`https://api.supabase.com/v1/projects/${ref}/database/query`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query: OPEN_WITHOUT_SECOND_STEP_SQL, read_only: true }),
  })
  if (!res.ok) {
    console.error(`second step (live): query failed, HTTP ${res.status}`)
    process.exit(2)
  }
  const rows = await res.json()
  const open = Array.isArray(rows) ? rows[0]?.string_agg : undefined
  if (open === undefined) {
    console.error('second step (live): the database gave no answer')
    process.exit(2)
  }
  if (open) {
    console.error(`✗ reachable by signed-in people without the second step (ADR 0093): ${open}`)
    console.error("  A table: select public.require_second_step('public.<table>'); a view: security_invoker = true; a function: ask session_second_step_ok() first.")
    process.exit(1)
  }
  console.log('✓ second step (live): every table, view and owner-rights function signed-in people can reach follows the rule')
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main()
