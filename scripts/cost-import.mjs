#!/usr/bin/env node
/**
 * scripts/cost-import.mjs — the cost importer for the break-even card (ADR 0098).
 *
 * Reads what your apps actually use with YOUR credentials, on your machine or
 * in your CI, and posts it to Mushi. Mushi never holds these credentials.
 *
 *   Supabase    Management API (SUPABASE_ACCESS_TOKEN): each organization's
 *               plan, each project's compute add-on, and the bytes each app's
 *               tables and storage buckets take, so a project shared by several
 *               apps is split by measured bytes.
 *   GitHub      Actions billing usage (`gh api /users/<user>/settings/billing/usage`),
 *               net of included minutes, per repository → a bill per app.
 *   Sentry      Accepted error events per Sentry project, 30 days
 *               (SENTRY_AUTH_TOKEN) → the plan price split by event share.
 *   AWS         Cost Explorer (`aws ce`, your profile) by the `project` cost
 *               allocation tag → a bill per app. Before the tag has data, the
 *               30-day cost per service, with S3 split by bucket bytes.
 *   App usage   Your own per-user AI usage table (SQL in your config, run
 *               read-only through the Management API) → the variable cost per
 *               active user: median and p90, tokens × list price.
 *   Fixed       Subscriptions you list in the config (a crawler plan, domains).
 *
 * Real billed amounts (GitHub, AWS by tag) go to the bill import
 * (POST /v1/admin/orgs/:orgId/spend/imports), so the Spend tab shows them too.
 * Estimates and measured usage × price go to the cost lines
 * (POST /v1/admin/orgs/:orgId/break-even/lines), each with its formula,
 * inputs, source, confidence and share.
 *
 * Usage:
 *   node scripts/cost-import.mjs --org <orgId> --config <private.json> [--only supabase,github,sentry,aws,usage,fixed]
 *                                [--dry-run --out <file.json>] [--sources <sources.json>]
 *
 * Env: MUSHI_API_KEY (an account-level key with mcp:write, owner or admin),
 *      MUSHI_API_URL (default https://dxptnwrhwsqckaftyymj.supabase.co/functions/v1/api),
 *      SUPABASE_ACCESS_TOKEN, SENTRY_AUTH_TOKEN, SENTRY_HOST (default https://sentry.io).
 * The config holds your app ↔ table, bucket, tag and repository mapping; keep it
 * outside the repository. See apps/docs/content/operating/cost-importer.mdx and
 * scripts/cost-import.example.json.
 *
 * It never prints a credential, and under CI it prints counts, not amounts.
 */

import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { MODEL_PRICES, priceTokens } from './lib/model-prices.mjs'

const LIST = {
  supabasePro: 25,
  supabaseComputeCredit: 10,
  supabaseMicro: 10,
  sentryTeam: 26,
  s3StandardGbMonth: 0.025,
}
const DAY_MS = 86_400_000
const WINDOW_DAYS = 30
const READ_ONLY = true
const MAX_LINES_PER_POST = 500

/** Keep a line inside the route's limits (label 120, formula 500 characters). */
export function clampLine(l) {
  return { ...l, label: String(l.label).slice(0, 120), formula: String(l.formula).slice(0, 500) }
}

export function parseArgs(argv) {
  const out = { only: null, dryRun: false }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    const next = () => argv[++i]
    if (a === '--org') out.org = next()
    else if (a === '--config') out.config = next()
    else if (a === '--only') out.only = new Set(next().split(',').map((s) => s.trim()).filter(Boolean))
    else if (a === '--dry-run') out.dryRun = true
    else if (a === '--out') out.out = next()
    else if (a === '--sources') out.sources = next()
    else if (a === '--help' || a === '-h') out.help = true
    else throw new Error(`Unknown argument: ${a}`)
  }
  return out
}

const round = (n, d = 4) => Math.round(n * 10 ** d) / 10 ** d
const iso = (d) => d.toISOString()

/** Median and p90 of a list of numbers (nearest-rank). */
export function quantiles(values) {
  const v = [...values].filter((n) => Number.isFinite(n)).sort((a, b) => a - b)
  if (v.length === 0) return { median: null, p90: null, n: 0 }
  const at = (q) => v[Math.min(v.length - 1, Math.max(0, Math.ceil(q * v.length) - 1))]
  return { median: at(0.5), p90: at(0.9), n: v.length }
}

