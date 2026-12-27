/**
 * FILE: packages/server/supabase/functions/_shared/load-freeze-gate.ts
 * PURPOSE: While the operator's platform load freeze is on (automation_switches.load_frozen, set in
 *          Health > Safety stops), heavy manual actions are refused with 423 LOAD_FROZEN: the repo
 *          AI and agents scan, the Supabase data check, a full code re-index and the bulk re-runs of
 *          diagnosis. On 2026-12-06 one repo scan on a database already near its memory limit was
 *          the likely trigger of a memory alert. Single light actions (one report's retry, reads)
 *          are not gated.
 *
 *          The freeze is read through the same 60 s per-isolate cache as /health
 *          (health-signals.ts). An unknown answer (the switch cannot be read, or a database from
 *          before 20261207130000) lets the action through: this is a brake, not a safety stop.
 */

import type { Context } from 'npm:hono@4'
import { cachedLoadFreeze } from './health-signals.ts'

export const LOAD_FROZEN_MESSAGE = 'Paused while Mushi Mushi is under a load freeze'

/** A 423 LOAD_FROZEN response while the freeze is on; null when the action may run. */
export async function loadFreezeRefusal(
  c: Context,
  read: () => Promise<boolean | null> = () => cachedLoadFreeze(),
): Promise<Response | null> {
  if ((await read().catch(() => null)) !== true) return null
  return c.json(
    {
      ok: false,
      error: {
        code: 'LOAD_FROZEN',
        message: `${LOAD_FROZEN_MESSAGE}. Heavy actions start again when the operator lifts it in Mushi Mushi health > Safety stops.`,
      },
    },
    423,
  )
}
