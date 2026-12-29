/**
 * FILE: packages/server/supabase/functions/_shared/fix-outcome-strata.ts
 * PURPOSE: ADR 0134. Fix offers and fixes that start with no person follow what shipped for this
 *          kind of report, not the number a model gave it.
 *
 *          A kind of report is how it was diagnosed (none, stage1, stage2, rule) x where it came
 *          from (widget, api, sentry, alarm, check, other). Each night judge-batch counts, per
 *          kind, the fixes attempted in the last 60 days and how many shipped clean (merged or
 *          shipped, and the signal did not come back), and certifyStrata() turns the counts into
 *          three answers per kind:
 *            - look_first: fixes for this kind provably ship less than one time in three (exact
 *              90% upper bound below 1/3, Bonferroni over kinds). The Fix offer leads with "look
 *              first" (bug-state.ts offersFix);
 *            - auto_certified: they provably ship more often than not (exact lower bound at least
 *              0.5), from at least three projects, none over half. Automatic fixes and a lane
 *              picking an open report run only then (autofix-brakes.ts certifiedFor);
 *            - spend_certified: the same at 1/3, for spend-down (prepaid credits).
 *          Two vetoes come from the report itself: no model diagnosed it (Stage 1's heuristic
 *          fallback when no provider answered, or nothing at all), or Stage 2 called it ambiguous
 *          (confidence under 0.5, as its prompt defines it). The model's number gates nothing else.
 *
 * WHY: on 2026-12-08 the 0.8 threshold sat on a number that did not rank outcomes (rolling AUC
 *      0.51), most of which was Stage 1's. The 124 reports at 0.40 were the no-model fallback and
 *      none of their fixes shipped clean. Learn-Then-Test (Angelopoulos et al.) frames "may this
 *      run with no person" as a multiple hypothesis test per kind; Elkan (2001) gives the offer's
 *      break-even P(ship) >= C/V.
 *
 * Pure: no Deno, database or zod imports. vitest imports it directly
 * (packages/server/src/__tests__/fix-outcome-strata.test.ts).
 */

const DIAGNOSIS_METHODS = ['none', 'stage1', 'stage2', 'rule'] as const
/** @internal Exported for tests. */
export type DiagnosisMethod = (typeof DIAGNOSIS_METHODS)[number]
const STRATA_SOURCES = ['widget', 'api', 'sentry', 'alarm', 'check', 'other'] as const
/** @internal Exported for tests. */
export type StrataSource = (typeof STRATA_SOURCES)[number]

/** The `reports.source` values of each kind; a source on no list is `other`. `check` is report-source-kind.ts SOURCE_VALUES_BY_KIND.check. */
export const SOURCES_OF_KIND: Readonly<Record<StrataSource, readonly string[]>> = {
  widget: ['widget', 'sdk'],
  api: ['api'],
  sentry: ['sentry'],
  alarm: ['cloudwatch', 'sdk_health'],
  check: [
    'site_watch', 'site_audit', 'code_audit', 'security_advisory', 'security_scan', 'library_modernizer',
    'skill_run', 'fresh_eyes', 'ux_loop', 'ux_scorecard', 'native_config', 'security_check', 'ai_scan',
  ],
  other: [],
}

/** Stage 2 below this called the report ambiguous (its prompt: "set confidence < 0.5"). */
const AMBIGUOUS_BELOW = 0.5

/**
 * The parameters ADR 0134 fixes.
 * @internal Exported for tests.
 */
export const STRATA_RULES = {
  /** Family-wise error for all kinds together (Bonferroni over kinds with n >= minN). */
  delta: 0.1,
  /** A kind with fewer decided reports than this is never certified and never "look first". */
  minN: 30,
  /** Certification needs this many projects, none over maxTopShare of the kind's reports. */
  minProjects: 3,
  maxTopShare: 0.5,
  /** Automatic fixes and lanes: a wasted unrequested PR costs half of what a shipped fix saves. */
  tauAuto: 0.5,
  /** Spend-down runs on prepaid credits that expire. */
  tauSpend: 1 / 3,
  /** The Fix offer's break-even: a wasted try costs a third of what a shipped fix saves. */
  pOffer: 1 / 3,
  /** A kind keeps a certification (or a "look first") until its bound crosses back by this much. */
  hysteresis: 0.05,
  /** The likelihood word may show only when the kind's rate is this close to the last 4 weeks. */
  wordGap: 0.05,
} as const

