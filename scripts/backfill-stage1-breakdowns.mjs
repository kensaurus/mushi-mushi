#!/usr/bin/env node
/**
 * One-off, operator-run backfill of Stage 1's provisional experience breakdown (P0-1 of the
 * 2026-12-09 review, ADR 0131). Run it once, after fast-filter with the
 * `stage1_breakdown_backfill` mode is deployed.
 *
 * It re-runs ONLY the breakdown step on the last 7 days' reports that have none, with live Stage
 * 1's own input (the report itself, fast-filter/stage1-input.ts), through each app's own Stage 1
 * model and keys. Only the breakdown is written. Nothing else of fast-filter runs: no Slack, no
 * points, no dedup, no Stage 2.
 *
 * --redo (review r3 P0-1, 2026-12-10) reads again, from the report itself, the first reads the
 * extract-only backfill wrote before 2026-12-10 (last 30 days). Each write lands only while the
 * report still carries that same first read. No check findings are stamped in a redo.
 *
 * --redo-dead (review r7 S4, 2026-12-11) reads again every stored first read that names "Stuck, no
 * way forward" (`dead`, last 30 days), so border rule R1 (a workaround means not dead) is checked
 * on it with today's prompt. Same guard as --redo; a changed code keeps the old one in the
 * report's first-read history.
 *
 * Safe and idempotent:
 *   - each call to fast-filter handles at most 40 reports (default 25, 3 model calls at once), and
 *     the script stops after 500 reports in total or when the window is read to its end;
 *   - a report that already has a breakdown is skipped, and the write only lands while it still
 *     has none (a person's, a rule's or a diagnosis is never replaced);
 *   - apps with release flag ebt_v1 off, Signals, reports under a legal hold, and reports Stage 1
 *     sorted without a model are skipped;
 *   - the first call also stamps the window's check findings (security check, advisories, library
 *     updates) `none` by fixed rule, with no model call (up to 500; not counted in --max);
 *   - each call moves on with `before` (the oldest report it read), so a report the model could
 *     not code is not asked again in the same run.
 * The call goes out through `mushi.cron_http_post` (the internal auth the crons use; no service
 * key leaves the database), and its answer is read back from net._http_response.
 *
 * Usage (token from the environment, never printed):
 *   SUPABASE_ACCESS_TOKEN=... node scripts/backfill-stage1-breakdowns.mjs --project <ref> \
 *     [--app <project uuid>] [--limit 25] [--max 500] [--pause-ms 3000] [--dry] [--redo | --redo-dead]
 * --dry asks fast-filter to count what it would do, calls no model and writes nothing.
 *
 * One call by hand from the SQL editor instead:
 *   select mushi.cron_http_post('fast-filter', '{"mode":"stage1_breakdown_backfill","limit":25}'::jsonb, 150000);
 *   select status_code, content from net._http_response where id = <the id it returned>;
 */

export const MODE = 'stage1_breakdown_backfill'
/** fast-filter's own limits (_shared/stage1-breakdown-backfill.ts). */
export const LIMIT_MAX = 40
export const TOTAL_MAX = 500

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function parseArgs(argv) {
  const out = { project: '', app: null, limit: 25, max: TOTAL_MAX, pauseMs: 3000, dry: false, redo: false, redoDead: false }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--dry') out.dry = true
    else if (a === '--redo') out.redo = true
    else if (a === '--redo-dead') out.redoDead = true
    else if (a === '--project') out.project = argv[++i] ?? ''
    else if (a === '--app') out.app = argv[++i] ?? ''
    else if (a === '--limit') out.limit = Number(argv[++i])
    else if (a === '--max') out.max = Number(argv[++i])
    else if (a === '--pause-ms') out.pauseMs = Number(argv[++i])
    else throw new Error(`unknown argument ${a}`)
  }
  if (out.redo && out.redoDead) throw new Error('--redo and --redo-dead are separate runs: pass one')
  if (!/^[a-z0-9]{20}$/.test(out.project)) throw new Error('--project <20-character project ref> is required')
  if (out.app !== null && !UUID.test(out.app)) throw new Error('--app must be a project UUID')
  if (!Number.isInteger(out.limit) || out.limit < 1 || out.limit > LIMIT_MAX) throw new Error(`--limit must be 1..${LIMIT_MAX}`)
  if (!Number.isInteger(out.max) || out.max < 1 || out.max > TOTAL_MAX) throw new Error(`--max must be 1..${TOTAL_MAX}`)
  if (!Number.isFinite(out.pauseMs) || out.pauseMs < 0) throw new Error('--pause-ms must be 0 or more')
  return out
}

