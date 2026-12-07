/**
 * FILE: scripts/page-layout/code-literals.mjs
 * PURPOSE: What a page-layout fixture may say verbatim, derived from the console's own code (public
 *          OSS): enum-like literals (union types, z.enum / z.literal, `=== '…'`, `case '…':`,
 *          `[...] as const`) and property names. Everything else in a fixture is synthetic, made by
 *          the generator (owner, 2026-12-07: a regex that kept "enum-like" words kept real project
 *          and people names). Comments, tests and generated files are not read.
 */

import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

const ROOTS = ['apps/admin/src', 'packages/server/supabase/functions/_shared']
const SKIP = /(\.test\.|\.spec\.|\.stories\.|\.generated\.|\/__tests__\/|\/kensaurus-spine\/|\/locales?\/|\/fixtures?\/)/

function files(root, dir) {
  const out = []
  const walk = (d) => {
    for (const n of readdirSync(join(root, d))) {
      const rel = `${d}/${n}`
      if (statSync(join(root, rel)).isDirectory()) { if (n !== 'node_modules') walk(rel) } else if (/\.(ts|tsx)$/.test(n) && !SKIP.test(rel)) out.push(rel)
    }
  }
  walk(dir)
  return out
}

/** Source without comments (a comment may name anything). Strings and template text are kept. */
function stripComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:'"`\\])\/\/[^\n]*/g, '$1')
}

const LIT = String.raw`'([^'\\\n]{1,60})'|"([^"\\\n]{1,60})"`
const lit = (m) => m[1] ?? m[2]

/** { values, keys }: the strings a fixture may hold as they are, and the object keys it may use. */
export function codeLiterals(root) {
  const values = new Set()
  const keys = new Set()
  for (const base of ROOTS) {
    for (const f of files(root, base)) {
      const src = stripComments(readFileSync(join(root, f), 'utf8'))
      // Property names: `name:` / `name?:` in types and objects, and quoted keys.
      for (const m of src.matchAll(/(?:^|[\s{;,(])([A-Za-z_$][\w$]*)\??\s*:(?!:)/g)) keys.add(m[1])
      for (const m of src.matchAll(new RegExp(`(?:^|[\\s{;,(])(?:${LIT})\\s*:`, 'g'))) keys.add(lit(m))
      // Union members: 'a' | 'b'
      for (const m of src.matchAll(new RegExp(`(?:${LIT})(?=\\s*\\|)`, 'g'))) values.add(lit(m))
      for (const m of src.matchAll(new RegExp(`\\|\\s*(?:${LIT})`, 'g'))) values.add(lit(m))
      // Comparisons and switch cases on a value from the API.
      for (const m of src.matchAll(new RegExp(`[!=]==\\s*(?:${LIT})`, 'g'))) values.add(lit(m))
      for (const m of src.matchAll(new RegExp(`case\\s+(?:${LIT})\\s*:`, 'g'))) values.add(lit(m))
      // z.enum([...]), z.literal('x'), [...] as const
      for (const m of src.matchAll(/z\.enum\(\s*\[([^\]]*)\]/g)) for (const x of m[1].matchAll(new RegExp(LIT, 'g'))) values.add(lit(x))
      for (const m of src.matchAll(new RegExp(`z\\.literal\\(\\s*(?:${LIT})\\s*\\)`, 'g'))) values.add(lit(m))
      for (const m of src.matchAll(/\[([^\]\n]{0,400})\]\s*as const/g)) for (const x of m[1].matchAll(new RegExp(LIT, 'g'))) values.add(lit(x))
      // Console routes (path: '/x', to: '/x', <Route path="/x">).
      for (const m of src.matchAll(/(?:path|to|href)\s*[:=]\s*['"](\/[A-Za-z0-9/_:-]*)['"]/g)) { values.add(m[1]); keys.add(m[1]) }
    }
  }
  // A map keyed by an enum value (STATE_LABEL.merged_not_live): the API sends those words as values too.
  for (const k of keys) if (/^[a-z][a-z0-9_]{0,40}$/.test(k)) values.add(k)
  for (const v of values) keys.add(v)
  return { values, keys }
}
