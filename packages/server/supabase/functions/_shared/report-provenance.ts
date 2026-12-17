/**
 * FILE: packages/server/supabase/functions/_shared/report-provenance.ts
 * PURPOSE: How a report is known, how sure it is, and whether it is a risk nobody may have felt yet
 *          (ADR 0143, Proposed). Who filed it is reporter-kind.ts; the two are apart, because an
 *          agent can file what a person lived, and a person can file what they read in code.
 *
 *          What a writer leaves empty, the insert trigger fills from the source (migration
 *          20261218210000): that rule lives in SQL only. Here: the words, the list's filters, and
 *          what a filing caller may say about its own finding.
 *
 *          A caller never says "verified". It names the audit run and the finding, and Mushi Mushi
 *          reads the verdict another model family gave it (audit-verdicts.ts). "Reproduced" needs the
 *          steps that made it happen.
 *
 *          The level is one word for lists. What it rests on is stored beside it (`evidence_checks`),
 *          because the words mean different things and one does not imply another:
 *            second_model  read against the code by a model of another family than the author
 *            fixed_rule    checked by a fixed rule that reads the thing itself (the database's own
 *                          advisor, the lockfile against the advisory feed, a live probe)
 *            reproduced    made to happen, or seen happening
 *          "Reproduced" says it happens; "verified" never does. A finding whose author's model was not
 *          recorded cannot be checked by "another" family, so a confirmation of it stays suspected.
 *
 * Pure.
 */

import { z } from 'npm:zod@3'

export const KNOWN_BY = ['lived', 'observed', 'inferred'] as const
export type KnownBy = (typeof KNOWN_BY)[number]
export const EVIDENCE_LEVELS = ['suspected', 'verified', 'reproduced'] as const
export type EvidenceLevel = (typeof EVIDENCE_LEVELS)[number]
export const EVIDENCE_CHECKS = ['second_model', 'fixed_rule', 'reproduced'] as const
export type EvidenceCheck = (typeof EVIDENCE_CHECKS)[number]

/** The level the checks add up to: reproduced, else verified by a second model or a fixed rule, else suspected. */
export function levelOf(checks: readonly string[]): EvidenceLevel {
  if (checks.includes('reproduced')) return 'reproduced'
  return checks.includes('second_model') || checks.includes('fixed_rule') ? 'verified' : 'suspected'
}

export const RISK_KINDS = ['security', 'data_loss'] as const
export type RiskKind = (typeof RISK_KINDS)[number]

/** The stored columns, for a list or detail read. */
export const PROVENANCE_COLUMNS = 'known_by, evidence_level, evidence_checks, author_model, checked_by, risk_kind, detector'

/** A finding worked out from code or settings: nobody ran into it and nothing measured it. */
export function isInferred(row: { known_by?: string | null }): boolean {
  return row.known_by === 'inferred'
}

/** Was it checked? A level that is missing or unknown is not. */
export function isChecked(level: string | null | undefined): boolean {
  return level === 'verified' || level === 'reproduced'
}

export interface ProvenanceFilter {
  known_by?: KnownBy
  evidence_level?: EvidenceLevel
}

/** The Bugs list's `known_by` and `evidence_level` filters (`risk_kind` is security-findings.ts's); a value it does not know is refused. */
export function parseProvenanceFilter(get: (name: string) => string | undefined): { ok: true; filter: ProvenanceFilter } | { ok: false; message: string } {
  const filter: ProvenanceFilter = {}
  for (const [name, values] of [['known_by', KNOWN_BY], ['evidence_level', EVIDENCE_LEVELS]] as const) {
    const raw = (get(name) ?? '').trim()
    if (!raw) continue
    const v = (values as readonly string[]).find((x) => x === raw)
    if (!v) return { ok: false, message: `${name} must be one of: ${values.join(', ')}` }
    Object.assign(filter, { [name]: v })
  }
  return { ok: true, filter }
}

/** What a filing caller may say about how it knows (POST /v1/admin/projects/:id/reports, PUT …/evidence). */
export const provenanceFields = {
  knownBy: z.enum(KNOWN_BY).optional(),
  riskKind: z.enum(RISK_KINDS).optional(),
  // The audit run that found it, and which of its findings it is (its number or its title).
  auditRun: z.object({ id: z.string().uuid('auditRun.id must be an audit run id'), finding: z.string().trim().min(1).max(300) }).strict().optional(),
  // How it was made to happen, in steps.
  reproduced: z.string().trim().min(20, 'say how it was reproduced, in at least 20 characters').max(4_000).optional(),
  // The model that wrote the finding, when no audit run is named (an audit run's own is read instead).
  authorModel: z.string().trim().min(1).max(200).optional(),
}

export interface ProvenanceInput {
  knownBy?: KnownBy
  riskKind?: RiskKind
  auditRun?: { id: string; finding: string }
  reproduced?: string
  authorModel?: string
}

/** What the audit run said about the finding: its skill, and the verification's verdict when there is one. */
export interface AuditVerdict {
  skill: string
  verdict: 'confirmed' | 'rejected' | null
  verifyRunId: string | null
  /** The model that wrote the audit's answer; null when it was not recorded. */
  authorModel: string | null
  /** The model that verified it (never the author's family: the verification run avoids it). */
  checkerModel: string | null
}

