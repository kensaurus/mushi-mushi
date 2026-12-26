/**
 * Every column an Edge Function selects, filters or sorts by exists in the database.
 *
 * A PostgREST select that names a missing column fails at runtime with
 * 42703 "column ... does not exist", and most callers read the error as "no
 * rows". Four such selects ran for weeks before the Postgres logs showed them:
 * inventories.created_at, anomaly_detections.dimension/ts,
 * project_integrations.provider/enabled and reports.url.
 *
 * This test scans every .ts under supabase/functions for a
 * `.from('<table>')` chain whose `.select(...)` argument is a string literal,
 * parses the column list and checks each column against a snapshot of the
 * public schema (fixtures/public-columns.json, tables and views). The same goes
 * for the first argument of each filter and `.order(...)` in the chain.
 *
 * Refresh the snapshot (read-only query) from the repo root:
 *   SUPABASE_ACCESS_TOKEN=… node scripts/snapshot-public-columns.mjs --project-ref <ref>
 * It runs:
 *   select table_name, column_name from information_schema.columns
 *   where table_schema = 'public' order by 1, 2
 *
 * A column that a migration in this branch adds but that is not live yet goes
 * in PENDING_COLUMNS until the snapshot is refreshed after the deploy.
 *
 * What it does not check (never a false positive, by design): tables outside
 * the snapshot (other schemas, storage buckets), non-literal selects,
 * embedded resources `rel(...)` and aggregates `col.count()`; filters on an
 * embedded table, in `.or('…')`, or added to a query kept in a variable.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import snapshot from './fixtures/public-columns.json'

const SERVER_ROOT = resolve(__dirname, '../..')
const FUNCTIONS_DIR = join(SERVER_ROOT, 'supabase/functions')

/**
 * Columns that migrations in this branch add and that the live database does
 * not have yet. Drop an entry once the snapshot is refreshed after its deploy.
 */
