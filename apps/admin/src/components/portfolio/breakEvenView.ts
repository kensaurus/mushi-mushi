/**
 * FILE: apps/admin/src/components/portfolio/breakEvenView.ts
 * PURPOSE: What each break-even cell says (ADR 0098). Pure, for the card and
 *          its tests. A number that is not known is a word that says why,
 *          never a 0.
 */

import type { BadgeTone } from '../ui/layout'
import type { AppPrice, BreakEvenApp, BreakEvenResponse, CostLine, CostSource, PayerSource, PriceOption, PricePeriod } from '../../lib/breakEvenTypes'
import { consoleDate } from '../../lib/format'
import { formatUsd } from './portfolioView'
import { isPublicDemo } from '../../lib/publicDemo'

export const SOURCE_LABEL: Record<CostSource, { word: string; tone: BadgeTone; hint: string }> = {
  measured: { word: 'Measured', tone: 'ok', hint: 'Read from usage or a cost report.' },
  bill: { word: 'Bill', tone: 'ok', hint: 'From an imported bill.' },
  override: { word: 'Your figure', tone: 'info', hint: 'Set by an owner or admin; it wins over every other line.' },
  repo_derived: { word: 'From the repo', tone: 'info', hint: 'Derived from the app’s code and configuration.' },
  list_price: { word: 'List price', tone: 'info', hint: 'The vendor’s public price, read on the date shown.' },
  assumption: { word: 'Assumption', tone: 'warn', hint: 'A guess until something measured replaces it. Run the cost importer or set your figure.' },
}

export const CATEGORY_LABEL: Record<string, string> = {
  overall: 'All categories',
  business: 'Business',
  education: 'Education',
  gaming: 'Gaming',
  health_fitness: 'Health & Fitness',
  media_entertainment: 'Media & Entertainment',
  photo_video: 'Photo & Video',
  productivity: 'Productivity',
  shopping: 'Shopping',
  social_lifestyle: 'Social & Lifestyle',
  travel: 'Travel',
  utilities: 'Utilities',
}

export interface Cell {
  text: string
  title?: string
  tone?: BadgeTone
  /** Nothing to show yet: drawn as a hatched dash with the reason. */
  muted?: boolean
}

const plural = (n: number, w: string) => `${n.toLocaleString('en-US')} ${w}${n === 1 ? '' : 's'}`

export function costCell(a: BreakEvenApp): Cell {
  if (!a.cost || a.cost.fixed.length === 0) return { text: '—', muted: true, title: 'No cost data yet. Import a bill or run the cost importer.' }
  const kind = a.cost.estimated ? `Estimate, ${a.cost.confidence} confidence` : 'Measured or billed'
  return { text: formatUsd(a.cost.monthlyUsd), title: `${kind}. ${plural(a.cost.fixed.length, 'line')}: open the row to see how.`, tone: a.cost.estimated ? (a.cost.confidence === 'low' ? 'warn' : 'info') : 'ok' }
}

function sourceName(s: PayerSource): string {
  return s.source === 'revenuecat' ? 'RevenueCat' : 'Stripe'
}

export function payerSourceText(s: PayerSource): string {
  if (s.state === 'read') return `${sourceName(s)}: ${s.count}`
  if (s.state === 'shared_unsplit') return `${sourceName(s)}: ${s.projectTotal} across ${s.apps} apps sharing one project, not split by app`
  return `${sourceName(s)}: ${s.state === 'not_connected' ? 'not connected' : 'could not read'} (${s.reason})`
}

/** Where payments sources are connected (Portfolio → Spend → Connected sources). */
export const CONNECT_PAYMENTS_PATH = '/portfolio?tab=spend#portfolio-connectors'

/**
 * How to make "Paying now" count, or null when it already does: which rail to
 * connect for this app (RevenueCat for store sales, Stripe for web sales) and
 * what the connector needs. Store vs web comes from the app's channel mix.
 */
