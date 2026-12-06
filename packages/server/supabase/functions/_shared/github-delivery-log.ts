/**
 * FILE: packages/server/supabase/functions/_shared/github-delivery-log.ts
 * PURPOSE: What the GitHub webhook writes to its log for each verified delivery
 *          (release 8): the event type (X-GitHub-Event), the action and the
 *          delivery id, so "does GitHub send us X?" is answered from the logs
 *          (function_logs, msg "github delivery") instead of guessed. Nothing
 *          from the payload but its `action` word: no repository, login, title
 *          or body.
 *
 *          Pure and import-free.
 */

const WORD = /^[a-z][a-z0-9_.]{0,63}$/
const DELIVERY = /^[A-Za-z0-9-]{1,64}$/

/** The log fields of one delivery. Anything unexpected reads as "unknown", never raw text. */
export function deliveryLogFields(event: string | null | undefined, deliveryId: string | null | undefined, raw: string): {
  event: string
  action: string | null
  deliveryId: string
} {
  let action: string | null = null
  try {
    const a = (JSON.parse(raw) as { action?: unknown } | null)?.action
    if (typeof a === 'string') action = WORD.test(a) ? a : 'unknown'
  } catch {
    // Not JSON (or not an object): no action.
  }
  return {
    event: event && WORD.test(event) ? event : 'unknown',
    action,
    deliveryId: deliveryId && DELIVERY.test(deliveryId) ? deliveryId : 'unknown',
  }
}