/** Split a total by weights; with every weight 0, evenly. */
export function splitByWeight(total, weights) {
  const keys = Object.keys(weights)
  const sum = keys.reduce((n, k) => n + Math.max(0, weights[k]), 0)
  return Object.fromEntries(keys.map((k) => [k, sum > 0 ? (total * Math.max(0, weights[k])) / sum : total / keys.length]))
}

/** A CSV the bill import reads as `generic`: date, service, cost, quantity, unit, app. */
export function billCsv(rows) {
  const esc = (s) => (/[",\n]/.test(String(s)) ? `"${String(s).replace(/"/g, '""')}"` : String(s))
  return ['date,service,cost,quantity,unit,currency,app', ...rows.map((r) => [r.date, r.service, round(r.cost, 6), r.quantity ?? '', r.unit ?? '', 'USD', r.app].map(esc).join(','))].join('\n')
}

/** Supabase org cost: the plan base plus compute above the credit, spread over its projects by compute price. */
export function supabaseOrgCost(plan, computeByRef) {
  const refs = Object.keys(computeByRef)
  if (refs.length === 0) return {}
  if (plan === 'free') return Object.fromEntries(refs.map((r) => [r, { usd: 0, formula: 'Free plan: $0' }]))
  const sumCompute = refs.reduce((n, r) => n + computeByRef[r], 0)
  const overCredit = Math.max(0, sumCompute - LIST.supabaseComputeCredit)
  return Object.fromEntries(refs.map((r) => {
    const share = sumCompute > 0 ? computeByRef[r] / sumCompute : 1 / refs.length
    const usd = LIST.supabasePro / refs.length + overCredit * share
    return [r, { usd, formula: `$${LIST.supabasePro} ${plan} plan ÷ ${refs.length} project${refs.length === 1 ? '' : 's'} + (compute $${round(sumCompute, 2)} − $${LIST.supabaseComputeCredit} credit) × ${round(share * 100, 1)}% (this project's compute $${round(computeByRef[r], 2)})` }]
  }))
}

// ── Readers ────────────────────────────────────────────────────────────────

async function http(url, init = {}, what = url) {
  const res = await fetch(url, init)
  const text = await res.text()
  if (!res.ok) throw new Error(`${what}: HTTP ${res.status}`)
  return text ? JSON.parse(text) : null
}

function supabaseApi(token) {
  const base = 'https://api.supabase.com/v1'
  const h = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }
  return {
    get: (p) => http(`${base}${p}`, { headers: h }, `Supabase ${p.split('?')[0]}`),
    query: (ref, sql) => http(`${base}/projects/${ref}/database/query`, { method: 'POST', headers: h, body: JSON.stringify({ query: sql, read_only: READ_ONLY }) }, 'Supabase read-only query'),
  }
}

const TABLE_BYTES_SQL = `select n.nspname as schema, c.relname as name, pg_total_relation_size(c.oid)::bigint as bytes
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where c.relkind in ('r','p','m') and n.nspname = 'public'`
const BUCKET_BYTES_SQL = `select bucket_id, coalesce(sum((metadata->>'size')::bigint), 0)::bigint as bytes from storage.objects group by bucket_id`

async function collectSupabase(ctx) {
  const token = process.env.SUPABASE_ACCESS_TOKEN
  if (!token) return { notes: ['supabase: SUPABASE_ACCESS_TOKEN is not set; skipped.'] }
  const api = supabaseApi(token)
  const cfgApps = ctx.config.supabase?.apps ?? {}
  // App → ref: the config wins over Mushi's stored binding (a binding can be stale).
  const refOf = new Map()
  for (const a of ctx.apps) {
    const ref = cfgApps[a.slug]?.ref ?? a.supabaseRef
    if (ref) refOf.set(a.slug, ref)
  }
  const projects = await api.get('/projects')
  const byOrg = new Map()
  for (const p of projects) {
    const org = p.organization_slug ?? p.organization_id
    if (!byOrg.has(org)) byOrg.set(org, [])
    byOrg.get(org).push(p)
  }
  const lines = []
  const notes = []
  const extraComponents = []
  for (const [org, list] of byOrg) {
    let plan = 'pro'
    try {
      const o = await api.get(`/organizations/${org}`)
      plan = String(o?.plan ?? 'pro').toLowerCase()
    } catch (err) {
      notes.push(`supabase: plan of an organization could not be read (${err.message}); assumed pro.`)
    }
    const active = list.filter((p) => !/PAUSED|INACTIVE|REMOVED/i.test(String(p.status ?? '')))
    const compute = {}
    for (const p of active) {
      let usd = plan === 'free' ? 0 : LIST.supabaseMicro
      try {
        const add = await api.get(`/projects/${p.id ?? p.ref}/billing/addons`)
        const ci = (add?.selected_addons ?? []).find((x) => x.type === 'compute_instance')
        const amount = Number(ci?.variant?.price?.amount)
        if (Number.isFinite(amount)) usd = ci.variant.price.interval === 'hourly' ? amount * 730 : amount
      } catch (err) {
        notes.push(`supabase: compute of a project could not be read (${err.message}); Micro assumed.`)
      }
      compute[p.id ?? p.ref] = usd
    }
    const cost = supabaseOrgCost(plan, compute)
    for (const ref of Object.keys(cost)) {
      const apps = [...refOf].filter(([, r]) => r === ref).map(([slug]) => slug)
      const c = cost[ref]
      if (apps.length === 0) {
        lines.push({ projectId: null, component: `supabase.project.${ref.slice(0, 8)}`, vendor: 'supabase', label: 'Supabase project with no app in Mushi', monthlyUsd: c.usd, formula: c.formula, inputs: { plan }, source: 'measured', confidence: 'high', asOf: iso(ctx.now) })
        continue
      }
      // Split by the bytes each app's tables and buckets take. Bytes no app in
      // Mushi claims (another product, shared ops tables) stay a team line, so
      // the apps that are listed are not charged for them. A shared project is
      // never divided by the number of apps: with nothing to measure by, it
      // posts no app line and Mushi's own estimate (by table prefix, labelled
      // "share overstated" until prefixes are set) stays.
      const weights = Object.fromEntries(apps.map((s) => [s, 0]))
      // Prefixes from the config, else the ones set on the break-even card.
      const prefixesOf = (s) => cfgApps[s]?.tablePrefixes ?? ctx.bySlug.get(s)?.tablePrefixes ?? []
      // A project one app has to itself is all that app's, prefixed or not.
      const measurable = apps.length > 1 && apps.some((s) => prefixesOf(s).length || (cfgApps[s]?.buckets ?? []).length)
      let basis = apps.length === 1 ? 'not shared' : null
      let otherBytes = 0
      let readFailed = false
      if (measurable) {
        try {
          const [tables, buckets] = await Promise.all([api.query(ref, TABLE_BYTES_SQL), api.query(ref, BUCKET_BYTES_SQL).catch(() => [])])
          for (const s of apps) {
            const prefixes = prefixesOf(s)
            const bucketIds = new Set(cfgApps[s]?.buckets ?? [])
            weights[s] += tables.filter((t) => prefixes.some((p) => String(t.name).startsWith(p))).reduce((n, t) => n + Number(t.bytes), 0)
            weights[s] += buckets.filter((b) => bucketIds.has(b.bucket_id)).reduce((n, b) => n + Number(b.bytes), 0)
          }
          const total = tables.reduce((n, t) => n + Number(t.bytes), 0) + buckets.reduce((n, b) => n + Number(b.bytes), 0)
          otherBytes = Math.max(0, total - Object.values(weights).reduce((n, w) => n + w, 0))
          if (Object.values(weights).some((w) => w > 0)) basis = 'measured: bytes of each app’s tables and storage buckets'
        } catch (err) {
          readFailed = true
          notes.push(`supabase: table sizes of a shared project could not be read (${err.message}); not split, so no app line was posted for it.`)
        }
      }
      if (basis === null) {
        // A read that failed has its own note; prefixes that match nothing get this one.
        if (measurable && !readFailed) notes.push(`supabase: the table prefixes and buckets of a project shared by ${apps.join(', ')} match nothing in it; not split, so no app line was posted for it.`)
        if (!measurable) notes.push(`supabase: a project shared by ${apps.join(', ')} has no table prefixes or buckets (config supabase.apps.<slug>.tablePrefixes, or the break-even card); not split, so no app line was posted for it.`)
        continue
      }
      if (otherBytes > 0) weights.__other = otherBytes
      const split = splitByWeight(c.usd, weights)
      const shared = Object.keys(weights).length > 1
      const shareOf = (k) => (shared ? { key: `supabase:${ref}`, fraction: round(c.usd > 0 ? split[k] / c.usd : 0, 6), basis, totalUsd: round(c.usd) } : null)
      for (const s of Object.keys(weights)) {
        const fraction = c.usd > 0 ? split[s] / c.usd : 1 / apps.length
        const formula = shared ? `${c.formula}, × ${round(fraction * 100, 1)}% share` : c.formula
        if (s === '__other') {
          extraComponents.push(`supabase.shared.${ref.slice(0, 8)}`)
          lines.push({ projectId: null, component: `supabase.shared.${ref.slice(0, 8)}`, vendor: 'supabase', label: 'Supabase project share no app in Mushi claims', monthlyUsd: round(split[s]), formula, inputs: { plan, bytes: otherBytes }, source: 'measured', confidence: 'high', asOf: iso(ctx.now), share: shareOf(s) })
          continue
        }
        const app = ctx.bySlug.get(s)
        if (!app) continue
        lines.push({
          projectId: app.projectId, component: 'supabase.project', vendor: 'supabase', label: 'Supabase project', monthlyUsd: round(split[s]),
          formula, inputs: { plan, bytes: weights[s] }, source: 'measured', confidence: basis.startsWith('measured') || !shared ? 'high' : 'medium', asOf: iso(ctx.now),
          share: shareOf(s),
        })
      }
    }
  }
  const visible = new Set(projects.map((p) => p.id ?? p.ref))
  const unseen = [...refOf].filter(([, r]) => !visible.has(r)).map(([slug]) => slug)
  if (unseen.length) notes.push(`supabase: ${unseen.length} app${unseen.length === 1 ? '' : 's'} (${unseen.join(', ')}) name a project this token cannot see; their estimate stays.`)
  return { lines, notes, components: ['supabase.project', ...extraComponents] }
}

function ghJson(path) {
  const out = execFileSync('gh', ['api', path], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 })
  return JSON.parse(out)
}