export function payersConnectHint(a: BreakEvenApp): string | null {
  const p = a.result.payers
  if (a.inputs.notSold || p.state === 'known' || p.sources.some((s) => s.state === 'shared_unsplit' || s.state === 'error')) return null
  const { appStore, play, stripe } = a.inputs.mix
  const store = appStore + play > 0
  const web = stripe > 0 || !store
  const rails = [
    store ? 'RevenueCat for App Store and Google Play sales (its v2 secret key, then this app’s RevenueCat project id)' : null,
    web ? 'Stripe for web sales (a restricted read-only key, then the app key in the `app` metadata of its Stripe prices)' : null,
  ].filter(Boolean)
  return `To count paying customers, connect ${rails.join(', and ')} under Spend → Connected sources.`
}

export function payersCell(a: BreakEvenApp): Cell {
  const p = a.result.payers
  const detail = p.sources.map(payerSourceText).join(' · ')
  if (p.state === 'known') return { text: p.count.toLocaleString('en-US'), title: detail || undefined }
  const shared = p.sources.some((s) => s.state === 'shared_unsplit')
  if (shared) return { text: 'Shared', title: `${p.reason} ${detail}`, tone: 'neutral' }
  const how = payersConnectHint(a)
  return { text: p.reason === 'Not connected' ? 'Not connected' : 'Could not read', title: [detail || p.reason, how].filter(Boolean).join(' '), muted: p.reason === 'Not connected', tone: p.reason === 'Not connected' ? undefined : 'danger' }
}

/**
 * The command that runs the cost importer for this team. The key goes in the
 * environment, never in the command's arguments or a file in the repository.
 */
export function costImporterCommand(orgId: string): string {
  return [
    'git clone --depth 1 https://github.com/kensaurus/mushi-mushi && cd mushi-mushi',
    `MUSHI_API_KEY=<your importer key> node scripts/cost-import.mjs --org ${orgId} --config ~/mushi-cost-import.json --dry-run --out ~/mushi-cost-dry.json`,
    `MUSHI_API_KEY=<your importer key> node scripts/cost-import.mjs --org ${orgId} --config ~/mushi-cost-import.json`,
  ].join('\n')
}

export function targetCell(a: BreakEvenApp): Cell {
  const r = a.result
  switch (r.state) {
    case 'no_cost':
      return { text: '—', muted: true, title: 'No cost yet, so no target.' }
    case 'no_price':
      return { text: 'Set a price', tone: 'neutral', title: 'A target needs the price one payer pays.' }
    case 'not_sold':
      return { text: 'Not sold', tone: 'neutral', title: 'Marked not sold: its cost counts in the team total, and it has no target. Change it under How?.' }
    case 'never':
      return { text: 'Never at this price', tone: 'danger', title: `Each ${r.unit === 'sale' ? 'sale' : 'payer'} costs more than it brings: margin ${formatUsd(r.marginUsd ?? 0)}.` }
    default: {
      // A target on the assumed price is marked, so it never reads as the app's own.
      const assumed = a.inputs.price.source === 'assumed'
      const why = assumed ? ` On the assumed price (${priceOptionText(a.inputs.price.chosen)}): set the app's price under How?.` : ''
      const tone = assumed ? ('warn' as const) : undefined
      if (r.unit === 'sale') {
        const what = a.inputs.price.chosen.period === 'pack' ? 'packs' : 'sales'
        return { text: `${(r.target ?? 0).toLocaleString('en-US')} ${what}/mo`, tone, title: `A one-time price: ceil(${formatUsd(r.monthlyCostUsd ?? 0)} ÷ ${formatUsd(r.marginUsd ?? 0)} net per sale) ${what} a month.${r.caveat ? ` ${r.caveat}` : ''}${why}` }
      }
      const p90 = r.p90Target === 'never' ? ' If payers cost what the p90 user costs, this price never breaks even.' : typeof r.p90Target === 'number' ? ` If payers cost what the p90 user costs: ${r.p90Target}.` : ''
      return { text: (r.target ?? 0).toLocaleString('en-US'), tone, title: `ceil(${formatUsd(r.monthlyCostUsd ?? 0)} ÷ ${formatUsd(r.marginUsd ?? 0)} margin per payer).${p90}${why}` }
    }
  }
}