/** The report fields the kind is read from. Every field is optional: any row shape works. */
export interface StrataReportRow {
  source?: string | null
  confidence?: number | null
  stage1_model?: string | null
  stage2_model?: string | null
  stage2_analysis?: Record<string, unknown> | null
}

function finite(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null
  if (typeof v === 'string' && v.trim()) {
    const n = Number(v)
    return Number.isFinite(n) ? n : null
  }
  return null
}

function stage2Confidence(r: StrataReportRow): number | null {
  return finite(r.stage2_analysis?.confidence)
}

/** How the report was diagnosed. Mirrors the CASE in fix_outcome_strata_counts. */
export function diagnosisMethodOf(r: StrataReportRow): DiagnosisMethod {
  if (r.stage2_model || stage2Confidence(r) != null) return 'stage2'
  if (r.stage1_model === 'heuristic') return 'none'
  if (r.stage1_model) return 'stage1'
  return finite(r.confidence) != null ? 'rule' : 'none'
}

/**
 * Where the report came from, for its kind. Mirrors the CASE in fix_outcome_strata_counts.
 * @internal Exported for tests.
 */
export function strataSourceOf(source: string | null | undefined): StrataSource {
  if (source == null) return 'widget'
  return STRATA_SOURCES.find((kind) => SOURCES_OF_KIND[kind].includes(source)) ?? 'other'
}

function strataKey(method: DiagnosisMethod, source: StrataSource): string {
  return `${method}:${source}`
}

/** Stage 2 said the report is ambiguous. */
export function modelSaidAmbiguous(r: StrataReportRow): boolean {
  const c = stage2Confidence(r)
  return diagnosisMethodOf(r) === 'stage2' && c != null && c < AMBIGUOUS_BELOW
}

/** One kind's stored verdict (a fix_outcome_strata row, the fields the gates read). */
export interface StratumVerdict {
  method: DiagnosisMethod
  source_kind: StrataSource
  n: number
  shipped_ok: number
  look_first: boolean
  auto_certified: boolean
  spend_certified: boolean
  /** Distinct apps among the kind's fixes. Absent from older readers. */
  projects?: number
}

/**
 * Who may start a fix with no person, and at which bound (ADR 0134 §4). `spend_down_wide`: spend-down
 * on an operator's own app while MUSHI_SPEND_DOWN_WIDE_UNTIL holds (amendment, 2026-12-15).
 */
export type CertifyPurpose = 'auto' | 'spend_down' | 'spend_down_wide'

/** Kinds by strataKey. An empty map is "nothing measured yet". */
export type FixOutcomeStrata = ReadonlyMap<string, StratumVerdict>

export function strataMap(rows: readonly StratumVerdict[] | null | undefined): FixOutcomeStrata {
  const m = new Map<string, StratumVerdict>()
  for (const r of rows ?? []) m.set(strataKey(r.method, r.source_kind), r)
  return m
}

function stratumOf(strata: FixOutcomeStrata | null | undefined, r: StrataReportRow): StratumVerdict | null {
  return strata?.get(strataKey(diagnosisMethodOf(r), strataSourceOf(r.source))) ?? null
}

/** @internal Exported for tests. */
export type LookFirstReason = 'not_diagnosed' | 'ambiguous' | 'rarely_ships'

/**
 * Why a report nobody sent should lead with "look first", or null to lead with Fix. Missing
 * strata never cause "look first": a person still decides.
 */
export function lookFirstReason(r: StrataReportRow, strata: FixOutcomeStrata | null | undefined): LookFirstReason | null {
  if (diagnosisMethodOf(r) === 'none') return 'not_diagnosed'
  if (modelSaidAmbiguous(r)) return 'ambiguous'
  return stratumOf(strata, r)?.look_first ? 'rarely_ships' : null
}

const SOURCE_WORDS: Readonly<Record<StrataSource, string>> = {
  widget: 'reports from your app',
  api: 'reports sent through the API',
  sentry: 'Sentry issues',
  alarm: 'alarms',
  check: "Mushi Mushi's own check findings",
  other: 'reports from this source',
}

const METHOD_WORDS: Readonly<Record<DiagnosisMethod, string>> = {
  none: 'that no model read',
  stage1: 'read by the first check',
  stage2: 'with a deep diagnosis',
  rule: 'scored by the check itself',
}

