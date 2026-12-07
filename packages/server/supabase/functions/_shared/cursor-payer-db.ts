// SPDX-License-Identifier: MIT
// Copyright (c) 2024–2026 kensaurus LLC — Mushi Mushi
/**
 * FILE: packages/server/supabase/functions/_shared/cursor-payer-db.ts
 * PURPOSE: Load the Cursor accounts an app may use and pick who pays for the
 *          next fix. A person can name one. Otherwise the eligible account
 *          with the most credit left pays, on every run.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { keyOwnerFilter, keyScopeFor, ownerUserColumnReady, projectKeyOwner, withOwnerUserColumn } from './byok-scope.ts'
import { canReach, loadCursorReach } from './cursor-repo-reach.ts'
import { capsOf, freshUsage, keyRoom, poolForModel, storedUsage } from './cursor-usage.ts'
import {
  chooseCursorPayer,
  cursorAccountError,
  healthyPayers,
  payerLabel,
  remainingFromUsage,
  type CursorPayerAccount,
} from './cursor-payer.ts'

const BASE_COLS = 'id, label, status, test_status, last_error, exhausted_until, project_id, organization_id'

/** Saved Cursor accounts this app may use, including ones that cannot pay. */
export async function loadCursorPayerAccounts(db: SupabaseClient, projectId: string): Promise<CursorPayerAccount[]> {
  const owner = await projectKeyOwner(db, projectId)
  const ready = await ownerUserColumnReady(db).catch(() => false)
  const filter = keyOwnerFilter(owner)
  let res = await db.from('byok_keys').select(withOwnerUserColumn(`${BASE_COLS}, usage_reading`, ready)).eq('provider_slug', 'cursor').or(filter)
  if (res.error) res = await db.from('byok_keys').select(withOwnerUserColumn(BASE_COLS, ready)).eq('provider_slug', 'cursor').or(filter)
  if (res.error) return []
  const now = Date.now()
  const out: CursorPayerAccount[] = []
  for (const row of (res.data ?? []) as unknown as Array<Record<string, unknown>>) {
    const id = typeof row.id === 'string' ? row.id : ''
    if (!id) continue
    const scope = keyScopeFor(
      {
        project_id: (row.project_id as string | null) ?? null,
        organization_id: (row.organization_id as string | null) ?? null,
        owner_user_id: (row.owner_user_id as string | null) ?? null,
      },
      owner,
    )
    if (!scope) continue
    const usage = storedUsage(row.usage_reading)
    const fresh = freshUsage(usage, new Date(now))
    const room = keyRoom(fresh, poolForModel(null, fresh), capsOf(row as { usage_cap_first?: unknown; usage_cap_other?: unknown }))
    let error = cursorAccountError(
      {
        status: typeof row.status === 'string' ? row.status : null,
        test_status: typeof row.test_status === 'string' ? row.test_status : null,
        last_error: typeof row.last_error === 'string' ? row.last_error : null,
        exhausted_until: typeof row.exhausted_until === 'string' ? row.exhausted_until : null,
      },
      now,
    )
    if (!error && room.state === 'at_cap') error = 'at its cap'
    out.push({
      id,
      label: payerLabel(typeof row.label === 'string' ? row.label : null),
      remaining: remainingFromUsage(row.usage_reading),
      error,
    })
  }
  return out
}

/**
 * Accounts a fix for this repo may bill: in scope, not in error, not at the
 * cap, and not recorded as unable to reach the repo. Most credit left first.
 */
export async function eligibleCursorPayers(db: SupabaseClient, projectId: string, repoUrl: string | null): Promise<CursorPayerAccount[]> {
  const accounts = await loadCursorPayerAccounts(db, projectId)
  if (!repoUrl) return healthyPayers(accounts)
  const reach = await loadCursorReach(db, accounts.map((a) => a.id)).catch(() => new Map())
  return healthyPayers(
    accounts.map((a) => (a.error || canReach(reach.get(a.id) ?? null, repoUrl) !== false ? a : { ...a, error: 'cannot reach this repo' })),
  )
}

/** The confirmed account, when it is eligible for this repo. Null when it cannot pay. */
export async function cursorPayerForDispatch(db: SupabaseClient, projectId: string, choice: string, repoUrl: string | null): Promise<CursorPayerAccount | null> {
  return chooseCursorPayer(await eligibleCursorPayers(db, projectId, repoUrl), choice)
}
