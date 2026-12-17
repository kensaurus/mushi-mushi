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
import { verdictFor, verdictsOf, type AuditVerdict, type FindingVerdict } from './report-provenance.ts'

type Db = Pick<SupabaseClient, 'from'>

/** The run's verdicts: every step of every completed verification of it, the newest run first. */
async function verificationsOf(db: Db, projectId: string, runId: string): Promise<Array<{ id: string; verdicts: FindingVerdict[] }> | null> {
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
  const out: Array<{ id: string; verdicts: FindingVerdict[] }> = []
  for (const r of (data ?? []) as Array<{ id: string }>) {
    const { data: steps, error: stepErr } = await db.from('skill_pipeline_step_runs').select('output').eq('run_id', r.id).eq('status', 'passed').limit(6)
    if (stepErr) return null
    out.push({ id: r.id, verdicts: ((steps ?? []) as Array<{ output: string | null }>).flatMap((s) => verdictsOf(s.output)) })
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
  const checks = await verificationsOf(db, projectId, runId)
  if (!checks) return 'unavailable'
  for (const c of checks) {
    const verdict = verdictFor(c.verdicts, finding)
    if (verdict) return { skill: run.root_skill_slug, verdict, verifyRunId: c.id }
  }
  return { skill: run.root_skill_slug, verdict: null, verifyRunId: null }
}

/** A verification ended: put its verdicts on the reports filed from the run it checked. Returns how many changed. */
export async function applyVerdicts(db: Db, run: { id: string; project_id: string; verifies_run_id?: string | null }): Promise<number> {
  if (!run.verifies_run_id) return 0
  const [{ data: steps }, { data: reports, error }] = await Promise.all([
    db.from('skill_pipeline_step_runs').select('output').eq('run_id', run.id).eq('status', 'passed').limit(6),
    db.from('reports').select('id, evidence_level, custom_metadata').eq('project_id', run.project_id).eq('custom_metadata->evidence->>run_id', run.verifies_run_id).limit(200),
  ])
  if (error) throw new Error(`reports read failed: ${error.message}`)
  const verdicts = ((steps ?? []) as Array<{ output: string | null }>).flatMap((s) => verdictsOf(s.output))
  let changed = 0
  for (const r of (reports ?? []) as Array<{ id: string; evidence_level: string | null; custom_metadata: Record<string, unknown> | null }>) {
    const evidence = (r.custom_metadata?.evidence ?? {}) as { finding?: unknown }
    const verdict = typeof evidence.finding === 'string' ? verdictFor(verdicts, evidence.finding) : null
    if (!verdict) continue
    const patch: Record<string, unknown> = { custom_metadata: { ...r.custom_metadata, evidence: { ...evidence, verdict, verify_run_id: run.id } } }
    // Something made to happen outranks a reading of the code, either way.
    if (r.evidence_level !== 'reproduced') patch.evidence_level = verdict === 'confirmed' ? 'verified' : 'suspected'
    const { error: upErr } = await db.from('reports').update(patch).eq('id', r.id)
    if (!upErr) changed++
  }
  return changed
}