async function collectGithub(ctx) {
  const user = ctx.config.github?.user
  if (!user) return { notes: ['github: no github.user in the config; skipped.'] }
  const since = new Date(ctx.now.getTime() - WINDOW_DAYS * DAY_MS)
  const months = new Set([`${since.getUTCFullYear()}-${since.getUTCMonth() + 1}`, `${ctx.now.getUTCFullYear()}-${ctx.now.getUTCMonth() + 1}`])
  const items = []
  for (const m of months) {
    const [y, mo] = m.split('-')
    items.push(...(ghJson(`/users/${user}/settings/billing/usage?year=${y}&month=${mo}`).usageItems ?? []))
  }
  const repoToApp = new Map(ctx.apps.filter((a) => a.repo).map((a) => [a.repo.split('/')[1].toLowerCase(), a.slug]))
  for (const [repo, slug] of Object.entries(ctx.config.github?.repos ?? {})) repoToApp.set(repo.toLowerCase(), slug)
  const rows = []
  let unmapped = 0
  for (const it of items) {
    if (it.product !== 'actions' || new Date(it.date) < since) continue
    const net = Number(it.netAmount) || 0
    const slug = repoToApp.get(String(it.repositoryName ?? '').toLowerCase())
    if (!slug) {
      unmapped += net
      continue
    }
    rows.push({ date: String(it.date).slice(0, 10), service: `github:${it.sku ?? 'actions'}`, cost: net, quantity: Number(it.quantity) || 0, unit: it.unitType ?? '', app: slug })
  }
  const lines = unmapped > 0
    ? [{ projectId: null, component: 'github.actions.unmapped', vendor: 'github', label: 'GitHub Actions in repositories with no app', monthlyUsd: round(unmapped), formula: `Σ net Actions cost, ${WINDOW_DAYS} days, repositories not linked to an app`, source: 'measured', confidence: 'high', asOf: iso(ctx.now) }]
    : []
  return { lines, bills: rows.length ? [{ vendor: 'other', rows }] : [], notes: [`github: ${rows.length} billed usage rows across ${new Set(rows.map((r) => r.app)).size} apps.`], components: ['github.actions.unmapped'] }
}

