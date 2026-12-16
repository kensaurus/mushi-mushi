/**
 * FILE: packages/server/supabase/functions/_shared/radar/record.ts
 * PURPOSE: Store one gate run and its findings (the radar, the host-CI push, vuln-watch), apart from
 *          the runner (run.ts). vuln-watch stores its runs through here: importing recordRun from
 *          run.ts uploaded the whole radar runner with every function that reads vulnerabilities.
 */
import type { getServiceClient } from '../db.ts'
import type { DetectorResult, DetectorState, RadarFinding, RadarRuleId } from './types.ts'
import { capSuspected } from '../finding-evidence.ts'

type Db = ReturnType<typeof getServiceClient>

const MAX_STORED_FINDINGS = 200

export interface RadarRunSummary {
  runId: string | null
  status: 'pass' | 'warn' | 'fail' | 'skipped' | 'error'
  results: Array<{ ruleId: RadarRuleId; state: DetectorState; reason: string; findings: number }>
  checked: number
  /** Checks that could not decide. */
  unchecked: number
  /** Checks that failed to run. */
  errored: number
  commitSha: string | null
  error?: string
}

export function runStatus(results: readonly DetectorResult[]): RadarRunSummary['status'] {
  const findings = results.flatMap((r) => r.findings).map(capSuspected)
  if (findings.some((f) => f.severity === 'error')) return 'fail'
  // A check that failed to run is never a pass, even when the others found nothing.
  if (results.some((r) => r.state === 'error')) return 'error'
  if (findings.some((f) => f.severity === 'warn')) return 'warn'
  if (!results.some((r) => r.state === 'ok' || r.state === 'finding')) return 'skipped'
  return 'pass'
}

function findingRows(projectId: string, runId: string, results: readonly DetectorResult[]) {
  return results.flatMap((r) => r.findings).slice(0, MAX_STORED_FINDINGS).map(capSuspected).map((f: RadarFinding) => ({
    gate_run_id: runId,
    project_id: projectId,
    severity: f.severity,
    rule_id: f.ruleId,
    message: f.message.slice(0, 1000),
    file_path: f.filePath ?? null,
    line: f.line ?? null,
    suggested_fix: { fix: f.fix, target: f.target, evidence: f.evidence ?? null },
    allowlisted: false,
  }))
}

/** Store one gate run and its findings (the radar, the host-CI push, vuln-watch). */
export async function recordRun(db: Db, projectId: string, gate: string, triggeredBy: string, commitSha: string | null, results: DetectorResult[], extra: Record<string, unknown>, now: Date): Promise<RadarRunSummary> {
  const status = runStatus(results)
  const summary = {
    results: results.map((r) => ({ ruleId: r.ruleId, state: r.state, reason: r.reason.slice(0, 500), findings: r.findings.length })),
    checked: results.filter((r) => r.state === 'ok' || r.state === 'finding').length,
    /** Could not decide (nothing declared, a store or registry did not answer). */
    unchecked: results.filter((r) => r.state === 'unknown').length,
    /** Failed to run (a connector or the repo read threw). Counted apart from `unchecked`. */
    errored: results.filter((r) => r.state === 'error').length,
    ...extra,
  }
  const findings = results.reduce((n, r) => n + r.findings.length, 0)
  const { data: run, error } = await db
    .from('gate_runs')
    .insert({ project_id: projectId, gate, status, summary, findings_count: findings, triggered_by: triggeredBy, commit_sha: commitSha, started_at: now.toISOString(), completed_at: now.toISOString() })
    .select('id')
    .single()
  if (error || !run) throw new Error(`could not record the ${gate} run: ${error?.message ?? 'no row'}`)
  const runId = (run as { id: string }).id
  const rows = findingRows(projectId, runId, results)
  if (rows.length) {
    const { error: fErr } = await db.from('gate_findings').insert(rows)
    if (fErr) {
      // A run whose findings did not land must not read as a pass.
      await db.from('gate_runs').update({ status: 'error', summary: { ...summary, error: `findings not stored: ${fErr.message}` } }).eq('id', runId)
      throw new Error(`could not store the ${gate} findings: ${fErr.message}`)
    }
  }
  return { runId, status, results: summary.results, checked: summary.checked, unchecked: summary.unchecked, errored: summary.errored, commitSha }
}
