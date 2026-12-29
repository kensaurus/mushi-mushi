/**
 * FILE: soc2-controls.ts
 * PURPOSE: The control ids the soc2-evidence collector writes, and how older
 *          ids map onto them at read time. Tiny on purpose: `api` imports it.
 *
 * 2026-12-02 relabel (SOC 2 readiness review): retention evidence is C1.2
 * (disposal of confidential information), not CC6.7 (transmission); DSAR
 * lag is a privacy criterion, not CC8.1 (change management); and the probe
 * ratio measures customers' own integrations, not Mushi's availability, so
 * it no longer carries an A1.x id. Stored rows are never rewritten: readers
 * map the old id to the new one, so each control's history stays continuous.
 * The console keeps a copy of LEGACY_SOC2_CONTROL (apps/admin/src/lib/soc2Controls.ts).
 */

export const SOC2_CONTROL = {
  access: 'CC6.1',
  disposal: 'C1.2',
  monitoring: 'CC7.2',
  dataSubjectRequests: 'P5.1',
  integrationProbes: 'INTEGRATIONS',
} as const

/** What each check looks at, in plain words: stored with the result, so Compliance and its PDF show the same name. */
export const SOC2_CONTROL_NAME: Readonly<Record<keyof typeof SOC2_CONTROL, string>> = {
  access: 'Who can read and change each table',
  disposal: 'How long reports and logs are kept',
  monitoring: 'Activity logged in the last 7 days',
  dataSubjectRequests: "Requests about a person's data answered within 30 days",
  integrationProbes: 'Your integrations answered in the last 7 days (not Mushi Mushi uptime)',
}

/** Ids written before 2026-12-02 → the id that control has now. */
export const LEGACY_SOC2_CONTROL: Readonly<Record<string, string>> = {
  'CC6.7': SOC2_CONTROL.disposal,
  'CC8.1': SOC2_CONTROL.dataSubjectRequests,
  'A1.2': SOC2_CONTROL.integrationProbes,
}

/** The current id for a stored control id (old ids mapped, others unchanged). */
export function canonicalSoc2Control(control: string): string {
  return LEGACY_SOC2_CONTROL[control] ?? control
}

/**
 * The newest row per project and control, old and new ids grouped together.
 * Rows come back with `control` set to the current id.
 */
export function latestEvidenceByControl<T extends { project_id: string; control: string; generated_at: string }>(rows: readonly T[]): T[] {
  const latest = new Map<string, T>()
  for (const row of rows) {
    const control = canonicalSoc2Control(row.control)
    const key = `${row.project_id}:${control}`
    const existing = latest.get(key)
    if (!existing || existing.generated_at < row.generated_at) latest.set(key, { ...row, control })
  }
  return [...latest.values()]
}
