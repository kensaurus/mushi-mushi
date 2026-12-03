/**
 * FILE: packages/server/supabase/functions/_shared/break-even/lines.ts
 * PURPOSE: Cost lines and which one counts (ADR 0098). Pure: no I/O.
 *
 * Every monthly cost is a line: a component (`supabase.compute`, `llm.mushi`),
 * the vendor it is billed by, a formula with its inputs, where the number came
 * from and how sure it is. Several candidates can describe the same component
 * of the same app; exactly one counts, by this precedence:
 *
 *   1. override   an owner's or admin's own figure, labelled as theirs
 *   2. bill       an imported bill from that vendor (it replaces every
 *                 estimated line of the same vendor for that app, so nothing
 *                 is counted twice)
 *   3. importer   a measured line the cost importer posted
 *   4. estimator  what Mushi derives from what it already reads
 *
 * Within one rank the newest line wins. Lines that lost stay visible as
 * "superseded" in the drill-down.
 */

export const COST_SOURCES = ['override', 'bill', 'measured', 'repo_derived', 'list_price', 'assumption'] as const
export type CostSource = (typeof COST_SOURCES)[number]
export const CONFIDENCES = ['high', 'medium', 'low'] as const
export type Confidence = (typeof CONFIDENCES)[number]
export type LineOrigin = 'override' | 'bill' | 'importer' | 'estimator'
export type LineKind = 'fixed' | 'variable_per_payer'

export interface CostShare {
  /** What is shared, e.g. "supabase:<ref>" or "sentry:<org>". */
  key: string
  /** This app's fraction of the shared cost (0..1). */
  fraction: number
  /** How the fraction was found, e.g. "measured: table bytes" or "even split across 4 apps". */
  basis: string
  /** The whole shared cost before the split. */
  totalUsd: number
}

export interface CostLine {
  /** Null: belongs to no app (shown as unattributed). */
  projectId: string | null
  component: string
  vendor: string
  kind: LineKind
  label: string
  /** For a fixed line: USD per month. For a variable line: USD per payer per month (the median). */
  monthlyUsd: number
  /** For a variable line: the p90 per payer per month, when measured. */
  p90Usd?: number | null
  formula: string
  inputs: Record<string, string | number | boolean | null>
  source: CostSource
  confidence: Confidence
  /** ISO time the inputs were read. */
  asOf: string
  origin: LineOrigin
  share?: CostShare | null
}

const RANK: Record<LineOrigin, number> = { override: 0, bill: 1, importer: 2, estimator: 3 }

export interface ResolvedLines {
  /** One line per (app, kind, component), the one that counts. */
  lines: CostLine[]
  /** Candidates that lost, with the reason. */
  superseded: Array<CostLine & { supersededBy: string }>
}

const keyOf = (l: CostLine) => `${l.projectId ?? '-'}|${l.kind}|${l.component}`

export function resolveLines(candidates: readonly CostLine[]): ResolvedLines {
  // A bill covers its vendor for that app: estimated lines of the same vendor step aside.
  const billed = new Set(candidates.filter((l) => l.origin === 'bill').map((l) => `${l.projectId ?? '-'}|${l.vendor}`))
  const superseded: ResolvedLines['superseded'] = []
  const pool: CostLine[] = []
  for (const l of candidates) {
    if ((l.origin === 'importer' || l.origin === 'estimator') && l.kind === 'fixed' && billed.has(`${l.projectId ?? '-'}|${l.vendor}`)) {
      superseded.push({ ...l, supersededBy: `the imported ${l.vendor} bill` })
    } else pool.push(l)
  }
  const best = new Map<string, CostLine>()
  for (const l of pool) {
    const k = keyOf(l)
    const cur = best.get(k)
    if (!cur) {
      best.set(k, l)
      continue
    }
    const better = RANK[l.origin] < RANK[cur.origin] || (RANK[l.origin] === RANK[cur.origin] && l.asOf > cur.asOf)
    const [win, lose] = better ? [l, cur] : [cur, l]
    best.set(k, win)
    superseded.push({ ...lose, supersededBy: win.origin === 'override' ? 'your figure' : `a ${win.origin} line` })
  }
  return { lines: [...best.values()], superseded }
}

const CONF_ORDER: Record<Confidence, number> = { high: 0, medium: 1, low: 2 }

export interface AppCost {
  monthlyUsd: number
  /** The weakest confidence among the lines that add up to the total. */
  confidence: Confidence
  /** True when any counted line is not measured, billed or the owner's own figure. */
  estimated: boolean
  fixed: CostLine[]
  variable: CostLine | null
}