const PENDING_COLUMNS: Record<string, { migration: string; columns: string[] }> = {
  automation_switches: { migration: '20261207130000_load_freeze_switch', columns: ['load_frozen'] },
  cli_auth_requests: { migration: '20261223100000_device_sign_in_client', columns: ['client'] },
  ci_jobs: { migration: '20261218310000_ci_jobs_run_end, 20261227130000_ci_upkeep_looks', columns: ['run_updated_at', 'from_fork'] },
  reports: {
    migration: '20261207140000_reports_reporter_kind, 20261212600000_legal_hold_before_erasure, 20261213300000_reports_experience_breakdown, 20261216180000_person_proofs, 20261218210000_report_provenance',
    columns: ['reporter_kind', 'restricted_at', 'eb_primary', 'eb_secondary', 'experience', 'reporter_feeling', 'category_confirmed_evidence', 'known_by', 'risk_kind', 'detector', 'evidence_checks', 'author_model', 'checked_by'],
  },
  work_hosts: {
    migration: '20261207150000_work_host_unsandboxed_optin',
    columns: ['unsandboxed_decision', 'unsandboxed_reason', 'unsandboxed_decided_by', 'unsandboxed_decided_at'],
  },
  fix_reviews: { migration: '20261207150200_fix_reviews_members, 20261213300000_reports_experience_breakdown, 20261217130000_fix_role_router', columns: ['members', 'experience', 'cursor_review'] },
  project_api_keys: {
    migration: '20261208120000_project_api_keys_revoked_seen_at, 20261212600300_team_removal_takes_access',
    columns: ['revoked_seen_at', 'created_by'],
  },
  projects: { migration: '20261207200000_projects_no_live_site', columns: ['no_live_site'] },
  project_settings: {
    migration: '20261209300100_local_model_shadow, 20261212400000_cursor_accounts_take_turns, 20261215110000_reporter_fix_link_setting, 20261217130000_fix_role_router, 20261218260000_owner_merges_only, 20261226100000_upkeep_runs, 20261227130000_ci_upkeep_looks',
    columns: ['ai_task_policies', 'cursor_turn_key_ids', 'reporter_fix_link', 'fix_plan_model', 'fix_write_model', 'fix_review_model', 'fix_plan_mode', 'owner_merges_only', 'ci_upkeep_enabled', 'upkeep_enabled', 'upkeep_kinds', 'upkeep_run_on', 'upkeep_jobs_per_day', 'upkeep_stop_percent', 'upkeep_window'],
  },
  // ADR 0165: which repository an app has, by GitHub's own number.
  project_repos: { migration: '20261227140000_repo_identity', columns: ['github_repo_id', 'former_names', 'renamed_at', 'reconnect_needed_at'] },
  // ADR 0161: upkeep runs and their jobs.
  work_claims: { migration: '20261226100000_upkeep_runs', columns: ['skill_run_round_id'] },
  skill_runs: { migration: '20261226100000_upkeep_runs', columns: ['kind', 'run_on', 'base_sha', 'head_sha', 'branch', 'sealed_at', 'end_as', 'end_by'] },
  skill_run_rounds: {
    migration: '20261226100000_upkeep_runs',
    columns: ['id', 'skill_run_id', 'project_id', 'job', 'item_kind', 'item', 'finding_key', 'state', 'reason', 'detail', 'hold_id', 'held_by', 'held_by_key', 'held_until', 'holds', 'start_sha', 'commit_sha', 'branch', 'server_check', 'machine_proof', 'proof_by_key', 'proof_at', 'created_at', 'updated_at', 'finished_at'],
  },
  gate_findings: { migration: '20261226100000_upkeep_runs', columns: ['finding_key'] },
  project_retention_policies: { migration: '20261212600000_legal_hold_before_erasure', columns: ['legal_hold_ended_at'] },
  // F4: the report page reads them in their own query, so a database without them still serves it.
  fix_attempts: { migration: '20261215130100_fix_attempts_pr_mergeable_state, 20261217130000_fix_role_router', columns: ['pr_mergeable_state', 'pr_base_ref', 'fix_plan'] },
  // ADR 0140: the role router's own tables (service role only).
  model_router_priors: { migration: '20261217130000_fix_role_router', columns: ['roles', 'model_id', 'metric', 'value', 'weight', 'params', 'source', 'source_url', 'observed_on'] },
  model_router_catalog: { migration: '20261217130000_fix_role_router', columns: ['model_id', 'info', 'fetched_at'] },
  model_router_decisions: {
    migration: '20261217130000_fix_role_router',
    columns: ['id', 'project_id', 'fix_attempt_id', 'fix_review_id', 'role', 'source', 'model', 'model_id', 'pool', 'key_id', 'lambda', 'rho', 'quality_mean', 'quality_sample', 'alpha', 'beta', 'cost_value', 'cost_unit', 'cost_source', 'cost_usd_prior', 'candidates', 'why', 'run_agent_id', 'run_finished_at', 'run_duration_ms', 'measured_pct', 'created_at',
      // 20261217140000_fix_role_router_budget
      'lambda_opp', 'lambda_pace', 'ci_low', 'ci_high', 'report_kind', 'risk_tier', 'plan_ran', 'plan_uplift', 'plan_threshold', 'run_started_at',
      // 20261218270000_run_meter_ends (spend2's meter repair, batch 3): credit-bought-db.ts reads it.
      'measure_note'],
  },
  model_router_pacing: { migration: '20261217140000_fix_role_router_budget', columns: ['key_id', 'pool', 'mu', 'updates', 'updated_at'] },
  ai_probe_targets: { migration: '20261212600100_probe_consent_company', columns: ['consent_company'] },
  // R4-2: a person's proof on blind labels, and on a queued merge.
  breakdown_person_labels: { migration: '20261216180000_person_proofs', columns: ['evidence'] },
  fix_merge_queue: { migration: '20261216180000_person_proofs', columns: ['queued_proof_id'] },
}


/**
 * Known selects of a column the database does not have, each with the reason
 * it is not fixed here. Keyed `<file relative to supabase/functions>|<table>.<column>`.
 */
const ALLOWLIST: Record<string, string> = {
  // The read fails, so hasGithub is always false on the Inventory stats banner.
  // The GitHub connection lives on project_repos / project_settings; which one
  // should count here is a product call, not a rename.
  'api/routes/inventory.ts|projects.github_app_installation_id':
    'needs a decision on the GitHub-connected source (project_repos or project_settings)',
  // report_groups has no fix link; the read fails and fix_id is always null,
  // which is also what a group with no fix returns. The right join (fix_attempts
  // by report?) needs its own change.
  'api/routes/sync.ts|report_groups.fix_id': 'no fix link on report_groups; needs a designed join',
}

