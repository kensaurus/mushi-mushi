/**
 * FILE: packages/server/supabase/functions/_shared/radar/gates.ts
 * PURPOSE: The radar's gate names, apart from its runner (run.ts). A reader of radar results
 *          (portfolio.ts, in api) imports them from here: importing them from run.ts uploaded the
 *          whole runner with api, about 316 KB of its 4.5 MB budget (measured 2026-12-07).
 */
export const RADAR_GATE = 'portfolio_radar'
export const RADAR_CI_GATE = 'portfolio_radar_ci'
/** vuln-watch's run (ADR 0038): known holes in dependencies and the runtime. */
export const RADAR_VULN_GATE = 'portfolio_radar_vulns'
/** Post-quantum readiness by layer (ADR 0136, release flag pq_readiness); never mixed into portfolio_radar. */
export const RADAR_PQ_GATE = 'portfolio_radar_pq'
