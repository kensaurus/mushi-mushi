#!/usr/bin/env node
/**
 * FILE: scripts/check-promise-map.mjs
 * PURPOSE: Keep the experience promise (ADR 0131) load-bearing. Fails when:
 *   - docs/experience/promise-map.md lacks a section for N1..N7, or a section has no Rule, Check
 *     or Metric line ("a promise that cannot be checked is not a promise");
 *   - the map cites a file path (in backticks) that does not exist, or an ADR number with no file;
 *   - an ADR numbered 0131 or later has no `Serves promise:` line;
 *   - a metric does not say where it is computed (owner's review 2026-12-09, P1-8). Each promise's
 *     `**Metric:**` line is followed by one nested bullet per metric, and each bullet either says
 *     "Computed:" and names where (a backticked file path, `view \`name\``, `function \`name\``,
 *     `table \`name\`` or a backticked route such as `GET /v1/admin/...`), or says "not computed
 *     yet" in words. A named view, function or table must be created by a migration; a named route
 *     must be registered in `packages/server/supabase/functions/api/routes/`.
 *
 *   Whether a computed metric produced a value in the last 7 days cannot be checked here (CI has
 *   no database). GET /v1/admin/projects/:id/promise-health (_shared/promise-health.ts) is that
 *   check, and the Judge page shows it.
 *
 * WHY: by 2026-12-08 there were 130 ADRs and ~40 guards with nothing saying what they were for,
 * so each page answered its own question and the same breakage (a "fixed" that was not live, one
 * count worked out four ways) kept reappearing. The map ties each guard to a promise; this check
 * stops the map rotting into a list of files that moved.
 *
 * Run: node scripts/check-promise-map.mjs   (part of `pnpm check:narrative`)
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..')
export const PROMISES = ['N1', 'N2', 'N3', 'N4', 'N5', 'N6', 'N7']
export const REQUIRED_FIELDS = ['Rule', 'Check', 'Metric']
/** ADRs from this number on must name the promise they serve. */
export const FIRST_ADR_WITH_PROMISE = 131