function knownColumns(): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>()
  for (const [table, cols] of Object.entries(snapshot as Record<string, string[]>)) {
    out.set(table, new Set(cols))
  }
  for (const [table, { columns }] of Object.entries(PENDING_COLUMNS)) {
    const set = out.get(table) ?? new Set<string>()
    for (const c of columns) set.add(c)
    out.set(table, set)
  }
  return out
}

/**
 * Replace comments with spaces (newlines kept, so offsets and line numbers
 * survive). String and template contents are left as they are.
 */
function stripComments(src: string): string {
  let out = ''
  let i = 0
  while (i < src.length) {
    const ch = src[i]
    const next = src[i + 1]
    if (ch === '/' && next === '/') {
      while (i < src.length && src[i] !== '\n') {
        out += ' '
        i++
      }
      continue
    }
    if (ch === '/' && next === '*') {
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) {
        out += src[i] === '\n' ? '\n' : ' '
        i++
      }
      out += '  '
      i += 2
      continue
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      const end = skipString(src, i)
      out += src.slice(i, end)
      i = end
      continue
    }
    out += ch
    i++
  }
  return out
}

/** Index just past the string or template literal that starts at `start`. */
function skipString(src: string, start: number): number {
  const quote = src[start]
  let i = start + 1
  while (i < src.length) {
    const ch = src[i]
    if (ch === '\\') {
      i += 2
      continue
    }
    if (ch === quote) return i + 1
    if (quote !== '`' && ch === '\n') return i // unterminated: give up at the line end
    if (quote === '`' && ch === '$' && src[i + 1] === '{') {
      i = skipBalanced(src, i + 1)
      continue
    }
    i++
  }
  return i
}

/** Index just past the bracket group that opens at `open` (`(`, `[` or `{`). */
function skipBalanced(src: string, open: number): number {
  let depth = 0
  let i = open
  while (i < src.length) {
    const ch = src[i]
    if (ch === "'" || ch === '"' || ch === '`') {
      i = skipString(src, i)
      continue
    }
    if (ch === '(' || ch === '[' || ch === '{') depth++
    else if (ch === ')' || ch === ']' || ch === '}') {
      depth--
      if (depth === 0) return i + 1
    }
    i++
  }
  return i
}

/**
 * Index of the `.select(` that belongs to the chain starting at `from`
 * (just past `.from('t')`), or -1. The chain ends at a depth-0 `,` `;` `:`
 * `??`, an unmatched closer, a new statement on the next line, or another
 * `.from(`.
 */
function findChainSelect(src: string, from: number): number {
  let i = from
  while (i < src.length) {
    const ch = src[i]
    if (ch === "'" || ch === '"' || ch === '`') return -1 // a bare string ends the chain
    if (ch === '(' || ch === '[' || ch === '{') {
      i = skipBalanced(src, i)
      continue
    }
    if (ch === ')' || ch === ']' || ch === '}' || ch === ',' || ch === ';' || ch === ':') return -1
    if (ch === '?' && src[i + 1] !== '.') return -1
    if (ch === '\n') {
      const rest = /^\s*(\S)/.exec(src.slice(i, i + 400))
      if (!rest || (rest[1] !== '.' && rest[1] !== '?')) return -1
    }
    if (ch === '.') {
      if (src.startsWith('.select(', i)) return i
      if (src.startsWith('.from(', i)) return -1
    }
    i++
  }
  return -1
}

/** The string literal passed to `.select(` at `at`, or null if it is not a plain literal. */
function selectLiteral(src: string, at: number): { text: string; offset: number } | null {
  let i = at + '.select('.length
  while (/\s/.test(src[i] ?? '')) i++
  const quote = src[i]
  if (quote !== "'" && quote !== '"' && quote !== '`') return null
  const end = skipString(src, i)
  const text = src.slice(i + 1, end - 1)
  if (quote === '`' && text.includes('${')) return null
  let j = end
  while (/\s/.test(src[j] ?? '')) j++
  if (src[j] !== ',' && src[j] !== ')') return null // e.g. 'a' + b
  return { text, offset: i + 1 }
}

/** Split on commas outside parentheses. */
function splitTopLevel(list: string): Array<{ item: string; offset: number }> {
  const out: Array<{ item: string; offset: number }> = []
  let depth = 0
  let start = 0
  for (let i = 0; i <= list.length; i++) {
    const ch = list[i]
    if (ch === '(') depth++
    else if (ch === ')') depth--
    else if ((ch === ',' && depth === 0) || i === list.length) {
      out.push({ item: list.slice(start, i), offset: start })
      start = i + 1
    }
  }
  return out
}