export function gapCell(a: BreakEvenApp): Cell {
  const r = a.result
  if (r.state === 'covered') return { text: 'Covered', tone: 'ok', title: 'Paying customers cover the monthly cost.' }
  if (r.gapUsd === null) return { text: '—', muted: true, title: r.target === null ? 'No target yet.' : 'Paying customers are not known, so the gap is not either.' }
  return { text: `${formatUsd(r.gapUsd)}/mo`, title: `${plural(r.gapPayers ?? 0, 'more payer')} needed. Still uncovered each month: cost − paying now × margin.` }
}

export function installsCell(a: BreakEvenApp): Cell {
  const i = a.result.installs
  if (!i) return { text: '—', muted: true, title: a.result.state === 'covered' ? 'Already covered.' : 'Needs a target and the paying customers now.' }
  return { text: `≈ ${i.count.toLocaleString('en-US')}`, title: `${i.conversion.label}`, tone: i.conversion.basis === 'benchmark' ? 'neutral' : 'info' }
}

export function installsBasis(a: BreakEvenApp): string | null {
  const b = a.result.installs?.conversion.basis
  return b === 'measured' ? 'measured' : b === 'override' ? 'your figure' : b === 'benchmark' ? 'benchmark' : null
}

/** The headline under the card title, for the whole team. */
export function headline(d: BreakEvenResponse): string {
  const t = d.totals
  if (t.appsWithCost === 0 && d.unattributed.usd === 0) return 'Import a bill or run the estimator to set a target.'
  const parts = [`${formatUsd(t.monthlyCostUsd)} a month to cover across ${plural(t.appsWithCost, 'app')}`]
  // Apps whose payers are not known are named, so a team total never reads as complete when it is not.
  const unknown = d.apps.filter((a) => !a.inputs.notSold && a.result.payers.state === 'unknown').length
  const partial = unknown > 0 ? ` (${plural(unknown, 'app')} not counted)` : ''
  parts.push(t.payersNow === null ? 'paying customers not connected' : `${plural(t.payersNow, 'paying customer')} now${partial}`)
  if (t.target !== null) parts.push(`target ${t.target.toLocaleString('en-US')} across ${plural(t.appsWithTarget, 'priced app')}`)
  if (t.gapUsd !== null && t.gapUsd > 0) parts.push(`${formatUsd(t.gapUsd)} a month still uncovered${partial}`)
  if (t.appsPriceAssumed > 0) parts.push(`${plural(t.appsPriceAssumed, 'app')} on an assumed price`)
  if ((t.appsNotSold ?? 0) > 0) parts.push(`${plural(t.appsNotSold ?? 0, 'app')} not sold`)
  return `${parts.join(' · ')}.`
}

export function hasAnyCost(d: BreakEvenResponse): boolean {
  return d.totals.appsWithCost > 0 || d.unattributed.lines.length > 0
}

const PER: Record<PricePeriod, string> = { month: 'a month', year: 'a year', lifetime: 'once (lifetime)', pack: 'a pack' }

/** "$5.49 a month", "¥450 a month", "$3.49 a pack". */
function priceText(p: AppPrice): string {
  const amount = p.currency === 'JPY' ? `¥${Math.round(p.amount).toLocaleString('en-US')}` : `$${(Math.round(p.amount * 100) / 100).toFixed(2)}`
  return `${amount} ${PER[p.period]}`
}

/** A price with its USD value when converted. */
function priceOptionText(o: PriceOption): string {
  return o.fx ? `${priceText(o)} (≈ ${formatUsd(o.amountUsd)} at ${o.fx.rate} per USD, ${o.fx.rateDate})` : priceText(o)
}

