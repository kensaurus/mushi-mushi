#!/usr/bin/env node
/**
 * check-second-step-policy.mjs
 *
 * ADR 0093: a one-step session of a person who needs the second step reads
 * nothing, through the API or with their own token straight from the database.
 * For the database the rule is one restrictive policy per public table
 * (second_step_required, 20261218350000). Signed-in people can read every new
 * public table by default, so a migration that creates one must say
 *   select public.require_second_step('public.<table>');
 * after turning on row level security (the function refuses without it). A
 * view must be `security_invoker`, or its owner's rights skip the policies.
 *
 * Nothing may take the policy off a table or turn its row security off.
 *
 * Which files: every migration not in scripts/second-step-covered.txt, the
 * frozen list of files that existed when 20261218351000-354000 put the policy
 * on every table. A list, not a version cut-off: a branch can merge a file
 * dated before those migrations, and production applies it after them. Such a
 * file runs before require_second_step exists on a fresh install, so it must
 * guard the call with to_regprocedure (the policy migrations cover it there).
 *
 * The live database is asked by check-second-step-live.mjs (after each edge
 * deploy) and a fresh install by deploy/selfhost/smoke.sh.
 *
 * Usage:
 *   node scripts/check-second-step-policy.mjs [--dir packages/server/supabase/migrations]
 */

import { readFileSync, readdirSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/** The first migration with require_second_step; a file dated before it must guard the call. */
export const HELPER_FROM = '20261218350000'

/** Migration names (no .sql) the policy migrations already covered. Never add to it. */
export function readCovered() {
  const text = readFileSync(new URL('./second-step-covered.txt', import.meta.url), 'utf8')
  return new Set(text.split('\n').map((l) => l.trim()).filter(Boolean))
}

const NAME = String.raw`(?:"?(\w+)"?\s*\.\s*)?"?(\w+)"?`
const CREATE_TABLE = new RegExp(String.raw`\bcreate\s+(?:unlogged\s+)?table\s+(?:if\s+not\s+exists\s+)?${NAME}`, 'gi')
const CREATE_VIEW = new RegExp(String.raw`\bcreate\s+(?:or\s+replace\s+)?(materialized\s+)?view\s+(?:if\s+not\s+exists\s+)?${NAME}([\s\S]*?)\bas\b`, 'gi')
const COVERS = /require_second_step\s*\(\s*'(?:public\.)?"?(\w+)"?'/gi
const GUARDED = /to_regprocedure\s*\(\s*'public\.require_second_step\(regclass\)'\s*\)/i
const UNDOES = /\bdrop\s+policy\s+(?:if\s+exists\s+)?"?second_step_required"?|\balter\s+policy\s+"?second_step_required"?|\bdisable\s+row\s+level\s+security/gi

/** Without comments; a string that looks like one is kept only up to it, which can only add findings. */
const code = (sql) => sql.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/--.*$/gm, '')
const isPublic = (schema) => !schema || schema.toLowerCase() === 'public'

/**
 * @param {Array<{ name: string; sql: string }>} files
 * @param {Set<string>} [alreadyCovered] migration names to skip (default: scripts/second-step-covered.txt)
 * @returns {Array<{ name: string; problem: string }>}
 */
export function findUncovered(files, alreadyCovered = readCovered()) {
  const out = []
  for (const file of files) {
    const name = basename(file.name)
    if (alreadyCovered.has(name.replace(/\.sql$/, ''))) continue
    const version = name.split('_')[0] ?? ''
    const sql = code(file.sql)
    const covered = new Set([...sql.matchAll(COVERS)].map((m) => m[1].toLowerCase()))
    if (covered.size > 0 && version < HELPER_FROM && !GUARDED.test(sql)) {
      out.push({
        name,
        problem: `dated before ${HELPER_FROM}, so on a fresh install it runs before require_second_step exists: wrap the call in  if to_regprocedure('public.require_second_step(regclass)') is not null then perform public.require_second_step('public.<table>'); end if;`,
      })
    }
    for (const [, schema, table] of sql.matchAll(CREATE_TABLE)) {
      if (isPublic(schema) && !covered.has(table.toLowerCase())) {
        out.push({ name, problem: `table ${table}: add  select public.require_second_step('public.${table}');  after enabling row level security` })
      }
    }
    for (const [, materialized, schema, view, options] of sql.matchAll(CREATE_VIEW)) {
      if (!isPublic(schema)) continue
      const closed = new RegExp(String.raw`\brevoke\b[^;]*\bon\s+(?:table\s+)?(?:public\s*\.\s*)?"?${view}"?\s+from\b[^;]*\bauthenticated\b`, 'i').test(sql)
      const invoker = !materialized && /security_invoker\s*=\s*(?:true|on|'true'|'on')/i.test(options)
      if (!invoker && !closed) out.push({ name, problem: `view ${view}: add  with (security_invoker = true), or revoke all on it from authenticated` })
    }
    for (const [what] of sql.matchAll(UNDOES)) out.push({ name, problem: `"${what.replace(/\s+/g, ' ')}" takes the second-step rule off a table` })
  }
  return out
}

function main() {
  const at = process.argv.indexOf('--dir')
  const dir = resolve(at > 0 ? process.argv[at + 1] : 'packages/server/supabase/migrations')
  const files = readdirSync(dir).filter((f) => f.endsWith('.sql')).sort().map((f) => ({ name: f, sql: readFileSync(join(dir, f), 'utf8') }))
  if (files.length === 0) {
    console.error(`✗ no migrations in ${dir}`)
    process.exit(1)
  }
  const bad = findUncovered(files)
  if (bad.length > 0) {
    console.error('✗ Signed-in people could read these without the second step (ADR 0093):')
    for (const { name, problem } of bad) console.error(`  ${name}\n    ${problem}`)
    process.exit(1)
  }
  console.log(`✓ second step: ${files.length} migrations read, every new public table and view follows the rule`)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main()
