/**
 * FILE: packages/server/supabase/functions/_shared/audit-verdicts.ts
 * PURPOSE: What an audit run and its verification say about one finding (ADR 0143, Proposed), read
 *          from the stored answers and never from a caller.
 *
 *   auditVerdict    for filing: the run's skill and the verdict another model family gave the finding.
 *   applyVerdicts   when a verification ends: the reports already filed from the run it checked get
 *                   the verdict. A confirmed one becomes verified. A rejected one stays suspected and
 *                   says so; nothing is closed here, a person or the next pass decides.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { levelOf, secondModelChecked, verdictFor, verdictsOf, type AuditVerdict, type FindingVerdict } from './report-provenance.ts'

type Db = Pick<SupabaseClient, 'from'>

/** The model that wrote a run's first answer; null when it was not recorded. */
async function modelOf(db: Db, runId: string): Promise<string | null> {
  const { data } = await db.from('skill_pipeline_step_runs').select('model').eq('run_id', runId).order('step_index', { ascending: true }).limit(1).maybeSingle()
  const m = (data as { model?: string | null } | null)?.model
  return typeof m === 'string' && m.trim() ? m : null
}

/** The run's verdicts: every step of every completed verification of it, the newest run first. */
async function verificationsOf(db: Db, projectId: string, runId: string): Promise<Array<{ id: string; verdicts: FindingVerdict[]; model: string | null }> | null> {
  const { data, error } = await db
    .from('skill_pipeline_runs')
    .select('id')
    .eq('project_id', projectId)
    .eq('verifies_run_id', runId)
    .eq('status', 'completed')
    .not('avoid_family', 'is', null)
    .order('created_at', { ascending: false })
    .limit(5)
  if (error) return null
  const out: Array<{ id: string; verdicts: FindingVerdict[]; model: string | null }> = []
  for (const r of (data ?? []) as Array<{ id: string }>) {
    const { data: steps, error: stepErr } = await db.from('skill_pipeline_step_runs').select('output, model').eq('run_id', r.id).eq('status', 'passed').limit(6)
    if (stepErr) return null
    const list = (steps ?? []) as Array<{ output: string | null; model?: string | null }>
    out.push({ id: r.id, verdicts: list.flatMap((s) => verdictsOf(s.output)), model: list.find((s) => s.model)?.model ?? null })
  }
  return out
}

/** 'not_found': no audit run of this app has that id. 'unavailable': it could not be read. */
export async function auditVerdict(db: Db, projectId: string, runId: string, finding: string): Promise<AuditVerdict | 'not_found' | 'unavailable'> {
  const { data, error } = await db.from('skill_pipeline_runs').select('id, root_skill_slug, verifies_run_id').eq('id', runId).eq('project_id', projectId).maybeSingle()
  if (error) return 'unavailable'
  const run = data as { root_skill_slug: string; verifies_run_id: string | null } | null
  // A verification is not the audit: its caller names the run it verified.
  if (!run || run.verifies_run_id) return 'not_found'
  const [checks, authorModel] = await Promise.all([verificationsOf(db, projectId, runId), modelOf(db, runId)])
  if (!checks) return 'unavailable'
  for (const c of checks) {
    const verdict = verdictFor(c.verdicts, finding)
    if (verdict) return { skill: run.root_skill_slug, verdict, verifyRunId: c.id, authorModel, checkerModel: c.model }
  }
  return { skill: run.root_skill_slug, verdict: null, verifyRunId: null, authorModel, checkerModel: null }
}

/** A verification ended: put its verdicts on the reports filed from the run it checked. Returns how many changed. */
export async function applyVerdicts(db: Db, run: { id: string; project_id: string; verifies_run_id?: string | null }): Promise<number> {
  if (!run.verifies_run_id) return 0
  const [{ data: steps }, { data: reports, error }, authorModel] = await Promise.all([
    db.from('skill_pipeline_step_runs').select('output, model').eq('run_id', run.id).eq('status', 'passed').limit(6),
    db.from('reports').select('id, evidence_level, evidence_checks, author_model, custom_metadata').eq('project_id', run.project_id).eq('custom_metadata->evidence->>run_id', run.verifies_run_id).limit(200),
    modelOf(db, run.verifies_run_id),
  ])
  if (error) throw new Error(`reports read failed: ${error.message}`)
  const list = (steps ?? []) as Array<{ output: string | null; model?: string | null }>
  const verdicts = list.flatMap((s) => verdictsOf(s.output))
  const checkerModel = list.find((s) => s.model)?.model ?? null
  let changed = 0
  for (const r of (reports ?? []) as Array<{ id: string; evidence_level: string | null; evidence_checks?: string[] | null; author_model?: string | null; custom_metadata: Record<string, unknown> | null }>) {
    const evidence = (r.custom_metadata?.evidence ?? {}) as { finding?: unknown }
    const verdict = typeof evidence.finding === 'string' ? verdictFor(verdicts, evidence.finding) : null
    if (!verdict) continue
    const author = authorModel ?? r.author_model ?? null
    const counted = secondModelChecked({ skill: '', verdict, verifyRunId: run.id, authorModel: author, checkerModel })
    const patch: Record<string, unknown> = { custom_metadata: { ...r.custom_metadata, evidence: { ...evidence, verdict, verify_run_id: run.id, ...(verdict === 'confirmed' && !counted ? { not_counted: 'author model not recorded' } : {}) } } }
    // A confirmation adds a second model's check; a rejection takes it away. Something made to happen stays.
    const before = (r.evidence_checks ?? []).filter((x) => x !== 'second_model')
    const checks = counted ? [...before, 'second_model'] : before
    Object.assign(patch, { evidence_checks: checks, evidence_level: levelOf(checks), ...(counted ? { checked_by: checkerModel } : {}), ...(author && !r.author_model ? { author_model: author } : {}) })
    const { error: upErr } = await db.from('reports').update(patch).eq('id', r.id)
    if (!upErr) changed++
  }
  return changed
}
