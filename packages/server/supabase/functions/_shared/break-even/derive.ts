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
import { appCost, calibrate, vendorsNotBilled, resolveLines, splitShared, type AppCost, type Calibration, type CostLine, type CostSource, type Confidence, type LineKind } from './lines.ts'
import { breakEven, combinePayers, CURRENCIES, PRICE_PERIODS, priceOption, resolvePrices, type AppPrice, type BreakEvenResult, type ChannelMix, type Currency, type PayerSource, type PriceOption, type PricePeriod, type ResolvedPrices } from './model.ts'
import { BENCHMARK_CATEGORIES, D35_BENCHMARK, isBenchmarkCategory, PRICES, type BenchmarkCategory, type ListPrice } from './vendor-fees.ts'
import type { StripeAppFacts } from '../connectors/stripe.ts'
import { readRows } from '../paged-read.ts'

type Db = ReturnType<typeof getServiceClient>

const round2 = (n: number) => Math.round(n * 100) / 100
const LEDGER_NOTE = 'last 30 days'

export interface AppInputs {
  /** The prices entered on the card (they count only when no connector reads a price). */
  prices: AppPrice[]
  /** The prices the arithmetic draws from, their source, and the one it uses. */
  price: ResolvedPrices
  /** Table-name prefixes that are this app's on a shared Supabase project. */
  tablePrefixes: string[]
  mix: ChannelMix
  /** False when the mix was guessed from the stores the app is in. */
  mixSet: boolean
  stripeFxShare: number
  category: BenchmarkCategory
  conversionOverride: number | null
  /** The owner marked the app as not sold: no price, no target; its cost still counts. */
  notSold: boolean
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
    /** Apps on the assumed price: no connector reads one and none is entered (apps not sold left out). */
    appsPriceAssumed: number
    /** Apps the owner marked as not sold. */
    appsNotSold: number
    gapUsd: number | null
  }
  /** Things to do so a figure stops being overstated, e.g. setting an app's table prefixes. */
  followUps: string[]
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
/** Shown when the cost importer has posted lines but none from GitHub billing. */
export const GITHUB_BILLING_FOLLOW_UP = 'GitHub billing: not imported. The cost importer reads it with gh api, which needs the user scope: run gh auth refresh -h github.com -s user, then run the importer again'

export function billLineVendor(vendor: string, service: string): string {
  if (vendor !== 'other') return vendor
  const m = /^([a-z0-9_-]{2,40}):/i.exec(service.trim())
  return m ? m[1].toLowerCase() : 'other'
}

const isCurrency = (v: unknown): v is Currency => (CURRENCIES as readonly unknown[]).includes(v)
const isPeriod = (v: unknown): v is PricePeriod => (PRICE_PERIODS as readonly unknown[]).includes(v)

/** The prices stored for an app on the card; anything malformed is dropped, never guessed. */
export function enteredPrices(v: unknown): AppPrice[] {
  if (!Array.isArray(v)) return []
  return v.flatMap((x) => {
    const amount = num((x as Row | null)?.amount)
    const { currency, period } = (x ?? {}) as Row
    return amount !== null && amount > 0 && isCurrency(currency) && isPeriod(period) ? [{ amount, currency, period }] : []
  }).slice(0, 12)
}

/** Table prefixes stored for an app; lower-case letters, digits and `_` only. */
function prefixesOf(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && /^[a-z0-9_]{1,40}$/.test(x)).slice(0, 10) : []
}

/** A RevenueCat product's period: P1M a month, P1Y a year, a non-consumable a lifetime unlock, a consumable a pack. */
export function rcPeriod(p: { type?: string; duration?: string | null }): PricePeriod | null {
  if (p.type === 'subscription') return p.duration === 'P1M' ? 'month' : p.duration === 'P1Y' ? 'year' : null
  if (p.type === 'non_consumable' || p.type === 'one_time') return 'lifetime'
  if (p.type === 'consumable') return 'pack'
  return null
}

/** One price per (amount, currency, period): the same product on iOS and Android counts once. */
function uniquePrices(list: PriceOption[]): PriceOption[] {
  const seen = new Set<string>()
  return list.filter((o) => {
    const k = `${o.amount}|${o.currency}|${o.period}`
    if (seen.has(k)) return false
    seen.add(k)
    return true
  })
}

/** How a vendor id reads in a line label. */
const VENDOR_NAMES: Record<string, string> = { mushi: 'Mushi Mushi AI', llm_provider: 'AI provider', github: 'GitHub', aws: 'AWS', supabase: 'Supabase', sentry: 'Sentry', vercel: 'Vercel', anthropic: 'Anthropic', openai: 'OpenAI', apple: 'Apple', google: 'Google', revenuecat: 'RevenueCat', stripe: 'Stripe', cloudflare: 'Cloudflare' }