/** Where an app's prices come from, in words: the source order is connector, entered, assumed. */
export function priceSourceText(a: BreakEvenApp): string {
  if (a.inputs.notSold) return 'none: marked not sold, so this app has no target.'
  const p = a.inputs.price
  const others = p.options.filter((o) => o !== p.chosen && !(o.amount === p.chosen.amount && o.period === p.chosen.period && o.currency === p.chosen.currency))
  const also = others.length ? ` Also sold: ${others.map(priceOptionText).join(', ')}.` : ''
  const unused = p.enteredUnused.length ? ` Your prices (${p.enteredUnused.map(priceText).join(', ')}) are not used while a connector reads one.` : ''
  switch (p.source) {
    case 'revenuecat':
    case 'stripe': {
      const o = p.chosen.origin as Extract<PriceOption['origin'], { ref: string }>
      return `${priceOptionText(p.chosen)} from ${p.source === 'revenuecat' ? 'the RevenueCat current offering' : 'Stripe'} (${o.ref}${o.asOf ? `, read ${shortDate(o.asOf)}` : ''}).${also}${unused}`
    }
    case 'entered':
      return `${priceOptionText(p.chosen)}, your figure.${also}`
    default:
      return `${priceOptionText(p.chosen)}, assumed: the median monthly price in RevenueCat's State of Subscription Apps 2026 (read ${p.chosen.origin.kind === 'assumed' ? shortDate(p.chosen.origin.readDate) : ''}). No connector reads a price for this app and none is set. Set one below.`
  }
}

export function shortDate(iso: string): string {
  return consoleDate(iso, { timeZone: 'UTC' })
}

export function pct(n: number): string {
  return `${Math.round(n * 1000) / 10}%`
}

/**
 * The Supabase project a cost line is for, from the estimator's inputs or the
 * importer's share key, and when Mushi last read that binding. Null for any
 * other vendor. Shown so an app bound to an old project is easy to spot.
 */
export function supabaseBinding(line: CostLine): { ref: string; observedAt: string | null } | null {
  if (line.vendor !== 'supabase') return null
  const fromInputs = typeof line.inputs?.projectRef === 'string' ? line.inputs.projectRef : null
  const fromShare = line.share?.key.startsWith('supabase:') ? line.share.key.slice('supabase:'.length) : null
  const ref = fromInputs ?? fromShare
  if (!ref) return null
  return { ref, observedAt: typeof line.inputs?.observedAt === 'string' ? line.inputs.observedAt : null }
}

/** The public demo app(s) stay out of the rows and the team totals. */
export function withoutDemo(d: BreakEvenResponse, demoIds: ReadonlySet<string>): BreakEvenResponse {
  const isDemo = (a: BreakEvenApp) => demoIds.has(a.projectId) || isPublicDemo({ name: a.name, slug: null })
  const hidden = d.apps.filter(isDemo)
  if (hidden.length === 0) return d
  const apps = d.apps.filter((a) => !isDemo(a))
  const cost = (a: BreakEvenApp) => (a.cost?.fixed.length ? a.cost.monthlyUsd : 0)
  const hiddenCost = hidden.reduce((n, a) => n + cost(a), 0)
  // As on the server: an app on the assumed price is not added into the team's target or gap.
  const counted = apps.filter((a) => a.inputs.price.source !== 'assumed')
  const withTarget = counted.filter((a) => a.result.target !== null)
  const gaps = counted.map((a) => a.result.gapUsd).filter((g): g is number => g !== null)
  return {
    ...d,
    apps,
    totals: {
      ...d.totals,
      monthlyCostUsd: Math.round((d.totals.monthlyCostUsd - hiddenCost) * 100) / 100,
      appsWithCost: apps.filter((a) => a.cost?.fixed.length).length,
      target: withTarget.length ? withTarget.reduce((n, a) => n + (a.result.target ?? 0), 0) : null,
      appsWithTarget: withTarget.length,
      appsNever: apps.filter((a) => a.result.state === 'never').length,
      appsPriceAssumed: apps.filter((a) => a.inputs.price.source === 'assumed').length,
      gapUsd: gaps.length ? Math.round(gaps.reduce((n, g) => n + g, 0) * 100) / 100 : null,
    },
    calibration: d.calibration ? { ...d.calibration, attributedUsd: d.calibration.attributedUsd - hiddenCost, residualUsd: d.calibration.residualUsd + hiddenCost } : null,
  }
}