async function collectSentry(ctx) {
  const token = process.env.SENTRY_AUTH_TOKEN
  const org = ctx.config.sentry?.org ?? ctx.apps.find((a) => a.sentry?.org)?.sentry.org
  if (!token || !org) return { notes: ['sentry: SENTRY_AUTH_TOKEN or the Sentry organization is missing; skipped.'] }
  const host = process.env.SENTRY_HOST ?? ctx.config.sentry?.host ?? 'https://sentry.io'
  const h = { Authorization: `Bearer ${token}` }
  const projects = await http(`${host}/api/0/organizations/${org}/projects/`, { headers: h }, 'Sentry projects')
  const slugOf = new Map(projects.map((p) => [String(p.id), p.slug]))
  const stats = await http(`${host}/api/0/organizations/${org}/stats_v2/?field=sum(quantity)&groupBy=project&category=error&outcome=accepted&statsPeriod=${WINDOW_DAYS}d`, { headers: h }, 'Sentry stats')
  const events = {}
  for (const g of stats?.groups ?? []) events[slugOf.get(String(g.by?.project)) ?? String(g.by?.project)] = Number(g.totals?.['sum(quantity)']) || 0
  const plan = Number(ctx.config.sentry?.planUsd ?? LIST.sentryTeam)
  const planSource = ctx.config.sentry?.planUsd ? 'measured' : 'list_price'
  const appOf = new Map()
  for (const a of ctx.apps) if (a.sentry?.project) appOf.set(a.sentry.project, a.slug)
  for (const [proj, slug] of Object.entries(ctx.config.sentry?.projects ?? {})) appOf.set(proj, slug)
  const weights = {}
  let unmappedEvents = 0
  for (const [proj, n] of Object.entries(events)) {
    const slug = appOf.get(proj)
    if (slug) weights[slug] = (weights[slug] ?? 0) + n
    else unmappedEvents += n
  }
  const mapped = Object.keys(weights)
  if (unmappedEvents > 0) weights.__unmapped = unmappedEvents
  // Apps with Sentry but no events in the window still share the plan at 0.
  for (const a of ctx.apps) if (a.sentry?.org === org && !(a.slug in weights)) weights[a.slug] = 0
  const split = splitByWeight(plan, weights)
  const total = Object.values(weights).reduce((n, w) => n + w, 0)
  const lines = []
  for (const [slug, usd] of Object.entries(split)) {
    const fraction = plan > 0 ? usd / plan : 0
    const share = { key: `sentry:${org}`, fraction: round(fraction, 6), basis: total > 0 ? `measured: accepted error events, ${WINDOW_DAYS} days` : 'even split (no events in the window)', totalUsd: plan }
    if (slug === '__unmapped') {
      lines.push({ projectId: null, component: 'sentry.plan.unmapped', vendor: 'sentry', label: 'Sentry projects with no app', monthlyUsd: round(usd), formula: `$${plan} plan × ${round(fraction * 100, 1)}% of events`, source: planSource, confidence: 'medium', asOf: iso(ctx.now), share })
      continue
    }
    const app = ctx.bySlug.get(slug)
    if (!app) continue
    lines.push({ projectId: app.projectId, component: 'sentry.plan', vendor: 'sentry', label: 'Sentry plan', monthlyUsd: round(usd), formula: `$${plan} plan × ${round(fraction * 100, 1)}% of accepted error events`, inputs: { events: weights[slug] ?? 0 }, source: planSource, confidence: planSource === 'measured' ? 'high' : 'medium', asOf: iso(ctx.now), share })
  }
  return { lines, notes: [`sentry: ${mapped.length} apps with events.`], components: ['sentry.plan', 'sentry.plan.unmapped'] }
}