export const COMPONENT_LABELS: Record<string, string> = {
  'llm.mushi': 'Mushi Mushi AI on this app',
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
  apps?: Array<{ id: string; type: string; storeId: string | null }>
  products?: { state: 'read'; items: Array<{ id: string; type: string; appId: string; storeIdentifier: string; price?: { currency: string; amount: number } | null; duration?: string | null }> } | { state: 'unknown'; reason: string }
  offerings?: Array<{ isCurrent: boolean; packages?: Array<{ productIds: string[] }> }>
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
    when<Row>('imported bills', () => readRows('spend_ledger_entries', (count) => db.from('spend_ledger_entries').select('project_id, vendor, service, amount_usd, day', { count }).eq('organization_id', organizationId).in('project_id', ids).gte('day', sinceDay))),
    when<Row>('connector snapshots', () =>
      db.from('connector_snapshots').select('kind, project_id, connector_instance_id, ok, error, observed_at, snapshot').in('project_id', ids).eq('is_current', true).in('kind', ['supabase', 'sentry', 'app_store_connect', 'play_console', 'revenuecat', 'stripe'])),
    read<Row>('RevenueCat connections', db.from('connector_instances').select('id, status').eq('organization_id', organizationId).eq('kind', 'revenuecat')),
    read<Row>('Stripe connections', db.from('connector_instances').select('id, status').eq('organization_id', organizationId).eq('kind', 'stripe')),
    when<Row>('break-even prices', () => db.from('break_even_app_inputs').select('*').eq('organization_id', organizationId).in('project_id', ids)),
    read<Row>('break-even team settings', db.from('break_even_org_inputs').select('*').eq('organization_id', organizationId).limit(1)),
    read<Row>('imported cost lines', readRows('cost_model_lines', (count) => db.from('cost_model_lines').select('*', { count }).eq('organization_id', organizationId))),
    read<Row>('cost overrides', readRows('cost_model_overrides', (count) => db.from('cost_model_overrides').select('*', { count }).eq('organization_id', organizationId))),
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
        candidates.push(line({ projectId: a.projectId, component: 'llm.mushi', vendor: 'mushi', monthlyUsd: a.mushiLlm.usd ?? 0, formula: `Σ metered cost of ${a.mushiLlm.calls} Mushi Mushi AI call${a.mushiLlm.calls === 1 ? '' : 's'}, ${LEDGER_NOTE}`, inputs: { calls: a.mushiLlm.calls }, source: 'measured', confidence: 'high', asOf: nowIso, origin: 'estimator' }))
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

  // 3. Supabase projects: list-price assumption (Pro plan + Micro compute) per project. A project several
  // apps share is split by each app's table prefixes, counted from the snapshot's table list, never
  // divided by the number of apps bound to it. What no app claims stays a team line. An app with no
  // prefix on a shared project carries everything no other app claims, labelled "share overstated"
  // with the follow-up. A share measured by prefixes is shown as measured, whatever its size: only a
  // project nothing splits is overstated (owner, 2026-12-03). The team total counts a shared project once.
  // The ref and when it was read go on the line, so the drill-down can show which project an
  // app is bound to: a binding left on an old project charges the app for the wrong one.
  const inputsOf = new Map(appInputs.rows.map((r) => [String(r.project_id), r]))
  const nameOf = new Map(projects.map((p) => [p.id, p.name]))
  const followUps: string[] = []
  const refApps = new Map<string, string[]>()
  const refSeen = new Map<string, string | null>()
  const refTables = new Map<string, { names: string[]; at: string }>()
  for (const s of snaps.rows) {
    if (s.kind !== 'supabase' || !s.ok) continue
    const snap = s.snapshot as { resources?: Array<{ kind?: string; externalId?: string }>; facts?: { tables?: unknown } } | null
    const ref = (snap?.resources ?? []).find((r) => r.kind === 'supabase_project')?.externalId
    if (!ref) continue
    refApps.set(ref, [...(refApps.get(ref) ?? []), String(s.project_id)])
    const at = (s.observed_at as string | null) ?? ''
    refSeen.set(`${ref}:${s.project_id}`, at || null)
    const tables = Array.isArray(snap?.facts?.tables) ? (snap!.facts!.tables as Array<{ name?: unknown }>).map((t) => String(t?.name ?? '')).filter(Boolean) : null
    if (tables && tables.length > 0 && at >= (refTables.get(ref)?.at ?? '')) refTables.set(ref, { names: tables, at })
  }
  if (refApps.size > 0) {
    const n = refApps.size
    const perRef = PRICES.supabaseMicroCompute.value + (PRICES.supabaseProPlan.value - PRICES.supabaseComputeCredit.value) / n
    const planFormula = `Assumed Pro plan: ($${PRICES.supabaseProPlan.value} plan − $${PRICES.supabaseComputeCredit.value} compute credit) ÷ ${n} project${n === 1 ? '' : 's'} + $${PRICES.supabaseMicroCompute.value} Micro compute`
    for (const [ref, apps] of refApps) {
      const prefixes = new Map(apps.map((a) => [a, prefixesOf(inputsOf.get(a)?.table_prefixes)]))
      const anyPrefix = apps.some((a) => prefixes.get(a)!.length > 0)
      const base = (pid: string) => ({ projectId: pid, component: 'supabase.project', vendor: 'supabase', source: 'assumption' as const, confidence: 'low' as const, asOf: nowIso, origin: 'estimator' as const })
      const inputsFor = (pid: string, extra: CostLine['inputs'] = {}) => ({ projects: n, appsOnProject: apps.length, projectRef: ref, observedAt: refSeen.get(`${ref}:${pid}`) ?? null, ...extra })
      if (apps.length === 1 && !anyPrefix) {
        candidates.push(line({ ...base(apps[0]), monthlyUsd: perRef, formula: planFormula, inputs: inputsFor(apps[0]) }))
        continue
      }
      const shareOf = (fraction: number, basis: string) => ({ key: `supabase:${ref}`, fraction, basis, totalUsd: round2(perRef) })
      const overstated = (pid: string, why: string, followUp: string) => {
        followUps.push(`${nameOf.get(pid) ?? pid}: ${followUp}`)
        return { label: 'Supabase project (share overstated)', inputs: inputsFor(pid, { overstated: true, followUp }), why }
      }
      const tables = refTables.get(ref)?.names ?? null
      if (!anyPrefix || !tables) {
        // Nothing to measure with: each app carries the whole project, labelled, never ÷ the apps.
        const why = !tables ? 'the table list of this project has not been read' : 'no app on it has table prefixes set'
        for (const pid of apps) {
          const o = overstated(pid, why, tables ? "set this app's table prefixes under How? to split the shared Supabase project" : 'the shared Supabase project could not be split: its table list has not been read yet')
          candidates.push(line({ ...base(pid), label: o.label, monthlyUsd: perRef, formula: `${planFormula}: the whole project, shared by ${apps.length} apps (${why})`, inputs: o.inputs, share: shareOf(1, `share overstated: ${why}`) }))
        }
        continue
      }
      // Each table goes to the app with the longest matching prefix.
      const count = new Map(apps.map((a) => [a, 0]))
      let unclaimed = 0
      for (const t of tables) {
        let owner: string | null = null
        let best = 0
        for (const a of apps) for (const p of prefixes.get(a)!) if (t.startsWith(p) && p.length > best) { owner = a; best = p.length }
        if (owner) count.set(owner, count.get(owner)! + 1)
        else unclaimed++
      }
      const total = tables.length
      const unprefixed = apps.filter((a) => prefixes.get(a)!.length === 0)
      for (const pid of apps) {
        const mine = count.get(pid)!
        if (prefixes.get(pid)!.length === 0) {
          const why = `no table prefix is set for this app, so it carries the ${unclaimed} of ${total} tables no other app claims`
          const o = overstated(pid, why, "set this app's table prefixes under How? to split the shared Supabase project")
          candidates.push(line({ ...base(pid), label: o.label, monthlyUsd: perRef * (unclaimed / total), formula: `${planFormula}, × ${unclaimed} of ${total} tables (${why})`, inputs: o.inputs, share: shareOf(unclaimed / total, `share overstated: ${why}`) }))
          continue
        }
        const fraction = mine / total
        const basis = `measured: ${mine} of ${total} tables by prefix (${prefixes.get(pid)!.join(', ')})`
        candidates.push(line({
          ...base(pid), monthlyUsd: perRef * fraction, confidence: 'medium',
          formula: `${planFormula}, × ${mine} of ${total} tables`,
          inputs: inputsFor(pid, { tables: mine, tablesInProject: total }),
          share: shareOf(fraction, basis),
        }))
      }
      // Tables no app claims stay a team line, unless an app without prefixes already carries them.
      if (unclaimed > 0 && unprefixed.length === 0) {
        // The importer's byte-measured line for the same thing has the same component, so it replaces this one.
        candidates.push(line({ projectId: null, component: `supabase.shared.${ref.slice(0, 8)}`, vendor: 'supabase', label: 'Supabase project tables no app claims', monthlyUsd: perRef * (unclaimed / total), formula: `${planFormula}, × ${unclaimed} of ${total} tables no app's prefix matches`, inputs: { projectRef: ref, tables: unclaimed, tablesInProject: total }, source: 'assumption', confidence: 'low', asOf: nowIso, origin: 'estimator', share: shareOf(unclaimed / total, 'tables no app claims') }))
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

  // Prices a bound connector reads. RevenueCat: an app's own products, matched exactly (never guessed,
  // so a RevenueCat project shared by several apps is split this way): products of the RevenueCat app
  // whose store id is this app's Play package, and App Store products whose identifier is one of this
  // app's in-app purchases in App Store Connect. Of those, the ones an offering sells: the current
  // offering when it holds any of them, else every offering that does (a project shared by several
  // apps has one current offering, and each other app is sold through its own).
  // Stripe: the list prices of the app's bound products.
  const playPackages = new Map<string, Set<string>>()
  const ascProducts = new Map<string, Set<string>>()
  for (const s of snaps.rows) {
    if (!s.ok) continue
    if (s.kind === 'play_console') {
      const res = ((s.snapshot as { resources?: Array<{ externalId?: string }> } | null)?.resources ?? [])
      const pkgs = res.map((r) => String(r.externalId ?? '')).filter((x) => x.startsWith('android:')).map((x) => x.slice('android:'.length))
      if (pkgs.length) playPackages.set(String(s.project_id), new Set(pkgs))
    }
    if (s.kind === 'app_store_connect') {
      const apps = ((s.snapshot as { facts?: { apps?: Array<{ projectId?: string; products?: { items?: Array<{ storeIdentifier?: string }> } }> } } | null)?.facts?.apps ?? [])
        .filter((a) => a.projectId === undefined || a.projectId === String(s.project_id))
      const ids = apps.flatMap((a) => (a.products?.items ?? []).map((x) => String(x.storeIdentifier ?? ''))).filter(Boolean)
      if (ids.length) ascProducts.set(String(s.project_id), new Set(ids))
    }
  }
  function connectorPrices(pid: string): PriceOption[] {
    const out: PriceOption[] = []
    const { facts, asOf, ok } = rcBound.has(pid) ? rcFactsOf(pid) : { facts: null, asOf: null, ok: false }
    if (facts && ok && facts.products?.state === 'read') {
      const pkgs = playPackages.get(pid) ?? new Set<string>()
      const iap = ascProducts.get(pid) ?? new Set<string>()
      const appType = new Map((facts.apps ?? []).map((a) => [a.id, a]))
      const mine = new Set(facts.products.items.filter((pr) => {
        const a = appType.get(pr.appId)
        return !!a && ((a.type === 'play_store' && a.storeId !== null && pkgs.has(a.storeId)) || (a.type === 'app_store' && iap.has(pr.storeIdentifier)))
      }).map((pr) => pr.id))
      const offerings = (facts.offerings ?? []).filter((o) => (o.packages ?? []).some((p) => p.productIds.some((id) => mine.has(id))))
      const sold = offerings.some((o) => o.isCurrent) ? offerings.filter((o) => o.isCurrent) : offerings
      const inOffering = new Set(sold.flatMap((o) => (o.packages ?? []).flatMap((p) => p.productIds)))
      for (const pr of facts.products.items) {
        const period = rcPeriod(pr)
        if (!mine.has(pr.id) || !inOffering.has(pr.id) || !pr.price || !period || !isCurrency(pr.price.currency)) continue
        out.push(priceOption({ amount: pr.price.amount, currency: pr.price.currency, period }, { kind: 'revenuecat', ref: pr.storeIdentifier, asOf }))
      }
    }
    const st = stripeBound.has(pid) ? snapOf('stripe', pid) : undefined
    for (const lp of (st?.ok ? stripeFacts(pid)?.prices : null) ?? []) {
      if (!isCurrency(lp.currency)) continue
      const period: PricePeriod = lp.interval === 'once' ? (lp.pack ? 'pack' : 'lifetime') : lp.interval
      out.push(priceOption({ amount: lp.amount, currency: lp.currency, period }, { kind: 'stripe', ref: lp.id, asOf: (st?.observed_at as string | null) ?? null }))
    }
    return uniquePrices(out)
  }

  // 9. Per app: inputs, cost, payers, the arithmetic.
  const apps: BreakEvenApp[] = projects.map((p) => {
    const r = inputsOf.get(p.id)
    const present = { appStore: ascApps.size > 0 && [...ascApps.values()].some((a) => a.includes(p.id)), play: playApps.has(p.id), stripe: stripeBound.has(p.id) }
    const mixSet = !!r && [r.mix_app_store, r.mix_play, r.mix_stripe].some((v) => num(v) !== null)
    const entered = enteredPrices(r?.prices)
    const inputs: AppInputs = {
      prices: entered,
      price: resolvePrices(connectorPrices(p.id), entered),
      tablePrefixes: prefixesOf(r?.table_prefixes),
      mix: mixSet ? { appStore: num(r?.mix_app_store) ?? 0, play: num(r?.mix_play) ?? 0, stripe: num(r?.mix_stripe) ?? 0 } : guessMix(present),
      mixSet,
      stripeFxShare: num(r?.stripe_fx_share) ?? 0,
      category: isBenchmarkCategory(r?.category) ? r.category : 'overall',
      conversionOverride: num(r?.conversion_override),
      notSold: r?.not_sold === true,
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
      price: { amountUsd: inputs.price.chosen.amountUsd, period: inputs.price.chosen.period, mix: inputs.mix, stripeFxShare: inputs.stripeFxShare, origin: inputs.price.chosen.origin, fx: inputs.price.chosen.fx },
      variable: cost?.variable ? { medianUsd: cost.variable.monthlyUsd, p90Usd: cost.variable.p90Usd ?? null, basis: `${cost.variable.formula} (${cost.variable.source}, ${cost.variable.confidence} confidence)` } : null,
      payers,
      conversion: {
        category: inputs.category,
        override: inputs.conversionOverride,
        measured: payers.state === 'known' && newCustomers !== null ? { payers: payers.count, newCustomers, window: '28 days' } : null,
      },
      notSold: inputs.notSold,
    })
    return { projectId: p.id, name: p.name, inputs, cost, lines, superseded: resolved.superseded.filter((l) => l.projectId === p.id), result }
  })

  // 10. Team totals; a shared payments source is counted once.
  const unattributedLines = resolved.lines.filter((l) => l.projectId === null && l.kind === 'fixed')
  const unattributedUsd = round2(unattributedLines.reduce((n, l) => n + l.monthlyUsd, 0))
  // A shared resource counts at most once in the team total: apps that each carry an overstated
  // share of it (and a team line for what no app claims) never add up past its whole cost.
  const byShare = new Map<string, { sum: number; total: number }>()
  for (const l of resolved.lines) {
    if (l.kind !== 'fixed' || !l.share) continue
    const cur = byShare.get(l.share.key) ?? { sum: 0, total: 0 }
    cur.sum += l.monthlyUsd
    cur.total = Math.max(cur.total, l.share.totalUsd)
    byShare.set(l.share.key, cur)
  }
  const overcount = round2([...byShare.values()].reduce((n, s) => n + Math.max(0, s.sum - s.total), 0))
  const attributed = round2(apps.reduce((n, a) => n + (a.cost?.fixed.length ? a.cost.monthlyUsd : 0), 0) - overcount)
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
  // A target on the assumed price is shown on its row, marked, but never added into the team's target or gap.
  // An app marked not sold has no target, so it is never in the team's target or gap either.
  // The importer ran but posted nothing from GitHub: its billing read needs the user scope on the
  // gh login, and without it that source is skipped. Say so, with the one command, never a silent gap.
  const githubBilled = [...billSum.values()].some((b) => b.vendor === 'github') || storedLines.rows.some((r) => String(r.vendor) === 'github')
  if (storedLines.rows.length > 0 && !githubBilled) followUps.push(GITHUB_BILLING_FOLLOW_UP)

  const counted = apps.filter((a) => a.inputs.price.source !== 'assumed' && !a.inputs.notSold)
  const withTarget = counted.filter((a) => a.result.target !== null)
  const gaps = counted.map((a) => a.result.gapUsd).filter((g): g is number => g !== null)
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
      appsPriceAssumed: apps.filter((a) => a.inputs.price.source === 'assumed' && !a.inputs.notSold).length,
      appsNotSold: apps.filter((a) => a.inputs.notSold).length,
      gapUsd: gaps.length ? round2(gaps.reduce((n, g) => n + g, 0)) : null,
    },
    followUps: [...new Set(followUps)],
    calibration: calibrate(known, round2(attributed + unattributedUsd), {
      knownAsOf: typeof org?.known_as_of === 'string' ? org.known_as_of : null,
      notBilled: vendorsNotBilled(resolved.lines, VENDOR_NAMES),
    }),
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
