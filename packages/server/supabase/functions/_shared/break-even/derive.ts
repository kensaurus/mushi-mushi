/**
 * FILE: packages/server/supabase/functions/_shared/break-even/derive.ts
 * PURPOSE: Build the break-even view of a team (ADR 0098) from what Mushi
 *          already reads, for any team: its metered AI spend, the spend
 *          ledger (provider AI, CI minutes, imported bills), connector
 *          snapshots (Supabase project, Sentry org, App Store and Play
 *          presence, RevenueCat and Stripe payers), the cost importer's
 *          measured lines, and the owners' overrides and prices.
 *
 * Nothing here calls a vendor. A read that fails makes its part `error` and
 * never a $0 or a 0 payers.
 */

import type { getServiceClient } from '../db.ts'
import { buildSpendLedger, type SpendLedgerResponse } from '../spend-ledger.ts'
import { appCost, calibrate, resolveLines, splitShared, type AppCost, type Calibration, type CostLine, type CostSource, type Confidence, type LineKind } from './lines.ts'
import { breakEven, combinePayers, type BreakEvenResult, type ChannelMix, type PayerSource, type PricePeriod } from './model.ts'
import { BENCHMARK_CATEGORIES, D35_BENCHMARK, isBenchmarkCategory, PRICES, type BenchmarkCategory, type ListPrice } from './vendor-fees.ts'
import type { StripeAppFacts } from '../connectors/stripe.ts'

type Db = ReturnType<typeof getServiceClient>

const round2 = (n: number) => Math.round(n * 100) / 100
const LEDGER_NOTE = 'last 30 days'

export interface AppInputs {
  priceUsd: number | null
  period: PricePeriod
  mix: ChannelMix
  /** False when the mix was guessed from the stores the app is in. */
  mixSet: boolean
  stripeFxShare: number
  category: BenchmarkCategory
  conversionOverride: number | null
  updatedAt: string | null
}

export interface BreakEvenApp {
  projectId: string
  name: string
  inputs: AppInputs
  cost: AppCost | null
  lines: CostLine[]
  superseded: Array<CostLine & { supersededBy: string }>
  result: BreakEvenResult
}

export interface BreakEvenResponse {
  organizationId: string
  asOf: string
  canEdit: boolean
  apps: BreakEvenApp[]
  unattributed: { lines: CostLine[]; usd: number }
  totals: {
    monthlyCostUsd: number
    /** Apps with at least one cost line. */
    appsWithCost: number
    /** Paying customers across the team (a shared source counted once); null when no source is read. */
    payersNow: number | null
    /** Sum of the targets of apps that have one. */
    target: number | null
    appsWithTarget: number
    appsNever: number
    appsNoPrice: number
    gapUsd: number | null
  }
  calibration: Calibration | null
  calibrationNote: string | null
  /** Read failures, named. */
  readErrors: string[]
  pricing: { fees: Record<string, ListPrice>; benchmark: Record<string, ListPrice> }
}

interface Row {
  [k: string]: unknown
}

interface ReadResult<T> {
  rows: T[]
  error: string | null
}

async function read<T>(what: string, q: PromiseLike<{ data: unknown; error: { message?: string } | null }>): Promise<ReadResult<T>> {
  try {
    const res = await q
    if (res.error) return { rows: [], error: `${what}: ${res.error.message ?? 'read failed'}` }
    return { rows: (res.data ?? []) as T[], error: null }
  } catch (err) {
    return { rows: [], error: `${what}: ${err instanceof Error ? err.message : String(err)}` }
  }
}

const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

/**
 * Which vendor a bill entry covers. Vercel, AWS and Supabase bills are their
 * own vendor. An "other" bill names its vendor in the service column as
 * `<vendor>:<item>` (the cost importer writes `github:actions_linux`); a
 * service without a prefix stays "other".
 */
