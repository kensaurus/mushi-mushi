// SPDX-License-Identifier: MIT
// Copyright (c) 2024–2026 kensaurus LLC — Mushi Mushi
/**
 * FILE: packages/server/supabase/functions/_shared/cursor-payer-db.ts
 * PURPOSE: Load the Cursor accounts an app may use and pick who pays for the
 *          next fix. A person can name one. Otherwise Mushi rotates the
 *          healthy accounts, most remaining credit first.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { keyOwnerFilter, keyScopeFor, ownerUserColumnReady, projectKeyOwner, withOwnerUserColumn } from './byok-scope.ts'
import {
  chooseCursorPayer,
  cursorAccountError,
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
  for (const row of (res.data ?? []) as Array<Record<string, unknown>>) {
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
    out.push({
      id,
      label: payerLabel(typeof row.label === 'string' ? row.label : null),
      remaining: remainingFromUsage(row.usage_reading),
      error: cursorAccountError(
        {
          status: typeof row.status === 'string' ? row.status : null,
          test_status: typeof row.test_status === 'string' ? row.test_status : null,
          last_error: typeof row.last_error === 'string' ? row.last_error : null,
          exhausted_until: typeof row.exhausted_until === 'string' ? row.exhausted_until : null,
        },
        now,
      ),
    })
  }
  return out
}

/** The Cursor account that paid for this app's newest cloud fix, if one was recorded. */
export async function lastCursorPayerId(db: SupabaseClient, projectId: string): Promise<string | null> {
  const { data, error } = await db
    .from('fix_attempts')
    .select('external_agent_ref')
    .eq('project_id', projectId)
    .eq('agent', 'cursor_cloud')
    .order('created_at', { ascending: false })
    .limit(5)
  if (error) return null
  for (const row of (data ?? []) as Array<{ external_agent_ref?: { key_id?: unknown } | null }>) {
    const id = row.external_agent_ref?.key_id
    if (typeof id === 'string' && id) return id
  }
  return null
}

/**
 * Who pays for this dispatch. `choice` is a saved account id, or null when
 * Mushi picks. Null when a chosen account cannot pay, or when none are healthy.
 */
export async function cursorPayerForDispatch(
  db: SupabaseClient,
  projectId: string,
  choice: string | null,
): Promise<CursorPayerAccount | null> {
  const accounts = await loadCursorPayerAccounts(db, projectId)
  const last = choice ? null : await lastCursorPayerId(db, projectId)
  return chooseCursorPayer(accounts, choice, last)
}
