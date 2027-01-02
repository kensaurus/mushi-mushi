/**
 * FILE: apps/admin/src/lib/reportDiagnosisGraph.ts
 * PURPOSE: The report page's "How Mushi reached this diagnosis" graph, as
 *          data. Each node is one claim Mushi made or one piece of evidence it
 *          read, placed in one of five lanes (evidence → signals → diagnosis →
 *          checks → fix), with a "needs a look" mark (no model read it, the
 *          model called it ambiguous, thin evidence, or a low Review grade;
 *          ADR 0134), the plain-language reasoning and the field it came from.
 *
 *          Everything is read from the ReportDetail payload the page already
 *          loads; the row is model output and may be partial, so every field
 *          is read defensively. Pure and side-effect free, so the component
 *          stays UI-only and the rules are unit-tested.
 *
 *          Types and constants: reportDiagnosisModel.ts. Lane builders:
 *          reportDiagnosisNodes.ts. This file wires the edges, the path and
 *          the verdict.
 *
 *          Console audit 2026-10-20: "The story so far" said *where* a report
 *          was in Plan → Do → Check → Act but not *why* Mushi believed its
 *          diagnosis, or which claim was weak. A newcomer could not tell a
 *          confident root cause from a guess.
 */

import { LOW_CONFIDENCE, STAGE1_ONLY_DETAIL, type DiagnosisGraph, type DiagnosisNode } from './reportDiagnosisModel'
import { causeNotDiagnosed, reportDiagnosisView } from './reportDiagnosis'
import { isConfirmedLive } from './assessment'
import { mergedWords } from './bugState'
import { checkNodes, diagnosisNodes, evidenceNodes, fixNodes, signalNodes } from './reportDiagnosisNodes'
import type { ReportDetail } from '../components/report-detail/types'

/** A done bug below E4: Live once a deploy carried the fix, Merged or Shipped before, never "Fixed". */
function doneVerdict(report: ReportDetail): DiagnosisGraph['verdict'] {
  const state = report.bug_state?.state
  if (state === 'live') return { tone: 'ok', label: 'Live, not confirmed' }
  if (state === 'merged') return { tone: 'info', label: mergedWords(report.bug_state ?? {}) }
  if (state === 'closed') return { tone: 'ok', label: 'Closed, not confirmed' }
  return { tone: 'ok', label: 'Fix merged, not confirmed' }
}

function verdictFor(report: ReportDetail, byId: Map<string, DiagnosisNode>): DiagnosisGraph['verdict'] {
  const status = (report.status ?? '').toLowerCase()
  const cause = byId.get('cause')
  const judge = byId.get('judge')
  // ADR 0139: "Fixed" was said at E2 (report 156e1414). Confirmed only at E4; below it, what is true.
  if (isConfirmedLive(report)) return { tone: 'ok', label: 'Confirmed: the fix works' }
  if (status === 'fixed' || status === 'resolved' || byId.get('attempt')?.state === 'done') return doneVerdict(report)
  if (cause?.state === 'failed') return { tone: 'danger', label: 'Diagnosis failed' }
  if (cause?.state === 'pending') return { tone: 'info', label: 'Diagnosis in progress' }
  if (judge?.title.startsWith('Review disagrees')) return { tone: 'warn', label: 'Review disagrees: check the triage' }
  // Only the first check ran: it is sure of the kind of bug, not of a cause.
  // "Confident diagnosis" over "no full diagnosis" contradicted itself.
  if (causeNotDiagnosed(report)) return { tone: 'info', label: 'Sorted; cause not diagnosed' }
  const view = reportDiagnosisView(report).kind
  // Written from a template or sorted by a person: no model, so nothing to confirm.
  if (view === 'no_model') return { tone: 'info', label: cause?.title ?? 'Sorted without AI' }
  if (view === 'waiting') return { tone: 'warn', label: 'Not diagnosed yet: limit reached' }
  if (cause?.title === 'Not diagnosed') return { tone: 'warn', label: 'Not diagnosed' }
  // Stage 2 ran but wrote only its summary: no "Confident diagnosis" over "Root cause not stated".
  if (cause?.title === 'Root cause not stated') return { tone: 'info', label: 'Diagnosed; root cause not stated' }
  // ADR 0134: confident means the cause needs no look (not ambiguous, evidence of two kinds), never a model number.
  const confident = cause?.state === 'ok'
  if (confident && judge?.state === 'ok') return { tone: 'ok', label: 'Diagnosis confirmed by Review' }
  // The number never makes it confident; below the bar the header says "low confidence", so this word stays away. A Review that agreed stands.
  const saidLow = report.confidence != null && report.confidence < LOW_CONFIDENCE
  if (confident && !saidLow) return { tone: 'info', label: 'Confident diagnosis, not reviewed yet' }
  return { tone: 'warn', label: 'Likely cause, not confirmed' }
}

export function buildDiagnosisGraph(report: ReportDetail, now: number = Date.now()): DiagnosisGraph {
  const diagnosis = diagnosisNodes(report, now)
  const nodes = [
    ...evidenceNodes(report),
    ...signalNodes(report),
    ...diagnosis,
    ...checkNodes(report),
    ...fixNodes(report, diagnosis.some((n) => n.id === 'cause' && (n.state === 'ok' || n.state === 'weak'))),
  ]
  const byId = new Map(nodes.map((n) => [n.id, n]))
  const has = (id: string) => byId.has(id)

  const raw: Array<[string, string]> = []
  const firstClaim = has('symptom') ? 'symptom' : 'cause'
  raw.push(['report', firstClaim])
  for (const ev of ['browser', 'console', 'network', 'perf', 'screenshot', 'sentry']) raw.push([ev, has('cause') ? 'cause' : firstClaim])
  raw.push(['symptom', 'cause'], ['similar', 'cause'], ['code', 'cause'], ['code', 'component'])
  raw.push(['cause', 'component'], ['cause', 'fixdir'], ['component', 'fixdir'])
  raw.push(['cause', 'judge'], ['component', 'judge'], ['symptom', 'repro'], ['cause', 'repro'])
  raw.push(['fixdir', 'attempt'], ['repro', 'attempt'], ['attempt', 'next'], ['judge', 'next'])
  if (!has('attempt')) raw.push(['fixdir', 'next'], ['repro', 'next'])
  const seen = new Set<string>()
  const edges = raw.filter(([a, b]) => {
    const key = `${a}>${b}`
    if (!has(a) || !has(b) || a === b || seen.has(key)) return false
    seen.add(key)
    return true
  })

  const path = ['report', 'symptom', 'cause', 'component', 'judge', 'repro', 'attempt', 'next'].filter(has)
  return { nodes, edges, path, verdict: verdictFor(report, byId) }
}

/** The node to open first: the first marked node on the path, else the root cause. */
export function initialDiagnosisSelection(graph: DiagnosisGraph): string | null {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]))
  const flagged = graph.path.find((id) => byId.get(id)?.needsLook)
  if (flagged) return flagged
  // A quick summary has no diagnosis to explain, and the page already says
  // so above the graph: open on the next step instead of repeating it in the
  // side panel (round-3 sweep 2026-11-19).
  const cause = byId.get('cause')
  if (cause && cause.detail === STAGE1_ONLY_DETAIL && byId.has('next')) return 'next'
  return byId.has('cause') ? 'cause' : graph.path[0] ?? null
}
