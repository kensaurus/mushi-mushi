/**
 * FILE: packages/server/supabase/functions/_shared/setup-propose.ts
 * PURPOSE: The one way a setup plan is made (ADR 0170), for an agent, for the
 *          answers in Set up and for Ask Mushi: the secret scan, the hourly
 *          limit, every value checked, then one request on "Waiting for your
 *          OK". It changes no setting. The caller has checked who asks.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { ApprovalsUnavailable, replaceWaitingSetup, requestApproval, type ApprovalRow } from './approvals.ts'
import { scanForSecrets } from './secret-scan.ts'
import { SetupError, checkPlan, type SetupPlan } from './setup-core.ts'
import { readSetupRow } from './setup-run.ts'
import { SETUP_SETTINGS, setupNotes, setupValues } from './setup-settings.ts'
import { claimTenantRateLimit } from './tenant-observability.ts'

const PLANS_PER_HOUR = 30

type SetupProposal =
  | { status: 'plan'; approval: ApprovalRow; plan: SetupPlan; notes: string[] }
  | { status: 'no_change'; plan: SetupPlan }
  /** Another plan waits and may not be replaced. */
  | { status: 'waiting'; approval: ApprovalRow }
  | { status: 'secret'; found: string }
  | { status: 'limited'; retryAfterSec: number }
  | { status: 'refused'; reason: string }
  | { status: 'unread'; error: { message: string } }
  | { status: 'unavailable' }

export async function proposeSetup(
  db: SupabaseClient,
  input: {
    projectId: string
    /** { wish, changes } as it was sent. */
    body: unknown
    keyId: string | null
    keyPrefix: string | null
    userId: string | null
    via: string | null
    /** The one waiting plan the new one may replace, null for none. Left out: whichever waits. */
    replaces?: string | null
  },
): Promise<SetupProposal> {
  const { projectId, body } = input
  const found = scanForSecrets(JSON.stringify(body ?? {}))
  if (found) return { status: 'secret', found }
  const limit = await claimTenantRateLimit(db, `setup-propose:${projectId}`, PLANS_PER_HOUR, 3600)
  if (!limit.allowed) return { status: 'limited', retryAfterSec: limit.retryAfterSec ?? 60 }
  let row
  try {
    row = await readSetupRow(db, projectId)
  } catch (err) {
    return { status: 'unread', error: err as { message: string } }
  }
  let plan: SetupPlan
  try {
    plan = checkPlan(SETUP_SETTINGS, setupValues(row), body)
  } catch (err) {
    if (!(err instanceof SetupError)) throw err
    return { status: 'refused', reason: err.message.replace(/\.?$/, '.') }
  }
  // Before anything is replaced: a plan that waits keeps waiting.
  if (plan.rows.length === 0) return { status: 'no_change', plan }
  const notes = setupNotes(plan.rows.map((r) => r.set), row)
  try {
    if (input.replaces !== null) await replaceWaitingSetup(db, projectId, input.replaces)
    const { approval, created } = await requestApproval(db, {
      projectId,
      kind: 'settings_setup',
      target: { ...plan, notes },
      summary: `Change ${plan.rows.length} ${plan.rows.length === 1 ? 'setting' : 'settings'}: ${plan.wish}`,
      keyId: input.keyId,
      keyPrefix: input.keyPrefix,
      userId: input.userId,
      via: input.via,
    })
    // The stored plan is somebody else's: never pass it off as this one.
    return created ? { status: 'plan', approval, plan, notes } : { status: 'waiting', approval }
  } catch (err) {
    if (!(err instanceof ApprovalsUnavailable)) throw err
    return { status: 'unavailable' }
  }
}