function awsJson(args) {
  return JSON.parse(execFileSync('aws', [...args, '--output', 'json'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 }))
}

const AWS_COMPONENTS = ['aws.untagged', 'aws.s3', 'aws.other']

async function collectAws(ctx) {
  const cfg = ctx.config.aws ?? {}
  const tagKey = cfg.tagKey ?? 'project'
  const start = new Date(ctx.now.getTime() - WINDOW_DAYS * DAY_MS).toISOString().slice(0, 10)
  const end = ctx.now.toISOString().slice(0, 10)
  const ce = (groupBy) => awsJson(['ce', 'get-cost-and-usage', '--time-period', `Start=${start},End=${end}`, '--granularity', 'DAILY', '--metrics', 'UnblendedCost', '--group-by', groupBy])
  const byTag = ce(`Type=TAG,Key=${tagKey}`)
  const tagToApp = new Map(Object.entries(cfg.tagToApp ?? {}))
  for (const a of ctx.apps) if (!tagToApp.has(a.slug)) tagToApp.set(a.slug, a.slug)
  const rows = []
  let tagged = 0
  let untagged = 0
  for (const day of byTag.ResultsByTime ?? []) {
    for (const g of day.Groups ?? []) {
      const value = String(g.Keys?.[0] ?? '').replace(`${tagKey}$`, '')
      const usd = Number(g.Metrics?.UnblendedCost?.Amount) || 0
      const slug = value ? tagToApp.get(value) : null
      if (slug && ctx.bySlug.has(slug)) {
        tagged += usd
        rows.push({ date: day.TimePeriod.Start, service: `aws:${value}`, cost: usd, app: slug })
      } else untagged += usd
    }
  }
  if (tagged > 0) {
    const lines = untagged > 0 ? [{ projectId: null, component: 'aws.untagged', vendor: 'aws', label: `AWS spend with no app’s ${tagKey} tag`, monthlyUsd: round(untagged), formula: `Σ Cost Explorer UnblendedCost without a ${tagKey} tag of an app, ${WINDOW_DAYS} days`, source: 'measured', confidence: 'high', asOf: iso(ctx.now) }] : []
    return { lines, bills: [{ vendor: 'aws', rows }], notes: [`aws: billed by ${tagKey} tag for ${new Set(rows.map((r) => r.app)).size} apps.`], components: AWS_COMPONENTS }
  }
  // No tag data yet: the cost per service, S3 split by bucket bytes, the rest not tied to an app.
  const byService = ce('Type=DIMENSION,Key=SERVICE')
  const services = {}
  for (const day of byService.ResultsByTime ?? []) for (const g of day.Groups ?? []) services[g.Keys[0]] = (services[g.Keys[0]] ?? 0) + (Number(g.Metrics?.UnblendedCost?.Amount) || 0)
  const lines = []
  const bucketApp = cfg.buckets ?? {}
  const s3Total = services['Amazon Simple Storage Service'] ?? 0
  if (s3Total > 0 && Object.keys(bucketApp).length) {
    const weights = {}
    const until = ctx.now.toISOString()
    const from = new Date(ctx.now.getTime() - 3 * DAY_MS).toISOString()
    for (const [bucket, slug] of Object.entries(bucketApp)) {
      try {
        const r = awsJson(['cloudwatch', 'get-metric-statistics', '--namespace', 'AWS/S3', '--metric-name', 'BucketSizeBytes', '--dimensions', `Name=BucketName,Value=${bucket}`, 'Name=StorageType,Value=StandardStorage', '--start-time', from, '--end-time', until, '--period', '86400', '--statistics', 'Average', '--region', cfg.region ?? 'ap-northeast-1'])
        const last = (r.Datapoints ?? []).sort((a, b) => String(b.Timestamp).localeCompare(String(a.Timestamp)))[0]
        weights[slug] = (weights[slug] ?? 0) + (Number(last?.Average) || 0)
      } catch {
        weights[slug] = weights[slug] ?? 0
      }
    }
    const split = splitByWeight(s3Total, weights)
    const total = Object.values(weights).reduce((n, w) => n + w, 0)
    for (const [slug, usd] of Object.entries(split)) {
      const app = ctx.bySlug.get(slug)
      if (!app) continue
      lines.push({ projectId: app.projectId, component: 'aws.s3', vendor: 'aws', label: 'AWS S3', monthlyUsd: round(usd), formula: `S3 $${round(s3Total, 2)} (Cost Explorer, ${WINDOW_DAYS} days) × this app’s share of bucket bytes`, inputs: { bytes: weights[slug] }, source: 'measured', confidence: 'medium', asOf: iso(ctx.now), share: { key: 'aws:s3', fraction: round(s3Total > 0 ? usd / s3Total : 0, 6), basis: total > 0 ? 'measured: CloudWatch bucket bytes' : 'even split (no bucket sizes)', totalUsd: round(s3Total) } })
    }
    delete services['Amazon Simple Storage Service']
  }
  // Every other service in one line (its breakdown in the inputs), so a later run
  // that has tag data replaces it by name.
  const other = Object.entries(services).filter(([, usd]) => usd >= 0.005).sort((a, b) => b[1] - a[1])
  if (other.length) {
    const usd = other.reduce((n, [, v]) => n + v, 0)
    lines.push({ projectId: null, component: 'aws.other', vendor: 'aws', label: 'AWS, not split by app yet', monthlyUsd: round(usd), formula: `Σ Cost Explorer UnblendedCost of ${other.length} services, ${WINDOW_DAYS} days; split by app once the ${tagKey} tag has data`, inputs: Object.fromEntries(other.slice(0, 30).map(([svc, v]) => [svc.slice(0, 60), round(v, 2)])), source: 'measured', confidence: 'high', asOf: iso(ctx.now) })
  }
  return { lines, notes: [`aws: no ${tagKey} tag data yet; ${Object.keys(services).length} services read.`], components: AWS_COMPONENTS }
}