/** Split the map into { N1: text, ... } by its `## N#` headings. */
export function sections(markdown) {
  const out = {}
  const parts = markdown.split(/^## /m).slice(1)
  for (const part of parts) {
    const id = part.slice(0, 2)
    if (/^N\d$/.test(id)) out[id] = part
  }
  return out
}

/** Backticked tokens that look like repository paths (contain a slash and a file extension). */
export function citedPaths(text) {
  const out = new Set()
  for (const m of text.matchAll(/`([^`\s]+)`/g)) {
    const t = m[1]
    if (t.includes('/') && /\.[a-z]{1,5}$/i.test(t) && !t.includes('*') && !t.startsWith('http')) out.add(t)
  }
  return [...out]
}

/** ADR numbers cited as "ADR 0123". */
export function citedAdrs(text) {
  return [...new Set([...text.matchAll(/\bADR (\d{4})\b/g)].map((m) => m[1]))]
}

/**
 * The nested metric bullets under a section's `**Metric:**` line, one string per metric (a bullet
 * may wrap onto deeper-indented lines).
 */
export function metricBullets(section) {
  const lines = section.split('\n')
  const start = lines.findIndex((l) => /^- \*\*Metric:\*\*/.test(l))
  if (start < 0) return []
  const out = []
  for (let i = start + 1; i < lines.length; i++) {
    const l = lines[i]
    if (/^\s{2,}- /.test(l)) out.push(l.replace(/^\s+- /, '').trim())
    else if (/^\s{4,}\S/.test(l) && out.length) out[out.length - 1] += ` ${l.trim()}`
    else break
  }
  return out
}

const SQL_OBJECT = /\b(view|function|table) `([a-z_][a-z0-9_]*)`/g
const ROUTE = /`((?:GET|POST|PUT|PATCH|DELETE) \/v1\/[^`\s]+)`/g

/** Where a metric bullet says it is computed: paths, SQL objects and routes it names. */
export function metricLocations(bullet) {
  return {
    paths: citedPaths(bullet),
    sql: [...bullet.matchAll(SQL_OBJECT)].map((m) => ({ kind: m[1], name: m[2] })),
    routes: [...bullet.matchAll(ROUTE)].map((m) => m[1]),
  }
}

/** Problems with one promise's metric bullets. */
export function metricProblems(id, section, { pathExists, sqlObjectExists, routeExists }) {
  const bullets = metricBullets(section)
  if (bullets.length === 0) {
    return [`promise-map.md ${id}: list each metric as a nested bullet under **Metric:**, each saying "Computed:" with where, or "not computed yet"`]
  }
  const problems = []
  for (const b of bullets) {
    const name = b.length > 60 ? `${b.slice(0, 60)}…` : b
    const notYet = /not computed yet/i.test(b)
    const claims = /\bComputed:/.test(b)
    if (notYet && claims) { problems.push(`promise-map.md ${id}: "${name}" says both "Computed:" and "not computed yet"`); continue }
    if (!notYet && !claims) { problems.push(`promise-map.md ${id}: "${name}" names no computing location and does not say "not computed yet"`); continue }
    if (notYet) continue
    const where = metricLocations(b.slice(b.indexOf('Computed:')))
    if (where.paths.length + where.sql.length + where.routes.length === 0) {
      problems.push(`promise-map.md ${id}: "${name}" says "Computed:" but names no file, view, function, table or route`)
      continue
    }
    for (const p of where.paths) if (!pathExists(p)) problems.push(`promise-map.md ${id}: "${name}" is computed in \`${p}\`, which does not exist`)
    for (const o of where.sql) if (!sqlObjectExists(o.kind, o.name)) problems.push(`promise-map.md ${id}: "${name}" names ${o.kind} \`${o.name}\`, which no migration creates`)
    for (const r of where.routes) if (!routeExists(r)) problems.push(`promise-map.md ${id}: "${name}" names route \`${r}\`, which no file in api/routes registers`)
  }
  return problems
}

/** Whether a migration in `migrations` ([{ text }]) creates the view, function or table. */
export function sqlObjectIn(migrations) {
  return (kind, name) => {
    const re = kind === 'function'
      ? new RegExp(`create\\s+(?:or\\s+replace\\s+)?function\\s+(?:public\\.)?${name}\\s*\\(`, 'i')
      : new RegExp(`create\\s+(?:or\\s+replace\\s+)?${kind}\\s+(?:if\\s+not\\s+exists\\s+)?(?:public\\.)?${name}\\b`, 'i')
    return migrations.some((m) => re.test(m))
  }
}

/** Whether a route file registers `METHOD /path` (Hono: app.get('/path', …)). */
export function routeIn(routeFiles) {
  return (route) => {
    const [method, path] = route.split(' ')
    const re = new RegExp(`\\.${method.toLowerCase()}\\(\\s*['"\`]${path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}['"\`]`)
    return routeFiles.some((t) => re.test(t))
  }
}

/** All problems for a map text, a set of existing paths and ADR files. */
export function checkPromiseMap({ map, pathExists, adrFiles, sqlObjectExists = () => true, routeExists = () => true }) {
  const problems = []
  const secs = sections(map)
  for (const n of PROMISES) {
    const s = secs[n]
    if (!s) { problems.push(`promise-map.md: no "## ${n} ..." section`); continue }
    for (const f of REQUIRED_FIELDS) {
      // [ \t]* not \s*: \s would cross the newline and let an empty line borrow the next one's text.
      const line = s.match(new RegExp(`^- \\*\\*${f}:\\*\\*[ \\t]*(.*)$`, 'm'))
      if (!line || line[1].trim().length < 10) problems.push(`promise-map.md ${n}: missing or empty **${f}:** line`)
    }
    problems.push(...metricProblems(n, s, { pathExists, sqlObjectExists, routeExists }))
  }
  for (const p of citedPaths(map)) if (!pathExists(p)) problems.push(`promise-map.md cites \`${p}\`, which does not exist`)
  const numbers = new Set(adrFiles.map((f) => f.slice(0, 4)))
  for (const n of citedAdrs(map)) if (!numbers.has(n)) problems.push(`promise-map.md cites ADR ${n}, which has no file in docs/adr`)
  return problems
}

/** ADR files from FIRST_ADR_WITH_PROMISE on that do not say which promise they serve. */
export function adrsWithoutPromise(adrFiles, read) {
  return adrFiles
    .filter((f) => /^\d{4}-.+\.md$/.test(f) && Number(f.slice(0, 4)) >= FIRST_ADR_WITH_PROMISE)
    .filter((f) => !/^Serves promise:\s*\S/m.test(read(f)))
    .map((f) => `docs/adr/${f}: add a "Serves promise: N#" line under the Status/Date lines (ADR 0131)`)
}

/** The real migrations and route files, read once. */
export function repoLookups() {
  const read = (dir, ext) => {
    const abs = join(ROOT, dir)
    if (!existsSync(abs)) return []
    return readdirSync(abs).filter((f) => f.endsWith(ext) && statSync(join(abs, f)).isFile()).map((f) => readFileSync(join(abs, f), 'utf8'))
  }
  return {
    sqlObjectExists: sqlObjectIn(read('packages/server/supabase/migrations', '.sql')),
    routeExists: routeIn(read('packages/server/supabase/functions/api/routes', '.ts')),
  }
}

function main() {
  const adrDir = join(ROOT, 'docs', 'adr')
  const adrFiles = readdirSync(adrDir).filter((f) => /^\d{4}-.+\.md$/.test(f))
  const map = readFileSync(join(ROOT, 'docs', 'experience', 'promise-map.md'), 'utf8')
  const problems = [
    ...checkPromiseMap({ map, pathExists: (p) => existsSync(join(ROOT, p)), adrFiles, ...repoLookups() }),
    ...adrsWithoutPromise(adrFiles, (f) => readFileSync(join(adrDir, f), 'utf8')),
  ]
  if (problems.length) {
    console.error(`check-promise-map: ${problems.length} problem(s)`)
    for (const p of problems) console.error(`  - ${p}`)
    process.exit(1)
  }
  console.log(`check-promise-map: ok (${PROMISES.length} promises, ${citedPaths(map).length} files, ${citedAdrs(map).length} ADRs cited)`)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main()