/** A kind of report in words, for the autonomy dial's list of certified kinds. Never a number. */
export function kindWords(method: DiagnosisMethod, source: StrataSource): string {
  const s = SOURCE_WORDS[source]
  return `${s[0].toUpperCase()}${s.slice(1)} ${METHOD_WORDS[method]}`
}

/** The one sentence a "look first" report shows. Never a number (ADR 0133). */
export function lookFirstSentence(reason: LookFirstReason, source: string | null | undefined): string {
  if (reason === 'not_diagnosed') {
    return 'No person reported this, and no model could read it, so there is no diagnosis to fix from. Read the evidence before you send a fix.'
  }
  if (reason === 'ambiguous') {
    return 'No person reported this, and the diagnosis says the report is ambiguous. Read the evidence before you send a fix.'
  }
  return `No person reported this, and fixes for ${SOURCE_WORDS[strataSourceOf(source)]} like it have rarely shipped lately. Read the evidence before you send a fix.`
}

/**
 * May Mushi Mushi start this fix with no person? Only for a kind certified for that purpose, and
 * never for a report no model read or Stage 2 called ambiguous. Missing strata mean no (fail closed).
 */
export function certifiedFor(r: StrataReportRow, strata: FixOutcomeStrata | null | undefined, purpose: CertifyPurpose): boolean {
  if (diagnosisMethodOf(r) === 'none' || modelSaidAmbiguous(r)) return false
  const s = stratumOf(strata, r)
  if (!s) return false
  if (purpose === 'auto') return s.auto_certified
  return s.spend_certified || (purpose === 'spend_down_wide' && spendWideKind(s))
}

/**
 * The wider spend-down rule (ADR 0134 amendment, 2026-12-15, owner's approval for prepaid credits
 * that expire): the kind's measured rate itself reaches tauSpend, not its 90% lower bound, from at
 * least minN fixes over minProjects apps. Still never a report no model read or Stage 2 called ambiguous.
 * @internal Exported for tests.
 */
export function spendWideKind(s: StratumVerdict): boolean {
  if (s.n < STRATA_RULES.minN || s.n <= 0) return false
  if (typeof s.projects === 'number' && s.projects < STRATA_RULES.minProjects) return false
  return s.shipped_ok / s.n >= STRATA_RULES.tauSpend
}

const SPEND_WIDE_MAX_DAYS = 14

/**
 * MUSHI_SPEND_DOWN_WIDE_UNTIL "<ISO time>": spend-down's wider rule holds until then (fix-outcome-strata.ts
 * spendWideKind). A time more than SPEND_WIDE_MAX_DAYS ahead, or one that cannot be read, holds nothing,
 * so a forgotten value can never widen it for good.
 */
export function spendWideOn(now: Date, v?: string | null): boolean {
  const t = Date.parse((v ?? '').trim())
  return Number.isFinite(t) && now.getTime() < t && t - now.getTime() <= SPEND_WIDE_MAX_DAYS * 86_400_000
}

// ── Exact binomial bounds (Clopper–Pearson) ──────────────────────────────────

const logFactCache: number[] = [0]
function logFact(n: number): number {
  for (let i = logFactCache.length; i <= n; i++) logFactCache[i] = logFactCache[i - 1] + Math.log(i)
  return logFactCache[n]
}

/** P(X >= k) for X ~ Binomial(n, p). */
function binomTail(k: number, n: number, p: number): number {
  if (k <= 0) return 1
  if (k > n) return 0
  if (p <= 0) return 0
  if (p >= 1) return 1
  const lp = Math.log(p)
  const lq = Math.log1p(-p)
  let s = 0
  for (let i = k; i <= n; i++) s += Math.exp(logFact(n) - logFact(i) - logFact(n - i) + i * lp + (n - i) * lq)
  return Math.min(1, s)
}

/**
 * One-sided exact lower bound: the smallest p with P(X >= k | p) >= delta.
 * @internal Exported for tests.
 */
export function cpLower(k: number, n: number, delta: number): number {
  if (n <= 0 || k <= 0) return 0
  let lo = 0
  let hi = 1
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2
    if (binomTail(k, n, mid) < delta) lo = mid
    else hi = mid
  }
  return lo
}

/**
 * One-sided exact upper bound.
 * @internal Exported for tests.
 */
export function cpUpper(k: number, n: number, delta: number): number {
  if (n <= 0) return 1
  if (k >= n) return 1
  return 1 - cpLower(n - k, n, delta)
}

// ── Nightly certification ────────────────────────────────────────────────────

