/**
 * FILE: soc2-controls.ts
 * PURPOSE: The control ids the soc2-evidence collector writes, and the ids it
 *          no longer writes. Tiny on purpose: `api` imports it.
 *
 * 2026-12-02 relabel (SOC 2 readiness review): retention evidence is C1.2
 * (disposal of confidential information), not CC6.7 (transmission); DSAR
 * lag is a privacy criterion, not CC8.1 (change management); and the probe
 * ratio measures customers' own integrations, not Mushi's availability, so
 * it no longer carries an A1.x id. Old rows keep their ids as history; the
 * "latest per control" views skip retired ids so a stale status does not
 * linger next to its replacement.
 */

export const SOC2_CONTROL = {
  access: 'CC6.1',
  disposal: 'C1.2',
  monitoring: 'CC7.2',
  dataSubjectRequests: 'P5.1',
  integrationProbes: 'INTEGRATIONS',
} as const

/** Ids written before 2026-12-02, replaced by C1.2, P5.1 and INTEGRATIONS. */
export const RETIRED_SOC2_CONTROLS: ReadonlySet<string> = new Set(['CC6.7', 'CC8.1', 'A1.2'])

export function isRetiredSoc2Control(control: string): boolean {
  return RETIRED_SOC2_CONTROLS.has(control)
}