export function billLineVendor(vendor: string, service: string): string {
  if (vendor !== 'other') return vendor
  const m = /^([a-z0-9_-]{2,40}):/i.exec(service.trim())
  return m ? m[1].toLowerCase() : 'other'
}

/** How a vendor id reads in a line label. */
const VENDOR_NAMES: Record<string, string> = { github: 'GitHub', aws: 'AWS', supabase: 'Supabase', sentry: 'Sentry', vercel: 'Vercel', anthropic: 'Anthropic', openai: 'OpenAI', apple: 'Apple', google: 'Google', revenuecat: 'RevenueCat', stripe: 'Stripe', cloudflare: 'Cloudflare' }

export const COMPONENT_LABELS: Record<string, string> = {
  'llm.mushi': 'Mushi AI on this app',
  'llm.provider': 'Your AI provider spend',
  'ci.github_actions': 'GitHub Actions minutes',
  'supabase.project': 'Supabase project',
  'sentry.plan': 'Sentry plan',
  'store.apple': 'Apple Developer Program',
  'store.google': 'Google Play registration',
  'revenuecat.fee': 'RevenueCat fee',
  'variable.llm': 'AI per payer',
}

function line(p: Partial<CostLine> & Pick<CostLine, 'projectId' | 'component' | 'vendor' | 'monthlyUsd' | 'formula' | 'source' | 'confidence' | 'asOf' | 'origin'>): CostLine {
  return {
    kind: 'fixed',
    label: COMPONENT_LABELS[p.component] ?? p.component,
    inputs: {},
    share: null,
    ...p,
    monthlyUsd: round2(p.monthlyUsd),
  }
}

/** Default channel mix: an even split across the stores the app is in; Stripe when it is in none. */
export function guessMix(present: { appStore: boolean; play: boolean; stripe: boolean }): ChannelMix {
  const any = present.appStore || present.play || present.stripe
  return { appStore: present.appStore ? 1 : 0, play: present.play ? 1 : 0, stripe: present.stripe || !any ? 1 : 0 }
}

interface RcFacts {
  rcProjectId?: string
  metrics?: { state: 'read'; items: Array<{ id: string; value: number }> } | { state: 'unknown'; reason: string }
}