/** The cost of one app from its resolved lines. Null monthly cost when it has no fixed line at all. */
export function appCost(lines: readonly CostLine[]): AppCost | null {
  const fixed = lines.filter((l) => l.kind === 'fixed')
  const variables = lines.filter((l) => l.kind === 'variable_per_payer')
  // Several variable components add up per payer (LLM, TTS, storage).
  const variable: CostLine | null = variables.length === 0
    ? null
    : variables.length === 1
      ? variables[0]
      : {
          ...variables[0],
          component: 'variable.total',
          label: 'Variable cost per payer',
          monthlyUsd: variables.reduce((n, l) => n + l.monthlyUsd, 0),
          p90Usd: variables.every((l) => l.p90Usd != null) ? variables.reduce((n, l) => n + (l.p90Usd ?? 0), 0) : null,
          formula: variables.map((l) => l.label).join(' + '),
          confidence: worst(variables.map((l) => l.confidence)),
        }
  if (fixed.length === 0) return variable ? { monthlyUsd: 0, confidence: 'low', estimated: true, fixed: [], variable } : null
  return {
    monthlyUsd: fixed.reduce((n, l) => n + l.monthlyUsd, 0),
    confidence: worst(fixed.map((l) => l.confidence)),
    estimated: fixed.some((l) => !['measured', 'bill', 'override'].includes(l.source)),
    fixed,
    variable,
  }
}

function worst(cs: Confidence[]): Confidence {
  return cs.reduce<Confidence>((w, c) => (CONF_ORDER[c] > CONF_ORDER[w] ? c : w), 'high')
}

/**
 * Split one shared monthly cost across apps. With measured weights the split
 * follows them; without, it is even and says so. Apps with a zero weight still
 * get a share when every weight is zero (even split).
 */
export function splitShared(
  totalUsd: number,
  apps: readonly string[],
  weights: Record<string, number> | null,
  weightBasis: string,
): Array<{ projectId: string; usd: number; fraction: number; basis: string }> {
  if (apps.length === 0) return []
  const w = weights ? apps.map((a) => Math.max(0, weights[a] ?? 0)) : apps.map(() => 0)
  const sum = w.reduce((n, x) => n + x, 0)
  return apps.map((projectId, i) => {
    const fraction = sum > 0 ? w[i] / sum : 1 / apps.length
    const basis = sum > 0 ? weightBasis : apps.length === 1 ? 'not shared' : `even split across ${apps.length} apps (no measured share yet)`
    return { projectId, usd: totalUsd * fraction, fraction, basis }
  })
}

/**
 * The owner's own estimate of the monthly total against what the lines add up
 * to. The estimate is not a bill, so the card calls it "your figure
 * (estimate)" and the residual "not yet imported": `notBilled` names the
 * vendors with a cost line but no imported bill, and a vendor with no line at
 * all is in the residual too.
 */
export interface Calibration {
  /** The owner's figure; always an estimate, never a bill. */
  knownMonthlyUsd: number
  /** When the owner set it (YYYY-MM-DD), when known. */
  knownAsOf: string | null
  attributedUsd: number
  /** known − attributed: positive is cost not imported yet; negative means the lines exceed the owner's figure. */
  residualUsd: number
  /** Vendors with a cost line above $0 and no imported bill, by display name. */
  notBilled: string[]
}

/**
 * Vendors with a fixed line above $0 and no imported bill line, sorted;
 * `names` maps a vendor id to how it reads. A measured line or an owner's
 * figure is not a bill, so its vendor is listed until its bill is imported.
 */
export function vendorsNotBilled(lines: Pick<CostLine, 'vendor' | 'source' | 'kind' | 'monthlyUsd'>[], names: Record<string, string> = {}): string[] {
  const billed = new Set<string>()
  const seen = new Set<string>()
  for (const l of lines) {
    if (l.kind !== 'fixed') continue
    // A $0 line (a fee under its free threshold) leaves nothing to import.
    if (l.monthlyUsd > 0) seen.add(l.vendor)
    if (l.source === 'bill') billed.add(l.vendor)
  }
  return [...seen].filter((v) => !billed.has(v)).map((v) => names[v] ?? v).sort((a, b) => a.localeCompare(b))
}

export function calibrate(knownMonthlyUsd: number | null, attributedUsd: number, extra: { knownAsOf?: string | null; notBilled?: string[] } = {}): Calibration | null {
  if (knownMonthlyUsd === null || !Number.isFinite(knownMonthlyUsd) || knownMonthlyUsd < 0) return null
  return { knownMonthlyUsd, knownAsOf: extra.knownAsOf ?? null, attributedUsd, residualUsd: knownMonthlyUsd - attributedUsd, notBilled: extra.notBilled ?? [] }
}