async function collectUsage(ctx) {
  const token = process.env.SUPABASE_ACCESS_TOKEN
  const list = ctx.config.appUsage ?? []
  if (!list.length) return { notes: ['usage: no appUsage in the config; skipped.'] }
  if (!token) return { notes: ['usage: SUPABASE_ACCESS_TOKEN is not set; skipped.'] }
  const api = supabaseApi(token)
  const lines = []
  const notes = []
  for (const u of list) {
    const app = ctx.bySlug.get(u.app)
    if (!app) {
      notes.push(`usage: an appUsage entry names an app that is not in the team; skipped.`)
      continue
    }
    const rows = await api.query(u.supabaseRef, u.sql)
    const perUser = new Map()
    let unpriced = 0
    let calls = 0
    for (const r of rows) {
      const usd = priceTokens(r.model, r.input_tokens, r.output_tokens)
      const n = Number(r.calls ?? 1) || 1
      calls += n
      // A call on a model with no token price here (speech, images, a new model) costs
      // something this line cannot see: it is counted, and it lowers the confidence.
      if (usd === null) {
        if (r.model) unpriced += n
        perUser.set(r.user_id, perUser.get(r.user_id) ?? 0)
        continue
      }
      perUser.set(r.user_id, (perUser.get(r.user_id) ?? 0) + usd)
    }
    const q = quantiles([...perUser.values()])
    if (q.n === 0) {
      notes.push(`usage: no rows for one app in the window.`)
      continue
    }
    lines.push({
      projectId: app.projectId, component: 'variable.llm', vendor: 'llm_provider', label: 'AI per active user', monthlyUsd: round(q.median, 6), p90Usd: round(q.p90, 6),
      formula: `Median over ${q.n} active users of Σ input × input price + output × output price, ${WINDOW_DAYS} days (list prices of ${Object.keys(MODEL_PRICES).length} models)${unpriced ? `; ${unpriced} of ${calls} calls are on models with no token price here (speech, images) and are not counted` : ''}`,
      inputs: { users: q.n, calls, unpricedCalls: unpriced, meanUsd: round([...perUser.values()].reduce((n, v) => n + v, 0) / q.n, 6) }, source: 'measured', confidence: unpriced === 0 ? 'high' : unpriced / calls > 0.5 ? 'low' : 'medium', asOf: iso(ctx.now),
    })
  }
  return { lines, notes, components: ['variable.llm'] }
}

