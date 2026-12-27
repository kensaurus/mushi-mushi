/**
 * FILE: packages/server/supabase/functions/_shared/security-check/drift-confirm.ts
 * PURPOSE: A drift finding's saved removal plan starts a fix only after a person confirmed it
 *          on the Security page (ADR 0095 amendment 2026-12-05). Until hotfix #1387 the page
 *          showed saved removals already ticked, so a plan saved before then may never have been
 *          looked at again. The Security page's choice (decide `remove`, a console-only route)
 *          writes `custom_metadata.security_check.remove.confirmed: true`; every dispatch path
 *          (Fix it, the report page, MCP, the API, fix together, a worker lane's queue) refuses a
 *          report whose saved plan lacks it.
 */

import type { getServiceClient } from '../db.ts'

type Db = ReturnType<typeof getServiceClient>

export const DRIFT_CONFIRM_FIRST = 'Confirm these removals on the page "Is it safe to ship?" first: tick the objects to remove there and press Fix it.'

/**
 * The objects a drift report's saved plan removes without a person's confirmation, or null when
 * there is none (not a drift report, no saved removal, or confirmed).
 */
export function driftRemovalAwaitingConfirm(row: { environment?: unknown; custom_metadata?: unknown } | null | undefined): string[] | null {
  if (!row) return null
  const sc = ((row.environment ?? {}) as { securityCheck?: { ruleId?: unknown } }).securityCheck
  if (sc?.ruleId !== 'live_only') return null
  const remove = ((row.custom_metadata ?? {}) as { security_check?: { remove?: { objects?: unknown; confirmed?: unknown } } }).security_check?.remove
  const objects = Array.isArray(remove?.objects) ? (remove!.objects as unknown[]).filter((o): o is string => typeof o === 'string') : []
  if (!objects.length || remove?.confirmed === true) return null
  return objects
}

/** The refusal line for one report's objects. */
export function driftConfirmMessage(objects: readonly string[]): string {
  return `${DRIFT_CONFIRM_FIRST} Waiting: ${objects.slice(0, 3).join(', ')}${objects.length > 3 ? ` and ${objects.length - 3} more` : ''}.`
}

/**
 * The reports among `reportIds` whose saved removal plan waits for a person's confirmation, with
 * the line to show. A failed read refuses them all (a drop never starts on a guess).
 */
export async function driftConfirmBlocks(db: Db, reportIds: readonly string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  const ids = [...new Set(reportIds)].filter(Boolean)
  if (!ids.length) return out
  const { data, error } = await db.from('reports').select('id, environment, custom_metadata').in('id', ids)
  if (error) {
    for (const id of ids) out.set(id, 'Mushi Mushi could not check this finding\'s saved removals. Try again.')
    return out
  }
  for (const row of (data ?? []) as Array<{ id: string; environment?: unknown; custom_metadata?: unknown }>) {
    const waiting = driftRemovalAwaitingConfirm(row)
    if (waiting) out.set(row.id, driftConfirmMessage(waiting))
  }
  return out
}
