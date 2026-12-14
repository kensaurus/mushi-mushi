/**
 * FILE: apps/admin/src/lib/whyCard.ts
 * PURPOSE: "Why Mushi Mushi thinks this" as an argument a person can check (North Star R4/G7, the
 *          owner's spec 2026-12-14, after Toulmin): the claim, the grounds it rests on, how sure it
 *          is, and what would prove it wrong. Every row comes from what the diagnosis stored:
 *            Claim      the diagnosis's root cause (stage2_analysis.rootCause, reportDiagnosisView)
 *            Grounds    the kinds of sign on the report (words, a picture, a trace) and the evidence
 *                       lines the diagnosis cited (reports.experience.evidence and the lead
 *                       hypothesis's own evidence)
 *            How sure   the evidence rung (evidenceRung.ts), never a model's number (ADR 0133)
 *            What would prove this wrong
 *                       the lead hypothesis's falsifier (experienceView.ts falsifierLine)
 *          A row with nothing stored is left out, never filled. Toulmin's warrant ("why the grounds
 *          support the claim") has no stored field, so the card has no such row (owner question).
 *          No claim, no card: without a root cause there is nothing to argue for.
 */

import { reportDiagnosisView } from './reportDiagnosis'
import { SIGN_LABEL, evidenceSentence, happenedEvidence, type AssessableReport } from './assessment'
import { falsifierLine, type ExperienceView, type LayerHypothesisView } from './experienceView'
import { EVIDENCE_RUNG, type RungView } from './evidenceRung'

export interface WhyRow {
  id: 'claim' | 'grounds' | 'qualifier' | 'falsifier'
  label: string
  text: string
}

export interface WhyReport extends AssessableReport {
  experience?: (ExperienceView & { evidence?: unknown }) | null
  status?: string | null
  stage2_analysis?: Record<string, unknown> | null
  stage2_partial?: Record<string, unknown> | null
  stage2_model?: string | null
  stage1_classification?: Record<string, unknown> | null
  processing_error?: string | null
}

const MAX_GROUNDS = 3

function strings(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((s): s is string => typeof s === 'string' && s.trim().length > 0).map((s) => s.trim()) : []
}

/** The hypothesis the diagnosis leans on: the one it expects to hold, else its first. */
function leadHypothesis(trace: readonly LayerHypothesisView[] | null | undefined): LayerHypothesisView | null {
  const list = trace ?? []
  return list.find((h) => h.test_result === 'supports') ?? list[0] ?? null
}

export function whyRows(report: WhyReport, rung: RungView): WhyRow[] {
  const view = reportDiagnosisView(report)
  const claim = view.kind === 'full' ? view.diagnosis.rootCause : null
  if (!claim) return []
  const rows: WhyRow[] = [{ id: 'claim', label: 'Claim', text: claim }]

  const happened = happenedEvidence(report)
  const lead = leadHypothesis(report.experience?.layer_trace)
  const cited = [...new Set([...strings(report.experience?.evidence), ...strings(lead?.evidence)])].slice(0, MAX_GROUNDS)
  const signs = happened.signs.map((k) => SIGN_LABEL[k])
  const grounds = [signs.length > 0 ? `On the report: ${signs.join(', ')}.` : null, ...cited].filter((s): s is string => Boolean(s))
  if (grounds.length > 0) rows.push({ id: 'grounds', label: 'Grounds', text: grounds.join('\n') })

  const r = EVIDENCE_RUNG[rung.rung]
  // Below the reproduced rung, say what the signs do show; the rung's own word says the rest.
  const detail = rung.rung === 'unreproduced' ? ` (${evidenceSentence(happened).toLowerCase()})` : ''
  rows.push({ id: 'qualifier', label: 'How sure', text: `${r.glyph} ${r.label}${detail}` })

  const falsifier = lead ? falsifierLine(lead) : null
  if (falsifier) rows.push({ id: 'falsifier', label: 'What would prove this wrong', text: falsifier })
  return rows
}
