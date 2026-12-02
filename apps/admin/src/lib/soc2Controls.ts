/**
 * SOC 2 evidence control ids, relabelled 2026-12-02: CC6.7 → C1.2 (disposal),
 * CC8.1 → P5.1 (data subject requests), A1.2 → INTEGRATIONS (the customer's
 * integration probes, not Mushi uptime). Stored rows keep their old id; the
 * console maps it here so each control shows one continuous history.
 * Mirror of the server's supabase/functions/_shared/soc2-controls.ts.
 */
const LEGACY_SOC2_CONTROL: Readonly<Record<string, string>> = {
  'CC6.7': 'C1.2',
  'CC8.1': 'P5.1',
  'A1.2': 'INTEGRATIONS',
}

/** @internal Exported for tests. */
export function canonicalSoc2Control(control: string): string {
  return LEGACY_SOC2_CONTROL[control] ?? control
}

/** The newest row per project and control, old ids mapped onto the current one. */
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
