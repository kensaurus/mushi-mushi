/**
 * FILE: packages/server/supabase/functions/_shared/prompt-golden.ts
 * PURPOSE: Golden-set scoring for prompt governance (ADR 0089). A prompt
 *          version is scored against committed, synthetic cases with labels
 *          a person wrote (prompt-golden/*.json). Scoring compares labels;
 *          no model grades another model here, so the judge is measured
 *          against people, never against its own verdicts.
 *
 * No imports, no Deno or Node globals beyond Web Crypto: vitest, Deno and
 * the eval script load it as is.
 */

export type GoldenStage = 'stage1' | 'stage2' | 'judge'

export const GOLDEN_STAGES: readonly GoldenStage[] = ['stage1', 'stage2', 'judge']

export interface GoldenCase {
  id: string
  input: Record<string, unknown>
  /**
   * ADR 0131. `breakdown_agreed` (judge): the person's label for whether the case's eb_primary is right.
   * `eb_primary`: the accepted breakdown codes, scored against `output.experience.primary` (stage 2)
   * or Stage 1's flat `output.eb_primary` (its provisional breakdown, P0-1 2026-12-09).
   */
  expected: { category?: string[]; severity?: string[]; agreed?: boolean; breakdown_agreed?: boolean; eb_primary?: string[] }
}

export interface GoldenSet {
  id: string
  stage: GoldenStage
  revision: number
  synthetic: true
  description: string
  minScore: number
  cases: GoldenCase[]
}

export interface GoldenCaseOutcome {
  id: string
  score: number
  passed: boolean
  got: Record<string, unknown>
  error?: string
}

export interface GoldenRunSummary {
  datasetId: string
  caseCount: number
  passedCount: number
  score: number
  minScore: number
  baselineScore: number | null
  passed: boolean
  results: GoldenCaseOutcome[]
}

function lower(v: unknown): string {
  return typeof v === 'string' ? v.trim().toLowerCase() : ''
}

/** Score one model output against one case's labels: the share of labels it got right. */
export function scoreGoldenCase(stage: GoldenStage, c: GoldenCase, output: Record<string, unknown> | null): GoldenCaseOutcome {
  if (!output) return { id: c.id, score: 0, passed: false, got: {}, error: 'no output' }
  if (stage === 'judge') {
    const agreed = output.classification_agreed
    const ok = typeof agreed === 'boolean' && agreed === c.expected.agreed
    // A case labelled for how the experience broke scores that too, half each; older cases score as before.
    if (typeof c.expected.breakdown_agreed !== 'boolean') return { id: c.id, score: ok ? 1 : 0, passed: ok, got: { agreed } }
    const breakdownAgreed = output.breakdown_agreed
    const bdOk = typeof breakdownAgreed === 'boolean' && breakdownAgreed === c.expected.breakdown_agreed
    const score = ((ok ? 1 : 0) + (bdOk ? 1 : 0)) / 2
    return { id: c.id, score, passed: ok && bdOk, got: { agreed, breakdown_agreed: breakdownAgreed } }
  }
  const checks: boolean[] = []
  const got: Record<string, unknown> = {}
  if (c.expected.category) {
    got.category = output.category
    checks.push(c.expected.category.map((x) => x.toLowerCase()).includes(lower(output.category)))
  }
  if (c.expected.severity) {
    got.severity = output.severity
    checks.push(c.expected.severity.map((x) => x.toLowerCase()).includes(lower(output.severity)))
  }
  if (c.expected.eb_primary) {
    const experience = output.experience
    const primary = stage === 'stage1'
      ? output.eb_primary
      : experience && typeof experience === 'object' ? (experience as Record<string, unknown>).primary : undefined
    got.eb_primary = primary ?? null
    checks.push(c.expected.eb_primary.map((x) => x.toLowerCase()).includes(lower(primary)))
  }
  const score = checks.length ? checks.filter(Boolean).length / checks.length : 0
  return { id: c.id, score, passed: score === 1, got }
}

/**
 * Pass means: at or above the set's floor, and at or above the active
 * version's score on the same set and model when there is one.
 */
export function summariseGoldenRun(
  set: GoldenSet,
  outcomes: readonly GoldenCaseOutcome[],
  baselineScore: number | null,
): GoldenRunSummary {
  const caseCount = set.cases.length
  const total = outcomes.reduce((n, o) => n + o.score, 0)
  // Rounded so the stored score and the database's `passed` check agree.
  const score = caseCount ? Math.round((total / caseCount) * 10000) / 10000 : 0
  const baseline = baselineScore == null ? null : Math.round(baselineScore * 10000) / 10000
  return {
    datasetId: set.id,
    caseCount,
    passedCount: outcomes.filter((o) => o.passed).length,
    score,
    minScore: set.minScore,
    baselineScore: baseline,
    passed: score >= set.minScore && (baseline == null || score >= baseline),
    results: [...outcomes],
  }
}

/** sha256 hex of JSON.stringify(value): the same bytes in Deno, Node and the CI check. */
export async function canonicalSha256(value: unknown): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify(value))
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