/** The body of one call. `limit` never takes the run past `max`. */
export function requestBody({ app, limit, dry, redo, redoDead }, before) {
  return {
    mode: MODE,
    ...(redo ? { redo: true } : {}),
    ...(redoDead ? { redoDead: true } : {}),
    ...(app ? { projectId: app } : {}),
    limit: Math.max(1, Math.min(limit, LIMIT_MAX)),
    ...(before ? { before } : {}),
    ...(dry ? { dryRun: true } : {}),
  }
}

/** The SQL that sends one call through the crons' internal auth. The body is JSON, quoted for SQL. */
export function sendSql(body) {
  const json = JSON.stringify(body).replace(/'/g, "''")
  return `select mushi.cron_http_post('fast-filter', '${json}'::jsonb, 150000) as id;`
}

export function responseSql(id) {
  const n = Number(id)
  if (!Number.isInteger(n) || n < 1) throw new Error('bad request id')
  return `select status_code, content::text as content, error_msg from net._http_response where id = ${n};`
}

/** Whether to make another call, from the last answer and the running total. */
export function shouldContinue(data, total, max) {
  if (!data || typeof data !== 'object') return false
  if (total >= max) return false
  return typeof data.nextBefore === 'string' && data.nextBefore.length > 0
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
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  let before = null
  let total = 0
  const sums = { scanned: 0, written: 0, changed: 0, noCode: 0, failed: 0, ruleWritten: 0 }
  for (let round = 1; ; round++) {
    const limit = Math.min(args.limit, args.max - total)
    const sent = await query(sendSql(requestBody({ ...args, limit }, before)))
    const id = sent?.[0]?.id
    if (!id) throw new Error('cron_http_post returned no request id (internal auth not configured?)')
    let answer = null
    for (let wait = 0; wait < 170 && !answer; wait += 5) {
      await sleep(5000)
      const rows = await query(responseSql(id))
      if (rows?.[0]) answer = rows[0]
    }
    if (!answer) throw new Error(`call ${round}: no answer after 170 s (request ${id})`)
    if (answer.status_code !== 200) throw new Error(`call ${round}: HTTP ${answer.status_code ?? '?'} ${String(answer.error_msg ?? answer.content ?? '').slice(0, 300)}`)
    const data = JSON.parse(answer.content)?.data
    for (const k of Object.keys(sums)) sums[k] += Number(data?.[k] ?? 0)
    total += Number(data?.scanned ?? 0)
    console.log(`call ${round}: read ${data?.scanned ?? 0}, ${args.dry ? 'would write' : 'wrote'} ${data?.written ?? 0}${args.redo || args.redoDead ? ` (code changed on ${data?.changed ?? 0})` : ''}, no code ${data?.noCode ?? 0}, failed ${data?.failed ?? 0}, check findings ${args.dry ? 'that would be stamped' : 'stamped'} by rule ${data?.ruleWritten ?? 0}, skipped ${JSON.stringify(data?.skipped ?? {})}`)
    if (!shouldContinue(data, total, args.max)) break
    before = data.nextBefore
    await sleep(args.pauseMs)
  }
  console.log(`total: read ${sums.scanned}, ${args.dry ? 'would write' : 'wrote'} ${sums.written}${args.redo || args.redoDead ? ` (code changed on ${sums.changed})` : ''}, no code ${sums.noCode}, failed ${sums.failed}, check findings ${args.dry ? 'that would be stamped' : 'stamped'} by rule ${sums.ruleWritten}`)
}

if (import.meta.url === `file://${process.argv[1]?.replace(/\\/g, '/')}` || process.argv[1]?.endsWith('backfill-stage1-breakdowns.mjs')) {
  main().catch((e) => {
    console.error(String(e?.message ?? e))
    process.exit(1)
  })
}
