/**
 * FILE: apps/admin/src/lib/reportDiagnosisModel.ts
 * PURPOSE: Types and constants for the report page's diagnosis graph
 *          ("How Mushi reached this diagnosis"). Builders live in
 *          reportDiagnosisNodes.ts, assembly in reportDiagnosisGraph.ts.
 */

export type DiagnosisLane = 'evidence' | 'signal' | 'diagnosis' | 'check' | 'fix'

export const DIAGNOSIS_LANES: ReadonlyArray<{ id: DiagnosisLane; label: string; hint: string }> = [
  { id: 'evidence', label: 'Evidence', hint: 'What came in' },
  { id: 'signal', label: 'Signals', hint: 'What the fast filter read' },
  { id: 'diagnosis', label: 'Diagnosis', hint: 'What Mushi Mushi concluded' },
  { id: 'check', label: 'Checks', hint: 'How sure it is' },
  { id: 'fix', label: 'Fix', hint: 'What was tried, what is next' },
]

/**
 * observed: a fact; ok / weak / failed: a claim and how it held up; pending:
 * running now; unchecked: never checked and nothing running (the judge grades
 * a sample, so most reports are never graded: "Not graded yet · in progress"
 * said both, R2 sweep 2026-11-18); open: a step for you.
 */
type DiagnosisNodeState = 'observed' | 'ok' | 'weak' | 'failed' | 'pending' | 'unchecked' | 'open' | 'done'

export interface DiagnosisNode {
  id: string
  lane: DiagnosisLane
  title: string
  /** One short line under the title: counts, model, date. */
  detail: string
  state: DiagnosisNodeState
  /** 0–1 when the claim carries a model confidence or judge score. */
  confidence: number | null
  /** No model read it, the model called it ambiguous, thin evidence, failed, or missing input a fix depends on. */
  needsLook: boolean
  /** The plain-language reasoning shown in the side panel. */
  why: string
  /** The report field the node was read from, for people who want the raw value. */
  source: string
  /** Section id on the report page that holds the underlying evidence. */
  anchor?: string
  /** External link (pull request). */
  href?: string
}

export interface DiagnosisGraph {
  nodes: DiagnosisNode[]
  /** Directed: [from, to]; both ends exist in `nodes`. */
  edges: Array<[string, string]>
  /** The chain of reasoning, in order, as node ids. */
  path: string[]
  verdict: { tone: 'ok' | 'warn' | 'danger' | 'info'; label: string }
}

/**
 * Stage 2 below this called the report ambiguous: its prompt defines it so. The console mirror of
 * fix-outcome-strata.ts AMBIGUOUS_BELOW (ADR 0134). It is a label, never a probability.
 */
const AMBIGUOUS_BELOW = 0.5

/**
 * The first check's claim needs a look when no model read the report (Stage 1's fallback when no
 * provider answered). Until 2026-12-08 every claim under a model confidence of 0.8 got the mark:
 * that number did not rank which fixes shipped (ADR 0134).
 */
export function symptomNeedsLook(stage1Model: string | null | undefined): boolean {
  return stage1Model === 'heuristic'
}

/**
 * The cause needs a look when Stage 2 called the report ambiguous, or when the report's stored
 * evidence is below "two kinds of evidence agree" (E0 guess, E1 one sign; ADR 0133).
 */
export function causeNeedsLook(confidence: number | null | undefined, evidenceLevel: string | null | undefined): boolean {
  if (typeof confidence === 'number' && Number.isFinite(confidence) && confidence < AMBIGUOUS_BELOW) return true
  return evidenceLevel === 'E0' || evidenceLevel === 'E1'
}

/** Section anchors on the report page (ReportDetailPage). */
export const DIAGNOSIS_ANCHORS = {
  diagnosis: 'report-diagnosis',
  userReport: 'report-user-report',
  console: 'report-console-logs',
  network: 'report-network',
  performance: 'report-performance',
  classification: 'report-classification',
} as const

/** First sentence, cut at a word near `max` characters. */
export function headline(value: string, max = 110): string {
  const first = value.split(/(?<=[.!?])\s/)[0] ?? value
  if (first.length <= max) return first
  const cut = first.slice(0, max)
  const space = cut.lastIndexOf(' ')
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).replace(/[,;:\s]+$/, '')}…`
}

/** The detail line of the diagnosis node when only the first check ran. */
export const STAGE1_ONLY_DETAIL = 'first check only'

/** Under this the page says "low confidence" beside the cause, and no line of it calls the diagnosis confident. */
export const LOW_CONFIDENCE = 0.7