/**
 * The base column a select item reads, or null when the item is not a plain
 * column (`*`, an embed `rel(...)`, an aggregate `col.count()`, a spread).
 */
function baseColumn(raw: string): string | null {
  let item = raw.trim()
  if (!item || item.startsWith('...')) return null
  if (item.includes('(')) return null
  const alias = /^[A-Za-z0-9_]+:(?!:)(.*)$/s.exec(item)
  if (alias) item = alias[1].trim()
  item = item.split('::')[0].trim()
  const arrow = item.indexOf('->')
  if (arrow !== -1) item = item.slice(0, arrow).trim()
  if (item === '*') return null
  item = item.replace(/^"(.*)"$/, '$1')
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(item) ? item : null
}

interface SelectSite {
  table: string
  select: string
  /** Each plain column with its offset in the file. */
  columns: Array<{ name: string; offset: number }>
  offset: number
}

/** Every `.from('<table>')…select('<literal>')` chain in `source`. */
function findSelects(source: string): { sites: SelectSite[]; nonLiteral: number } {
  const src = stripComments(source)
  const sites: SelectSite[] = []
  let nonLiteral = 0
  const re = /\.from\(\s*(['"])([A-Za-z0-9_]+)\1\s*\)/g
  for (let m = re.exec(src); m; m = re.exec(src)) {
    const before = src.slice(Math.max(0, m.index - 200), m.index)
    if (/storage\s*$/.test(before)) continue // storage bucket, not a table
    if (/\.schema\(\s*['"][^'"]*['"]\s*\)\s*$/.test(before)) continue // another schema
    const at = findChainSelect(src, m.index + m[0].length)
    if (at === -1) continue
    const lit = selectLiteral(src, at)
    if (!lit) {
      nonLiteral++
      continue
    }
    const columns: SelectSite['columns'] = []
    for (const { item, offset } of splitTopLevel(lit.text)) {
      const name = baseColumn(item)
      if (name) columns.push({ name, offset: lit.offset + offset + (item.length - item.trimStart().length) })
    }
    sites.push({ table: m[2], select: lit.text, columns, offset: lit.offset })
  }
  return { sites, nonLiteral }
}

const COLUMN_METHODS = new Set(['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'like', 'ilike', 'is', 'in', 'not', 'contains', 'containedBy', 'overlaps', 'filter', 'textSearch', 'order'])

/** The column each filter and sort in a `.from('<table>')` chain names as a plain string. */
function findFilters(source: string): Array<{ table: string; column: string; offset: number }> {
  const src = stripComments(source)
  const out: Array<{ table: string; column: string; offset: number }> = []
  const re = /\.from\(\s*(['"])([A-Za-z0-9_]+)\1\s*\)/g
  for (let m = re.exec(src); m; m = re.exec(src)) {
    const before = src.slice(Math.max(0, m.index - 200), m.index)
    if (/storage\s*$/.test(before) || /\.schema\(\s*['"][^'"]*['"]\s*\)\s*$/.test(before)) continue
    let i = m.index + m[0].length
    for (;;) {
      const call = /^\s*\??\.([A-Za-z]+)(?:<[^()]*>)?(?=\()/.exec(src.slice(i, i + 400))
      if (!call || call[1] === 'from') break
      const open = i + call[0].length
      const end = skipBalanced(src, open)
      const args = src.slice(open + 1, end - 1)
      const first = /^\s*(['"])([^'"]*)\1\s*(?:,|$)/.exec(args)
      // A dot names an embedded table's column; so does the referencedTable option of a sort.
      if (COLUMN_METHODS.has(call[1]) && first && !first[2].includes('.') && !/\b(?:referencedTable|foreignTable)\b/.test(args)) {
        const column = baseColumn(first[2])
        if (column) out.push({ table: m[2], column, offset: open + 1 })
      }
      i = end
    }
  }
  return out
}

function lineOf(src: string, offset: number): number {
  let line = 1
  for (let i = 0; i < offset && i < src.length; i++) if (src[i] === '\n') line++
  return line
}

function functionSources(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const name = entry.name
    if (name === 'node_modules' || name === '__tests__' || name === 'tests') continue
    const path = join(dir, name)
    if (entry.isDirectory()) out.push(...functionSources(path))
    else if (entry.isFile() && name.endsWith('.ts') && !/\.(test|spec)\.ts$/.test(name)) out.push(path)
  }
  return out
}

describe('select parser', () => {
  it('reads aliases, casts and JSON paths as their base column', () => {
    expect(baseColumn('ts:detected_at')).toBe('detected_at')
    expect(baseColumn(' url:environment->>url')).toBe('environment')
    expect(baseColumn('environment->x->>y')).toBe('environment')
    expect(baseColumn('score::text')).toBe('score')
    expect(baseColumn('n:score::int')).toBe('score')
    expect(baseColumn('"quoted"')).toBe('quoted')
  })

  it('skips stars, embeds, aggregates and spreads', () => {
    expect(baseColumn('*')).toBeNull()
    expect(baseColumn('projects(name)')).toBeNull()
    expect(baseColumn('owner:users!fk_owner(id, email)')).toBeNull()
    expect(baseColumn('id.count()')).toBeNull()
    expect(baseColumn('...projects(name)')).toBeNull()
    expect(baseColumn('')).toBeNull()
  })

  it('finds the select of each chain, across lines and in Promise.all items', () => {
    const src = [
      'const [a, b] = await Promise.all([',
      "  db.from('t1')",
      "    .select('id, name, rel(x, y)')",
      "    .eq('id', 1),",
      "  cond ? db.from('t2').select(`a,",
      "  b`) : Promise.resolve(null),",
      '])',
      "// db.from('t3').select('commented_out')",
      "const s = storage.from('bucket').list('x')",
      "await db.schema('other').from('t4').select('z')",
      "await db.from('t5').insert(row).select('id')",
      "await db.from('t6').select(cols)",
      "await db.from('t7').select('a' + extra)",
      "await db.from('t8').select(`${x}, y`)",
      "await db.from('t9').update(x)",
      "const q = db.from('t10')",
      "const r = other.select('not_t10')",
    ].join('\n')
    const { sites, nonLiteral } = findSelects(src)
    expect(sites.map((s) => [s.table, s.columns.map((c) => c.name)])).toEqual([
      ['t1', ['id', 'name']],
      ['t2', ['a', 'b']],
      ['t5', ['id']],
    ])
    expect(nonLiteral).toBe(3)
    expect(lineOf(src, sites[1].columns[1].offset)).toBe(6)
  })
})

describe('filter and sort parser', () => {
  it('reads each literal column, and skips embedded tables and other schemas', () => {
    const src = [
      "await db.from('t1').select('id').eq('a', 1)",
      "  // .eq('commented_out', 1)",
      "  .is('b', null).in(\"c\", ids.map((x) => x.id)).order('d', { ascending: false }).maybeSingle()",
      "await db.from('t2').update({ x: 1 }).eq('environment->>url', u).not('e', 'is', null)",
      "await db.from('t3').select('id, rel!inner(x)').is('rel.x', null).order('y', { referencedTable: 'rel' }).eq(name, 1)",
      "await db.schema('other').from('t4').select('z').eq('f', 1)",
      "db.from('t5').select('id'); other.eq('g', 1)",
    ].join('\n')
    expect(findFilters(src).map((f) => `${f.table}.${f.column}`)).toEqual(['t1.a', 't1.b', 't1.c', 't1.d', 't2.environment', 't2.e'])
  })
})

/**
 * Tables a select reads that are not in the snapshot, each with why that is fine (or why it
 * is a known bug left for its own fix). Any other table outside the snapshot fails: until
 * 2026-12-05 they were only logged, and a count from a table that does not exist (`fixes`
 * in sync.ts, select('*') so no column to check) made GET /v1/sync/stats answer 500 every time.
 */
const OUTSIDE_SNAPSHOT: Record<string, string> = {
  // information_schema.columns (the snapshot source) does not list materialized views.
  intelligence_benchmarks_mv: 'materialized view',
  qa_platform_rollup_24h: 'materialized view',
  qa_story_coverage_24h: 'materialized view',
  // Read with a client on the kensaurus-shared database, not this one (kensaurus-spine/price.ts).
  kensaurus_model_prices: 'kensaurus-shared database',
  // fine-tune.ts labelled_judge_only reads a table that does not exist; judge agreement lives in
  // classification_evaluations.classification_agreed, but every agreed id through .in() outgrows
  // the URL: it needs a project filter and a join or RPC, not a rename.
  judge_results: 'missing table; labelled_judge_only needs a designed read',
  // Remove once the migration is live and fixtures/public-columns.json is refreshed.
  user_notice_settings: 'new table in 20261225120000_user_notice_settings, not live yet',
  project_videos: 'new table in 20261222100000_project_videos, not live yet',
  project_video_voices: 'new table in 20261222140000_project_video_voices, not live yet',
  ci_step_marks: 'new table in 20261224210000_ci_step_marks, not live yet',
  ci_commit_trees: 'new table in 20261227130000_ci_upkeep_looks, not live yet',
  ci_upkeep_answers: 'new table in 20261227130000_ci_upkeep_looks, not live yet',
}

describe('Edge Function selects name columns that exist', () => {
  it('every literal filter and sort column is in the public schema snapshot', () => {
    const known = knownColumns()
    const findings: string[] = []
    let checked = 0
    for (const path of functionSources(FUNCTIONS_DIR)) {
      const src = readFileSync(path, 'utf8')
      if (!src.includes('.from(')) continue
      for (const f of findFilters(src)) {
        const cols = known.get(f.table)
        if (!cols) continue // the test below fails on an unknown table
        checked++
        if (!cols.has(f.column)) findings.push(`${relative(FUNCTIONS_DIR, path).replace(/\\/g, '/')}:${lineOf(src, f.offset)} ${f.table}.${f.column}`)
      }
    }
    // The scan must actually see the code, or a parser break would pass silently.
    expect(checked).toBeGreaterThan(5000)
    expect(findings, 'These filters or sorts name a column the database does not have, so the whole query fails.').toEqual([])
  })

  it('every literal select column is in the public schema snapshot', () => {
    const known = knownColumns()
    const findings: string[] = []
    const allowed = new Set<string>()
    const skippedTables = new Map<string, number>()
    let checked = 0
    let nonLiteral = 0

    for (const path of functionSources(FUNCTIONS_DIR)) {
      const src = readFileSync(path, 'utf8')
      if (!src.includes('.from(')) continue
      const rel = relative(FUNCTIONS_DIR, path).replace(/\\/g, '/')
      const found = findSelects(src)
      nonLiteral += found.nonLiteral
      for (const site of found.sites) {
        const cols = known.get(site.table)
        if (!cols) {
          skippedTables.set(site.table, (skippedTables.get(site.table) ?? 0) + 1)
          continue
        }
        checked++
        for (const col of site.columns) {
          if (cols.has(col.name)) continue
          const key = `${rel}|${site.table}.${col.name}`
          if (ALLOWLIST[key]) {
            allowed.add(key)
            continue
          }
          findings.push(`${rel}:${lineOf(src, col.offset)} ${site.table}.${col.name}`)
        }
      }
    }

    const skippedCount = [...skippedTables.values()].reduce((a, b) => a + b, 0)
    console.info(
      `[schema-select-columns] checked ${checked} selects; skipped ${skippedCount} on ` +
        `${skippedTables.size} tables outside the snapshot (${[...skippedTables.keys()].sort().join(', ')}); ` +
        `${nonLiteral} non-literal selects not checked`,
    )

    // A table outside the snapshot must be a known one: an unknown name is a table that does not exist.
    expect(
      [...skippedTables.keys()].filter((t) => !OUTSIDE_SNAPSHOT[t]).sort(),
      'These selects read a table that is not in the public schema snapshot. Fix the table name, ' +
        'or add it to OUTSIDE_SNAPSHOT with the reason (or refresh fixtures/public-columns.json).',
    ).toEqual([])
    expect(Object.keys(OUTSIDE_SNAPSHOT).filter((t) => !skippedTables.has(t)).sort()).toEqual([])
    // The scan must actually see the code, or a parser break would pass silently.
    expect(checked).toBeGreaterThan(500)
    // An allowlist entry that no longer matches anything is stale: remove it.
    expect(Object.keys(ALLOWLIST).filter((k) => !allowed.has(k))).toEqual([])
    expect(
      findings,
      'These selects name a column the database does not have. Fix the select, or, when a ' +
        'migration in this branch adds the column and is not live yet, add it to PENDING_COLUMNS ' +
        '(or refresh fixtures/public-columns.json after the deploy).',
    ).toEqual([])
  })
})