async function collectFixed(ctx) {
  const lines = []
  for (const f of ctx.config.fixed ?? []) {
    const app = f.app ? ctx.bySlug.get(f.app) : null
    if (f.app && !app) continue
    lines.push({ projectId: app?.projectId ?? null, component: f.component, vendor: f.vendor, label: f.label, monthlyUsd: Number(f.monthlyUsd), formula: f.formula ?? 'From your config', source: f.source ?? 'list_price', confidence: f.confidence ?? 'high', asOf: iso(ctx.now), share: f.share ?? null })
  }
  return { lines, notes: [`fixed: ${lines.length} lines from the config.`], components: (ctx.config.fixed ?? []).map((f) => f.component) }
}

const COLLECTORS = { supabase: collectSupabase, github: collectGithub, sentry: collectSentry, aws: collectAws, usage: collectUsage, fixed: collectFixed }

// ── Mushi ──────────────────────────────────────────────────────────────────

function mushi() {
  const base = (process.env.MUSHI_API_URL ?? 'https://dxptnwrhwsqckaftyymj.supabase.co/functions/v1/api').replace(/\/$/, '')
  const key = process.env.MUSHI_API_KEY
  const h = { 'Content-Type': 'application/json', ...(key ? { 'X-Mushi-Api-Key': key } : {}) }
  return {
    hasKey: !!key,
    get: (p) => http(`${base}${p}`, { headers: h }, `Mushi GET ${p.replace(/[0-9a-f-]{36}/g, ':id')}`),
    post: (p, body) => http(`${base}${p}`, { method: 'POST', headers: h, body: JSON.stringify(body) }, `Mushi POST ${p.replace(/[0-9a-f-]{36}/g, ':id')}`),
  }
}