/** One group from fix_outcome_strata_counts. */
export interface StrataCountRow {
  method: string
  source_kind: string
  project_id: string
  p_raw: number | null
  recent: boolean
  n: number
  shipped_ok: number
}

/**
 * A fix_outcome_strata row to upsert.
 * @internal Exported for tests.
 */
export interface StratumRow extends StratumVerdict {
  window_days: number
  projects: number
  top_share: number
  /** Exact lower and upper bounds on the shipped-clean rate, Bonferroni over kinds. */
  lower_bound: number
  upper_bound: number
  n_recent: number
  shipped_ok_recent: number
  word_ready: boolean
  praw_auc: number | null
}

const isMethod = (v: string): v is DiagnosisMethod => (DIAGNOSIS_METHODS as readonly string[]).includes(v)
const isSource = (v: string): v is StrataSource => (STRATA_SOURCES as readonly string[]).includes(v)

/** Mann–Whitney AUC of the raw number against shipped clean, from grouped counts; null without both outcomes. */
function groupedAuc(groups: ReadonlyArray<{ p: number; n: number; k: number }>): number | null {
  const byP = new Map<number, { n: number; k: number }>()
  for (const g of groups) {
    const c = byP.get(g.p) ?? { n: 0, k: 0 }
    c.n += g.n
    c.k += g.k
    byP.set(g.p, c)
  }
  const sorted = [...byP.entries()].sort((a, b) => a[0] - b[0])
  const pos = sorted.reduce((s, [, c]) => s + c.k, 0)
  const neg = sorted.reduce((s, [, c]) => s + c.n - c.k, 0)
  if (pos === 0 || neg === 0) return null
  let negBelow = 0
  let wins = 0
  for (const [, c] of sorted) {
    const negHere = c.n - c.k
    wins += c.k * (negBelow + negHere / 2)
    negBelow += negHere
  }
  return wins / (pos * neg)
}

/**
 * Turn the grouped counts into one row per kind. `prev` carries yesterday's flags for the
 * hysteresis. Kinds with too few reports are stored too (n, no certification), so the console
 * can say "not enough fixes yet".
 */
export function certifyStrata(
  counts: readonly StrataCountRow[],
  prev: FixOutcomeStrata | null | undefined,
  windowDays: number,
): StratumRow[] {
  interface Acc { method: DiagnosisMethod; source: StrataSource; n: number; k: number; nr: number; kr: number; byProject: Map<string, number>; auc: Array<{ p: number; n: number; k: number }> }
  const acc = new Map<string, Acc>()
  let allN = 0
  let allK = 0
  for (const c of counts) {
    if (!isMethod(c.method) || !isSource(c.source_kind)) continue
    const n = Math.max(0, Math.trunc(Number(c.n) || 0))
    const k = Math.min(n, Math.max(0, Math.trunc(Number(c.shipped_ok) || 0)))
    if (n === 0) continue
    const key = strataKey(c.method, c.source_kind)
    const a: Acc = acc.get(key) ?? { method: c.method, source: c.source_kind, n: 0, k: 0, nr: 0, kr: 0, byProject: new Map<string, number>(), auc: [] }
    a.n += n
    a.k += k
    if (c.recent) {
      a.nr += n
      a.kr += k
    }
    a.byProject.set(c.project_id, (a.byProject.get(c.project_id) ?? 0) + n)
    const p = finite(c.p_raw)
    if (p != null) a.auc.push({ p, n, k })
    acc.set(key, a)
    allN += n
    allK += k
  }
  const tested = [...acc.values()].filter((a) => a.n >= STRATA_RULES.minN).length
  const d = STRATA_RULES.delta / Math.max(1, tested)
  const base = allN > 0 ? allK / allN : 0
  const H = STRATA_RULES.hysteresis
  const rows: StratumRow[] = []
  for (const a of acc.values()) {
    const was = prev?.get(strataKey(a.method, a.source))
    const enough = a.n >= STRATA_RULES.minN
    const projects = a.byProject.size
    const top = Math.max(0, ...a.byProject.values()) / a.n
    const broad = projects >= STRATA_RULES.minProjects && top <= STRATA_RULES.maxTopShare
    const lb = cpLower(a.k, a.n, d)
    const ub = cpUpper(a.k, a.n, d)
    const diagnosed = a.method !== 'none'
    const clears = (tau: number, held: boolean | undefined) => lb >= tau || (Boolean(held) && lb >= tau - H)
    const auto = diagnosed && enough && broad && clears(STRATA_RULES.tauAuto, was?.auto_certified)
    const spend = diagnosed && enough && broad && clears(STRATA_RULES.tauSpend, was?.spend_certified)
    const lookFirst = enough && (ub < STRATA_RULES.pOffer || (Boolean(was?.look_first) && ub < STRATA_RULES.pOffer + H))
    // The likelihood word (ADR 0134 §6): the kind's rate held over the last 4 weeks and beat the base rate.
    const q = a.k / a.n
    let wordReady = false
    if (a.nr >= STRATA_RULES.minN) {
      const recentRate = a.kr / a.nr
      const brier = (x: number) => (a.kr * (1 - x) ** 2 + (a.nr - a.kr) * x ** 2) / a.nr
      wordReady = Math.abs(q - recentRate) <= STRATA_RULES.wordGap && brier(q) < brier(base)
    }
    rows.push({
      method: a.method,
      source_kind: a.source,
      window_days: windowDays,
      n: a.n,
      shipped_ok: a.k,
      projects,
      top_share: round3(top),
      lower_bound: round3(lb),
      upper_bound: round3(ub),
      auto_certified: auto,
      spend_certified: spend,
      look_first: lookFirst,
      n_recent: a.nr,
      shipped_ok_recent: a.kr,
      word_ready: wordReady,
      praw_auc: (() => {
        const v = groupedAuc(a.auc)
        return v == null ? null : round3(v)
      })(),
    })
  }
  return rows.sort((x, y) => y.n - x.n)
}