export async function buildBreakEven(
  db: Db,
  input: { organizationId: string; projects: Array<{ id: string; name: string; slug: string | null }>; canEdit: boolean; now: Date },
): Promise<BreakEvenResponse> {
  const { organizationId, projects, now } = input
  const ids = projects.map((p) => p.id)
  const nowIso = now.toISOString()
  const sinceDay = new Date(now.getTime() - 30 * 86400_000).toISOString().slice(0, 10)
  const none = <T>(): Promise<ReadResult<T>> => Promise.resolve({ rows: [], error: null })
  const when = <T>(what: string, q: () => PromiseLike<{ data: unknown; error: { message?: string } | null }>) => (ids.length ? read<T>(what, q()) : none<T>())

  const [ledger, entries, snaps, rcInstances, stripeInstances, appInputs, orgInputs, storedLines, overrides] = await Promise.all([
    buildSpendLedger(db, { organizationId, projects: projects.map((p) => ({ id: p.id, name: p.name })), now }).catch((err) => ({ error: err instanceof Error ? err.message : String(err) }) as const),
    when<Row>('imported bills', () => db.from('spend_ledger_entries').select('project_id, vendor, service, amount_usd, day').eq('organization_id', organizationId).in('project_id', ids).gte('day', sinceDay).limit(20000)),
    when<Row>('connector snapshots', () =>
      db.from('connector_snapshots').select('kind, project_id, connector_instance_id, ok, error, observed_at, snapshot').in('project_id', ids).eq('is_current', true).in('kind', ['supabase', 'sentry', 'app_store_connect', 'play_console', 'revenuecat', 'stripe'])),
    read<Row>('RevenueCat connections', db.from('connector_instances').select('id, status').eq('organization_id', organizationId).eq('kind', 'revenuecat')),
    read<Row>('Stripe connections', db.from('connector_instances').select('id, status').eq('organization_id', organizationId).eq('kind', 'stripe')),
    when<Row>('break-even prices', () => db.from('break_even_app_inputs').select('*').eq('organization_id', organizationId).in('project_id', ids)),
    read<Row>('break-even team settings', db.from('break_even_org_inputs').select('*').eq('organization_id', organizationId).limit(1)),
    read<Row>('imported cost lines', db.from('cost_model_lines').select('*').eq('organization_id', organizationId).limit(5000)),
    read<Row>('cost overrides', db.from('cost_model_overrides').select('*').eq('organization_id', organizationId).limit(5000)),
  ])
  const readErrors = [entries, snaps, rcInstances, stripeInstances, appInputs, orgInputs, storedLines, overrides].map((r) => r.error).filter((e): e is string => !!e)
  const led: SpendLedgerResponse | null = 'apps' in ledger ? ledger : null
  if (!led) readErrors.push('spend ledger: could not be built')

  const binds = await (async () => {
    const instIds = [...rcInstances.rows, ...stripeInstances.rows].map((r) => String(r.id))
    if (instIds.length === 0) return { rows: [] as Row[], error: null }
    return read<Row>('payments bindings', db.from('connector_bindings').select('connector_instance_id, project_id, external_id').in('connector_instance_id', instIds))
  })()
  if (binds.error) readErrors.push(binds.error)

  const candidates: CostLine[] = []
  const snapOf = (kind: string, projectId: string) => snaps.rows.find((s) => s.kind === kind && s.project_id === projectId)
  const idSet = new Set(ids)

  // 1. From the spend ledger: Mushi AI, provider AI, CI minutes (estimator, measured).
  if (led) {
    for (const a of led.apps) {
      if (a.mushiLlm.state === 'ok' && (a.mushiLlm.usd ?? 0) > 0) {
        candidates.push(line({ projectId: a.projectId, component: 'llm.mushi', vendor: 'mushi', monthlyUsd: a.mushiLlm.usd ?? 0, formula: `Σ metered cost of ${a.mushiLlm.calls} Mushi AI call${a.mushiLlm.calls === 1 ? '' : 's'}, ${LEDGER_NOTE}`, inputs: { calls: a.mushiLlm.calls }, source: 'measured', confidence: 'high', asOf: nowIso, origin: 'estimator' }))
      }
      if (a.providerLlm.state === 'ok' && (a.providerLlm.usd ?? 0) > 0) {
        candidates.push(line({ projectId: a.projectId, component: 'llm.provider', vendor: 'llm_provider', monthlyUsd: a.providerLlm.usd ?? 0, formula: `Provider cost report for this app's bound project, ${LEDGER_NOTE}`, source: 'measured', confidence: 'high', asOf: nowIso, origin: 'estimator' }))
      }
      if (a.ci.state === 'ok' && a.ci.minutes !== null) {
        candidates.push(line({ projectId: a.projectId, component: 'ci.github_actions', vendor: 'github', monthlyUsd: a.ci.usd ?? 0, formula: `${a.ci.minutes} billable Linux-equivalent minutes × $${PRICES.githubLinuxMinute.value} (${LEDGER_NOTE}; self-hosted and public-repo minutes are free)`, inputs: { minutes: a.ci.minutes, runs: a.ci.runs }, source: 'measured', confidence: 'medium', asOf: nowIso, origin: 'estimator' }))
      }
    }
  }

  // 2. Imported bills: one line per app and vendor they cover.
  const billSum = new Map<string, { projectId: string; vendor: string; usd: number; services: Set<string>; lastDay: string }>()
  for (const e of entries.rows) {
    const pid = String(e.project_id)
    const v = billLineVendor(String(e.vendor), String(e.service ?? ''))
    const k = `${pid}|${v}`
    const cur = billSum.get(k) ?? { projectId: pid, vendor: v, usd: 0, services: new Set<string>(), lastDay: '' }
    cur.usd += num(e.amount_usd) ?? 0
    if (e.service) cur.services.add(String(e.service))
    if (String(e.day) > cur.lastDay) cur.lastDay = String(e.day)
    billSum.set(k, cur)
  }
  for (const b of billSum.values()) {
    candidates.push(line({ projectId: b.projectId, component: `bill.${b.vendor}`, vendor: b.vendor, label: `${VENDOR_NAMES[b.vendor] ?? b.vendor} bill (imported)`, monthlyUsd: b.usd, formula: `Σ imported ${b.vendor} bill rows, ${LEDGER_NOTE}${b.services.size ? ` (${[...b.services].slice(0, 4).join(', ')})` : ''}`, source: 'bill', confidence: 'high', asOf: `${b.lastDay}T00:00:00Z`, origin: 'bill' }))
  }

  // 3. Supabase projects: list-price assumption (Pro plan + Micro compute) split across the apps on each project.
  // The ref and when it was read go on the line, so the drill-down can show which project an
  // app is bound to: a binding left on an old project charges the app for the wrong one.
  const refApps = new Map<string, string[]>()
  const refSeen = new Map<string, string | null>()
  for (const s of snaps.rows) {
    if (s.kind !== 'supabase' || !s.ok) continue
    const res = ((s.snapshot as { resources?: Array<{ kind?: string; externalId?: string }> } | null)?.resources ?? [])
    const ref = res.find((r) => r.kind === 'supabase_project')?.externalId
    if (ref) {
      refApps.set(ref, [...(refApps.get(ref) ?? []), String(s.project_id)])
      refSeen.set(`${ref}:${s.project_id}`, (s.observed_at as string | null) ?? null)
    }
  }
  if (refApps.size > 0) {
    const n = refApps.size
    const perRef = PRICES.supabaseMicroCompute.value + (PRICES.supabaseProPlan.value - PRICES.supabaseComputeCredit.value) / n
    for (const [ref, apps] of refApps) {
      for (const s of splitShared(perRef, apps, null, '')) {
        candidates.push(line({
          projectId: s.projectId, component: 'supabase.project', vendor: 'supabase', monthlyUsd: s.usd,
          formula: `Assumed Pro plan: ($${PRICES.supabaseProPlan.value} plan − $${PRICES.supabaseComputeCredit.value} compute credit) ÷ ${n} project${n === 1 ? '' : 's'} + $${PRICES.supabaseMicroCompute.value} Micro compute${apps.length > 1 ? `, × ${round2(s.fraction * 100)}% share` : ''}`,
          inputs: { projects: n, appsOnProject: apps.length, projectRef: ref, observedAt: refSeen.get(`${ref}:${s.projectId}`) ?? null }, source: 'assumption', confidence: 'low', asOf: nowIso, origin: 'estimator',
          share: apps.length > 1 ? { key: `supabase:${ref}`, fraction: s.fraction, basis: s.basis, totalUsd: round2(perRef) } : null,
        }))
      }
    }
  }

  // 4. Sentry: an assumed Team plan per Sentry organization, split across its apps.
  const sentryApps = new Map<string, string[]>()
  for (const s of snaps.rows) {
    if (s.kind !== 'sentry' || !s.ok) continue
    const org = (s.snapshot as { facts?: { orgSlug?: string } } | null)?.facts?.orgSlug
    if (org) sentryApps.set(org, [...(sentryApps.get(org) ?? []), String(s.project_id)])
  }
  for (const [org, apps] of sentryApps) {
    for (const s of splitShared(PRICES.sentryTeamPlan.value, apps, null, '')) {
      candidates.push(line({ projectId: s.projectId, component: 'sentry.plan', vendor: 'sentry', monthlyUsd: s.usd, formula: `Assumed Team plan $${PRICES.sentryTeamPlan.value}/mo${apps.length > 1 ? ` × ${round2(s.fraction * 100)}% share` : ''}`, source: 'assumption', confidence: 'low', asOf: nowIso, origin: 'estimator', share: apps.length > 1 ? { key: `sentry:${org}`, fraction: s.fraction, basis: s.basis, totalUsd: PRICES.sentryTeamPlan.value } : null }))
    }
  }

  // 5. Stores: Apple's yearly fee per developer account (one App Store Connect connection), Play's one-time fee.
  const ascApps = new Map<string, string[]>()
  for (const s of snaps.rows) {
    if (s.kind !== 'app_store_connect' || !s.ok) continue
    const acct = String(s.connector_instance_id ?? 'account')
    ascApps.set(acct, [...(ascApps.get(acct) ?? []), String(s.project_id)])
  }
  const perMonthApple = PRICES.appleDeveloperProgramPerYear.value / 12
  for (const [acct, apps] of ascApps) {
    for (const s of splitShared(perMonthApple, apps, null, '')) {
      candidates.push(line({ projectId: s.projectId, component: 'store.apple', vendor: 'apple', monthlyUsd: s.usd, formula: `$${PRICES.appleDeveloperProgramPerYear.value} a year ÷ 12${apps.length > 1 ? ` ÷ ${apps.length} apps on the account` : ''}`, source: 'list_price', confidence: 'high', asOf: nowIso, origin: 'estimator', share: apps.length > 1 ? { key: `apple:${acct}`, fraction: s.fraction, basis: s.basis, totalUsd: round2(perMonthApple) } : null }))
    }
  }
  const playApps = new Set(snaps.rows.filter((s) => s.kind === 'play_console' && s.ok).map((s) => String(s.project_id)))
  for (const pid of playApps) {
    candidates.push(line({ projectId: pid, component: 'store.google', vendor: 'google', monthlyUsd: 0, formula: `One-time $${PRICES.playRegistrationOnce.value} registration, already paid: $0 a month`, source: 'list_price', confidence: 'high', asOf: nowIso, origin: 'estimator' }))
  }

  // 6. Payers: RevenueCat (deduplicated by RC project) and Stripe.
  const rcBound = new Map<string, string>() // projectId → instance
  const stripeBound = new Map<string, string>() // projectId → app key
  const rcIds = new Set(rcInstances.rows.map((r) => String(r.id)))
  for (const b of binds.rows) {
    const pid = String(b.project_id)
    if (!idSet.has(pid)) continue
    if (rcIds.has(String(b.connector_instance_id))) rcBound.set(pid, String(b.connector_instance_id))
    else stripeBound.set(pid, String(b.external_id))
  }
  const rcFactsOf = (pid: string): { facts: RcFacts | null; asOf: string | null; ok: boolean } => {
    const s = snapOf('revenuecat', pid)
    if (!s) return { facts: null, asOf: null, ok: false }
    const list = ((s.snapshot as { facts?: { projects?: RcFacts[] } } | null)?.facts?.projects ?? [])
    return { facts: list[0] ?? null, asOf: (s.observed_at as string | null) ?? null, ok: !!s.ok }
  }
  const rcAppsByProject = new Map<string, string[]>()
  for (const pid of rcBound.keys()) {
    const rcId = rcFactsOf(pid).facts?.rcProjectId
    if (rcId) rcAppsByProject.set(rcId, [...(rcAppsByProject.get(rcId) ?? []), pid])
  }
  const metric = (f: RcFacts | null, id: string): number | null => (f?.metrics?.state === 'read' ? num(f.metrics.items.find((m) => m.id === id)?.value) : null)

  function rcPayers(pid: string): PayerSource {
    if (rcInstances.error || binds.error) return { source: 'revenuecat', state: 'error', reason: 'RevenueCat connections could not be read.' }
    if (!rcBound.has(pid)) return { source: 'revenuecat', state: 'not_connected', reason: rcInstances.rows.length ? 'Not bound to a RevenueCat project.' : 'RevenueCat is not connected.' }
    const { facts, asOf, ok } = rcFactsOf(pid)
    if (!facts || !ok) return { source: 'revenuecat', state: 'error', reason: 'Not read yet, or the last read failed. It is read daily.' }
    const subs = metric(facts, 'active_subscriptions')
    if (subs === null) return { source: 'revenuecat', state: 'error', reason: facts.metrics?.state === 'unknown' ? facts.metrics.reason : 'Active subscriptions not in the last read (needs charts_metrics:overview:read).' }
    const sharers = facts.rcProjectId ? rcAppsByProject.get(facts.rcProjectId) ?? [pid] : [pid]
    // A shared RC project with 0 subscriptions gives every app an exact 0; above 0 it cannot be split by app.
    if (sharers.length > 1 && subs > 0) return { source: 'revenuecat', state: 'shared_unsplit', projectTotal: subs, apps: sharers.length, asOf }
    return { source: 'revenuecat', state: 'read', count: subs, asOf }
  }

  const stripeFacts = (pid: string): StripeAppFacts | null => {
    const s = snapOf('stripe', pid)
    const apps = ((s?.snapshot as { facts?: { apps?: StripeAppFacts[] } } | null)?.facts?.apps ?? [])
    const key = stripeBound.get(pid)
    return apps.find((a) => a.app === key) ?? null
  }
  function stripePayers(pid: string): PayerSource | null {
    if (stripeInstances.error) return { source: 'stripe', state: 'error', reason: 'Stripe connections could not be read.' }
    if (stripeInstances.rows.length === 0) return null
    if (!stripeBound.has(pid)) return { source: 'stripe', state: 'not_connected', reason: 'No Stripe product is bound to this app (product metadata `app`).' }
    const s = snapOf('stripe', pid)
    if (!s || !s.ok) return { source: 'stripe', state: 'error', reason: 'Not read yet, or the last read failed. It is read daily.' }
    const f = stripeFacts(pid)
    return { source: 'stripe', state: 'read', count: (f?.activeSubscriptions ?? 0) + (f?.oneTimePayers30d ?? 0), asOf: (s.observed_at as string | null) ?? null }
  }

  // RevenueCat's fee: $0 under the free tracked-revenue threshold, else 1% of all of it.
  for (const [rcId, apps] of rcAppsByProject) {
    const mrr = metric(rcFactsOf(apps[0]).facts, 'mrr')
    if (mrr === null) continue
    const fee = mrr >= PRICES.revenuecatFreeMtr.value ? mrr * PRICES.revenuecatFee.value : 0
    for (const s of splitShared(fee, apps, null, '')) {
      candidates.push(line({ projectId: s.projectId, component: 'revenuecat.fee', vendor: 'revenuecat', monthlyUsd: s.usd, formula: fee === 0 ? `MRR $${round2(mrr)} is under the $${PRICES.revenuecatFreeMtr.value} free threshold: $0` : `1% × MRR $${round2(mrr)}${apps.length > 1 ? ` ÷ ${apps.length} apps` : ''}`, inputs: { mrr }, source: 'list_price', confidence: 'high', asOf: nowIso, origin: 'estimator', share: apps.length > 1 ? { key: `revenuecat:${rcId}`, fraction: s.fraction, basis: s.basis, totalUsd: round2(fee) } : null }))
    }
  }

  // 7. Variable cost per payer, estimated from provider AI ÷ active users when RevenueCat is this app's alone.
  for (const pid of rcBound.keys()) {
    const { facts } = rcFactsOf(pid)
    const sharers = facts?.rcProjectId ? rcAppsByProject.get(facts.rcProjectId)?.length ?? 1 : 1
    const active = metric(facts, 'active_users')
    const prov = led?.apps.find((a) => a.projectId === pid)?.providerLlm
    if (sharers === 1 && active && active > 0 && prov?.state === 'ok' && (prov.usd ?? 0) > 0) {
      candidates.push(line({ projectId: pid, kind: 'variable_per_payer', component: 'variable.llm', vendor: 'llm_provider', monthlyUsd: (prov.usd ?? 0) / active, formula: `Provider AI $${round2(prov.usd ?? 0)} ÷ ${active} active users (28 d): assumes a payer uses AI like an average active user`, source: 'assumption', confidence: 'low', asOf: nowIso, origin: 'estimator' }))
    }
  }

  // 8. The importer's measured lines and the owners' overrides.
  const kindOf = (component: string): LineKind => (component.startsWith('variable.') ? 'variable_per_payer' : 'fixed')
  for (const r of storedLines.rows) {
    const pid = r.project_id ? String(r.project_id) : null
    if (pid && !idSet.has(pid)) continue
    const share = r.share_key ? { key: String(r.share_key), fraction: num(r.share_fraction) ?? 1, basis: String(r.share_basis ?? ''), totalUsd: num(r.share_total_usd) ?? 0 } : null
    candidates.push(line({ projectId: pid, component: String(r.component), vendor: String(r.vendor), kind: kindOf(String(r.component)), label: String(r.label ?? r.component), monthlyUsd: num(r.monthly_usd) ?? 0, p90Usd: num(r.p90_usd), formula: String(r.formula ?? ''), inputs: (r.inputs as CostLine['inputs']) ?? {}, source: String(r.source) as CostSource, confidence: String(r.confidence) as Confidence, asOf: String(r.as_of), origin: 'importer', share }))
  }
  for (const r of overrides.rows) {
    const pid = r.project_id ? String(r.project_id) : null
    if (pid && !idSet.has(pid)) continue
    const component = String(r.component)
    candidates.push(line({ projectId: pid, component, vendor: String(r.vendor ?? 'override'), kind: kindOf(component), label: COMPONENT_LABELS[component] ?? component, monthlyUsd: num(r.monthly_usd) ?? 0, formula: `Your figure${r.note ? `: ${String(r.note)}` : ''}`, source: 'override', confidence: 'high', asOf: String(r.updated_at ?? nowIso), origin: 'override' }))
  }

  const resolved = resolveLines(candidates)

  // 9. Per app: inputs, cost, payers, the arithmetic.
  const inputsOf = new Map(appInputs.rows.map((r) => [String(r.project_id), r]))
  const apps: BreakEvenApp[] = projects.map((p) => {
    const r = inputsOf.get(p.id)
    const present = { appStore: ascApps.size > 0 && [...ascApps.values()].some((a) => a.includes(p.id)), play: playApps.has(p.id), stripe: stripeBound.has(p.id) }
    const mixSet = !!r && [r.mix_app_store, r.mix_play, r.mix_stripe].some((v) => num(v) !== null)
    const inputs: AppInputs = {
      priceUsd: num(r?.price_usd),
      period: r?.price_period === 'year' ? 'year' : 'month',
      mix: mixSet ? { appStore: num(r?.mix_app_store) ?? 0, play: num(r?.mix_play) ?? 0, stripe: num(r?.mix_stripe) ?? 0 } : guessMix(present),
      mixSet,
      stripeFxShare: num(r?.stripe_fx_share) ?? 0,
      category: isBenchmarkCategory(r?.category) ? r.category : 'overall',
      conversionOverride: num(r?.conversion_override),
      updatedAt: (r?.updated_at as string | undefined) ?? null,
    }
    const lines = resolved.lines.filter((l) => l.projectId === p.id)
    const cost = appCost(lines)
    const payerSources = [rcPayers(p.id), stripePayers(p.id)].filter((s): s is PayerSource => s !== null)
    const payers = combinePayers(payerSources)
    const rc = rcFactsOf(p.id).facts
    const newCustomers = rcBound.has(p.id) ? metric(rc, 'new_customers') : null
    const result = breakEven({
      monthlyCostUsd: cost && cost.fixed.length > 0 ? cost.monthlyUsd : null,
      price: { amountUsd: inputs.priceUsd, period: inputs.period, mix: inputs.mix, stripeFxShare: inputs.stripeFxShare },
      variable: cost?.variable ? { medianUsd: cost.variable.monthlyUsd, p90Usd: cost.variable.p90Usd ?? null, basis: `${cost.variable.formula} (${cost.variable.source}, ${cost.variable.confidence} confidence)` } : null,
      payers,
      conversion: {
        category: inputs.category,
        override: inputs.conversionOverride,
        measured: payers.state === 'known' && newCustomers !== null ? { payers: payers.count, newCustomers, window: '28 days' } : null,
      },
    })
    return { projectId: p.id, name: p.name, inputs, cost, lines, superseded: resolved.superseded.filter((l) => l.projectId === p.id), result }
  })

  // 10. Team totals; a shared payments source is counted once.
  const unattributedLines = resolved.lines.filter((l) => l.projectId === null && l.kind === 'fixed')
  const unattributedUsd = round2(unattributedLines.reduce((n, l) => n + l.monthlyUsd, 0))
  const attributed = round2(apps.reduce((n, a) => n + (a.cost?.fixed.length ? a.cost.monthlyUsd : 0), 0))
  let payersNow: number | null = null
  const sharedSeen = new Set<string>()
  for (const a of apps) {
    for (const s of a.result.payers.sources) {
      if (s.state === 'read') payersNow = (payersNow ?? 0) + s.count
      if (s.state === 'shared_unsplit') {
        const k = `${s.source}:${s.projectTotal}:${s.apps}`
        if (!sharedSeen.has(k)) payersNow = (payersNow ?? 0) + s.projectTotal
        sharedSeen.add(k)
      }
    }
  }
  const withTarget = apps.filter((a) => a.result.target !== null)
  const gaps = apps.map((a) => a.result.gapUsd).filter((g): g is number => g !== null)
  const org = orgInputs.rows[0]
  const known = num(org?.known_monthly_total_usd)

  return {
    organizationId,
    asOf: nowIso,
    canEdit: input.canEdit,
    apps: apps.sort((a, b) => (b.cost?.monthlyUsd ?? -1) - (a.cost?.monthlyUsd ?? -1) || a.name.localeCompare(b.name)),
    unattributed: { lines: unattributedLines, usd: unattributedUsd },
    totals: {
      monthlyCostUsd: round2(attributed + unattributedUsd),
      appsWithCost: apps.filter((a) => a.cost?.fixed.length).length,
      payersNow,
      target: withTarget.length ? withTarget.reduce((n, a) => n + (a.result.target ?? 0), 0) : null,
      appsWithTarget: withTarget.length,
      appsNever: apps.filter((a) => a.result.state === 'never').length,
      appsNoPrice: apps.filter((a) => a.result.state === 'no_price').length,
      gapUsd: gaps.length ? round2(gaps.reduce((n, g) => n + g, 0)) : null,
    },
    calibration: calibrate(known, round2(attributed + unattributedUsd)),
    calibrationNote: (org?.note as string | undefined) ?? null,
    readErrors,
    pricing: {
      fees: {
        appleSmallBusinessCommission: PRICES.appleSmallBusinessCommission,
        playSubscriptionServiceFee: PRICES.playSubscriptionServiceFee,
        playBillingFee: PRICES.playBillingFee,
        stripeJpCard: PRICES.stripeJpCard,
        stripeJpCurrencyConversion: PRICES.stripeJpCurrencyConversion,
      },
      benchmark: Object.fromEntries(BENCHMARK_CATEGORIES.map((c) => [c, D35_BENCHMARK[c]])),
    },
  }
}