export type ProvenanceColumns = {
  known_by?: KnownBy
  evidence_level?: EvidenceLevel
  evidence_checks?: EvidenceCheck[]
  author_model?: string
  checked_by?: string
  risk_kind?: RiskKind
  detector?: string
}

/** A confirmation counts as a second model's check only when the author is known: else "another family" is unproven. */
export function secondModelChecked(audit: AuditVerdict | null): boolean {
  return !!audit && audit.verdict === 'confirmed' && !!audit.authorModel && !!audit.checkerModel
}

/** Why this input contradicts itself, or null. */
export function provenanceConflict(input: ProvenanceInput): string | null {
  return input.reproduced && input.knownBy === 'inferred' ? 'Something reproduced was observed, not inferred: leave knownBy out or send observed.' : null
}

/**
 * The columns a filed finding gets. `agent`: an agent filed it, whatever door it used. Left out, the
 * insert trigger decides (a person's own report is lived, with no evidence level).
 */
export function provenanceColumns(input: ProvenanceInput, opts: { agent: boolean; audit: AuditVerdict | null }): ProvenanceColumns {
  const finding = opts.agent || opts.audit !== null
  const known = input.knownBy ?? (input.reproduced ? 'observed' : finding ? 'inferred' : undefined)
  const checks: EvidenceCheck[] = [...(secondModelChecked(opts.audit) ? ['second_model' as const] : []), ...(input.reproduced ? ['reproduced' as const] : [])]
  const author = opts.audit?.authorModel ?? input.authorModel
  return {
    ...(known ? { known_by: known } : {}),
    ...(checks.length || finding ? { evidence_level: levelOf(checks), evidence_checks: checks } : {}),
    ...(author ? { author_model: author.slice(0, 200) } : {}),
    ...(secondModelChecked(opts.audit) ? { checked_by: opts.audit!.checkerModel!.slice(0, 200) } : {}),
    ...(input.riskKind ? { risk_kind: input.riskKind } : {}),
    ...(opts.audit ? { detector: `audit:${opts.audit.skill}`.slice(0, 100) } : {}),
  }
}

/** custom_metadata.evidence: what the level rests on, for a person to check. */
export function evidenceMetadata(input: ProvenanceInput, audit: AuditVerdict | null): Record<string, unknown> | null {
  if (!input.auditRun && !input.reproduced) return null
  return {
    ...(input.auditRun ? { run_id: input.auditRun.id, finding: input.auditRun.finding, verdict: audit?.verdict ?? null, verify_run_id: audit?.verifyRunId ?? null } : {}),
    // Confirmed, but by a family nobody can tell apart from the author's.
    ...(audit?.verdict === 'confirmed' && !secondModelChecked(audit) ? { not_counted: 'author model not recorded' } : {}),
    ...(input.reproduced ? { reproduced: input.reproduced } : {}),
  }
}

// ── A verification's verdicts ────────────────────────────────────────────────

export interface FindingVerdict {
  finding: string
  verdict: 'confirmed' | 'rejected'
}

/** The verdicts of a verification answer (skill-audit-steps.ts buildVerifyStepPrompt); empty when it has none. */
export function verdictsOf(answer: string | null | undefined): FindingVerdict[] {
  const text = answer ?? ''
  for (const raw of [/```(?:json)?\s*([\s\S]*?)```/i.exec(text)?.[1], text]) {
    const start = raw?.indexOf('{') ?? -1
    const end = raw?.lastIndexOf('}') ?? -1
    if (!raw || start < 0 || end <= start) continue
    try {
      const list = (JSON.parse(raw.slice(start, end + 1)) as { verdicts?: unknown }).verdicts
      if (!Array.isArray(list)) continue
      return (list as Array<{ finding?: unknown; verdict?: unknown } | null>).flatMap((v) =>
        v && (typeof v.finding === 'string' || typeof v.finding === 'number') && (v.verdict === 'confirmed' || v.verdict === 'rejected') ? [{ finding: String(v.finding), verdict: v.verdict }] : [])
    } catch {
      // not JSON: try the next candidate
    }
  }
  return []
}

/** "2. Raw error shown" → number 2, title "raw error shown". Either half may be missing. */
function findingKey(s: string): { n: string | null; title: string } {
  const m = /^\s*(?:finding\s*)?#?(\d{1,3})(?:[.):\s-]+|$)/i.exec(s)
  const title = (m ? s.slice(m[0].length) : s).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
  return { n: m?.[1] ?? null, title }
}

/**
 * The verdict on one finding, by title, else by number. Two verdicts that match and disagree, or a
 * number beside a different title, are no verdict: a guess here would turn a suspicion into a fact.
 */
export function verdictFor(verdicts: readonly FindingVerdict[], finding: string): 'confirmed' | 'rejected' | null {
  const want = findingKey(finding)
  const same = verdicts.filter((v) => {
    const k = findingKey(v.finding)
    if (want.title && k.title) return want.title === k.title
    return want.n !== null && want.n === k.n
  })
  const said = new Set(same.map((v) => v.verdict))
  return said.size === 1 ? [...said][0]! : null
}
