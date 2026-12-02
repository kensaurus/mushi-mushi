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
  expected: { category?: string[]; severity?: string[]; agreed?: boolean }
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
    return { id: c.id, score: ok ? 1 : 0, passed: ok, got: { agreed } }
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

function lines(list: unknown): string[] {
  return Array.isArray(list) ? list.map((x) => String(x)) : []
}

/** The Stage 1 user message, in fast-filter's layout (without the optional playbook sections). */
export function stage1EvalUserPrompt(input: Record<string, unknown>): string {
  const consoleErrors = lines(input.consoleErrors).join('\n')
  const failedRequests = lines(input.failedRequests).join('\n')
  return `## User Report
- Category: ${String(input.userCategory ?? 'other')}
- Description: ${String(input.description ?? '')}

## Context
- URL: ${String(input.url ?? 'unknown')}
- Browser: Mozilla/5.0 (golden set)
${consoleErrors ? `\n## Console Errors\n${consoleErrors}` : ''}
${failedRequests ? `\n## Failed Requests\n${failedRequests}` : ''}`
}

/** The Stage 2 user message, in classify-report's layout (no code, ontology or inventory context). */
export function stage2EvalUserPrompt(input: Record<string, unknown>): string {
  const x = (input.extraction ?? {}) as Record<string, unknown>
  const env = (input.environment ?? {}) as Record<string, any>
  const ev = (input.evidence ?? null) as Record<string, any> | null
  const evidence = ev
    ? `\n## Sanitized Evidence (Stage 1 air-gap output)
- Console errors: ${ev.console?.errorCount ?? 0}
- Console warnings: ${ev.console?.warnCount ?? 0}
- Top error types: ${(ev.console?.topErrorTypes ?? []).join(', ') || 'none'}
- Network failures: ${ev.network?.failureCount ?? 0}
- Status buckets: ${JSON.stringify(ev.network?.statusBuckets ?? {})}
- Failed methods: ${(ev.network?.topMethods ?? []).join(', ') || 'none'}
- Performance: LCP ${ev.perf?.lcp ?? '?'}ms · FCP ${ev.perf?.fcp ?? '?'}ms · CLS ${ev.perf?.cls ?? '?'} · INP ${ev.perf?.inp ?? '?'}ms · TTFB ${ev.perf?.ttfb ?? '?'}ms · LongTasks ${ev.perf?.longTasks ?? 0}
- Replay: none
- App diagnostics: none`
    : '\n## Sanitized Evidence: not yet computed'
  return `## Stage 1 Extraction (structured, trusted)
- Symptom: ${x.symptom ?? 'unknown'}
- Action: ${x.action ?? 'unknown'}
- Expected: ${x.expected ?? 'unknown'}
- Actual: ${x.actual ?? 'unknown'}
- Emotion: not captured
- Stage 1 Category: ${x.category ?? 'other'}
- Stage 1 Severity: ${x.severity ?? 'unknown'}
- Stage 1 Confidence: ${x.confidence ?? 'unknown'}

## Trusted Environment Metadata
- Page URL: ${env.url || 'unknown'}
- Viewport: ${env.viewport?.width ?? '?'}x${env.viewport?.height ?? '?'}
- Platform: ${env.platform || 'unknown'}
${evidence}

## Relevant Code Files
Code context unavailable (golden set). Do not speculate about specific file names or code you cannot see.`
}