export async function run(args, deps = { now: new Date() }) {
  if (!args.org) throw new Error('--org <orgId> is required')
  const config = args.config ? JSON.parse(readFileSync(args.config, 'utf8')) : {}
  const api = mushi()
  let sources
  if (args.sources) sources = JSON.parse(readFileSync(args.sources, 'utf8'))
  else {
    if (!api.hasKey) throw new Error('MUSHI_API_KEY is not set (or pass --sources for a dry run).')
    sources = (await api.get(`/v1/admin/orgs/${args.org}/break-even/sources`)).data
  }
  const apps = (sources.apps ?? []).map((a) => ({ ...a, slug: a.slug ?? a.name }))
  const ctx = { config, apps, bySlug: new Map(apps.map((a) => [a.slug, a])), now: deps.now }
  const enabled = Object.keys(COLLECTORS).filter((k) => !args.only || args.only.has(k))
  const lines = []
  const bills = []
  const notes = []
  const components = new Set()
  for (const k of enabled) {
    try {
      const r = await COLLECTORS[k](ctx)
      lines.push(...(r.lines ?? []))
      bills.push(...(r.bills ?? []))
      notes.push(...(r.notes ?? []))
      for (const c of r.components ?? []) components.add(c)
    } catch (err) {
      notes.push(`${k}: failed (${err.message}). Its lines were not posted, so older ones stay.`)
    }
  }
  const result = { organizationId: args.org, asOf: iso(deps.now), lines, bills: bills.map((b) => ({ vendor: b.vendor, rows: b.rows.length, csv: billCsv(b.rows) })), notes }
  if (args.dryRun) {
    if (args.out) writeFileSync(args.out, JSON.stringify(result, null, 2))
    return { ...result, posted: false }
  }
  if (!api.hasKey) throw new Error('MUSHI_API_KEY is not set.')
  for (const b of result.bills) {
    await api.post(`/v1/admin/orgs/${args.org}/spend/imports`, { vendor: b.vendor, csv: b.csv, filename: `cost-import-${result.asOf.slice(0, 10)}.csv` })
  }
  // The route removes the listed components' lines that the same post leaves out
  // (an app that left a shared project), so the replace only rides on a single post.
  const single = lines.length <= MAX_LINES_PER_POST
  if (!single) result.notes.push(`${lines.length} lines need several posts; older lines of these components were kept.`)
  for (let i = 0; i < lines.length; i += MAX_LINES_PER_POST) {
    await api.post(`/v1/admin/orgs/${args.org}/break-even/lines`, { lines: lines.slice(i, i + MAX_LINES_PER_POST).map(clampLine), ...(single && components.size ? { replaceComponents: [...components].slice(0, 100) } : {}) })
  }
  return { ...result, posted: true }
}

const isMain = process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/').split('/').pop())
if (isMain) {
  try {
    const args = parseArgs(process.argv.slice(2))
    if (args.help) {
      console.log(readFileSync(new URL(import.meta.url), 'utf8').split('*/')[0])
      process.exit(0)
    }
    const r = await run(args)
    const ci = !!process.env.CI
    for (const n of r.notes) console.log(`- ${n}`)
    console.log(`${r.posted ? 'Posted' : 'Dry run:'} ${r.lines.length} cost lines and ${r.bills.length} bills${ci ? '' : ` (${r.lines.filter((l) => !l.component.startsWith('variable.')).reduce((n, l) => n + l.monthlyUsd, 0).toFixed(2)} USD a month in fixed lines)`}.${args.out ? ` Written to ${args.out}.` : ''}`)
  } catch (err) {
    console.error(`cost-import: ${err.message}`)
    process.exit(1)
  }
}