function round3(v: number): number {
  return Math.round(v * 1000) / 1000
}

// ── Stage 2's "ambiguous" veto, re-measured (ADR 0134, 2026-12-09) ────────────

/** One side of the veto's evidence: fixes tried for stage 2 reports on that side of 0.5. */
interface VetoSide {
  n: number
  shippedOk: number
  /** shippedOk / n; null when nothing was tried. */
  rate: number | null
}

/** What the nightly fit stores (cron_runs.metadata.ambiguousRefusal) for the monthly re-measure. */
export interface AmbiguousRefusalEvidence {
  windowDays: number
  /** Stage 2 at 0.5 or more, with the two-sided 95% exact lower bound on its shipped-clean rate. */
  confident: VetoSide & { lower95: number | null }
  /** Stage 2 below 0.5 ("ambiguous"), with the two-sided 95% exact upper bound. */
  ambiguous: VetoSide & { upper95: number | null }
  /**
   * The veto keeps its place while the ambiguous side's upper bound stays below the confident
   * rate; false means drop it (ADR 0134). Null when either side has no fixes tried.
   */
  holds: boolean | null
}

/**
 * The evidence for Stage 2's ambiguous veto, from the same grouped counts the nightly fit reads
 * (fix_outcome_strata_counts): stage 2 rows only, split at 0.5 on `p_raw`. Outcome is the counts'
 * `shipped_ok` (shipped clean: merged or shipped and its signal did not come back), not "merged".
 * `p_raw` is the report's number rounded to two places, so a raw 0.495 counts as 0.50.
 */
export function ambiguousRefusalEvidence(counts: readonly StrataCountRow[], windowDays: number): AmbiguousRefusalEvidence {
  const confident = { n: 0, k: 0 }
  const ambiguous = { n: 0, k: 0 }
  for (const c of counts) {
    if (c.method !== 'stage2') continue
    const p = finite(c.p_raw)
    if (p == null) continue
    const n = Math.max(0, Math.trunc(Number(c.n) || 0))
    const k = Math.min(n, Math.max(0, Math.trunc(Number(c.shipped_ok) || 0)))
    const side = p < AMBIGUOUS_BELOW ? ambiguous : confident
    side.n += n
    side.k += k
  }
  const rate = (s: { n: number; k: number }) => (s.n > 0 ? round3(s.k / s.n) : null)
  const confidentRate = rate(confident)
  const upper95 = ambiguous.n > 0 ? round3(cpUpper(ambiguous.k, ambiguous.n, 0.025)) : null
  return {
    windowDays,
    confident: { n: confident.n, shippedOk: confident.k, rate: confidentRate, lower95: confident.n > 0 ? round3(cpLower(confident.k, confident.n, 0.025)) : null },
    ambiguous: { n: ambiguous.n, shippedOk: ambiguous.k, rate: rate(ambiguous), upper95 },
    holds: confidentRate == null || upper95 == null ? null : upper95 < confidentRate,
  }
}
