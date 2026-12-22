// SPDX-License-Identifier: MIT
// Copyright (c) 2024–2026 kensaurus LLC — Mushi Mushi
/**
 * FILE: packages/server/supabase/functions/_shared/cursor-payer-db.ts
 * PURPOSE: The saved Cursor accounts an app may bill (#1417). One check serves
 *          the dialog's list and the dispatch: in the app's scope, healthy,
 *          under its saved cap for the model the fix runs, and not recorded as
 *          unable to reach the repo. A failed read throws: it is never an
 *          empty list.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { keyOwnerFilter, keyScopeFor, ownerUserColumnReady, projectKeyOwner, withOwnerUserColumn } from './byok-scope.ts'
import { isRunnableByokPoolState } from './byok-validation.ts'
import { canReach, loadCursorReach } from './cursor-repo-reach.ts'
import { capsOf, freshUsage, keyRoom, pastCapNotFull, poolForModel, storedUsage } from './cursor-usage.ts'
import { resolveVaultRef, type CursorKeyPick } from './cursor-keys.ts'
import { INTEGRATIONS, INTEGRATIONS_LABEL, payerLabel, TEAMMATE_ACCOUNT } from './cursor-payer.ts'

export interface CursorPayer {
  id: string
  /** Filtered; someone else's universal key is "A teammate's account". */
  label: string
  /** Percent of the pool this fix bills that is still unused; null without a fresh reading. */
  remaining: number | null
  /** Why it cannot pay for this fix; null when it can. */
  problem: string | null
}

interface Row {
  id: string
  label: string | null
  status: string
  test_status: string | null
  cooldown_until: string | null
  exhausted_until: string | null
  project_id: string | null
  organization_id: string | null
  owner_user_id?: string | null
  vault_secret_id: string | null
  usage_reading?: unknown
  usage_cap_first?: unknown
  usage_cap_other?: unknown
}

export interface PayerQuery {
  repoUrl: string | null
  model: string | null
  /** The person asking; null in a worker. */
  viewerId?: string | null
}

async function readPayers(db: SupabaseClient, projectId: string, q: PayerQuery): Promise<Array<{ row: Row; payer: CursorPayer }>> {
  const [owner, ready] = await Promise.all([projectKeyOwner(db, projectId), ownerUserColumnReady(db)])
  const { data, error } = await db
    .from('byok_keys')
    .select(withOwnerUserColumn('id, label, status, test_status, cooldown_until, exhausted_until, project_id, organization_id, vault_secret_id, usage_reading, usage_cap_first, usage_cap_other', ready))
    .eq('provider_slug', 'cursor')
    .or(keyOwnerFilter(owner))
  if (error) throw new Error(`Cursor accounts read failed: ${error.message}`)
  const rows = ((data ?? []) as unknown as Row[]).filter((r) => keyScopeFor(r, owner))
  const reach = q.repoUrl && rows.length ? await loadCursorReach(db, rows.map((r) => r.id)) : new Map()
  const now = new Date()
  return rows.map((row) => {
    const usage = freshUsage(storedUsage(row.usage_reading), now)
    const pool = poolForModel(q.model, usage)
    const room = keyRoom(usage, pool, capsOf(row))
    // A cap someone saved holds for a chosen account too: its Cursor pool still pays until it is used up.
    const pastSavedCap = row.usage_cap_first != null && pastCapNotFull(usage, pool, capsOf(row))
    const problem =
      row.status !== 'active' || !isRunnableByokPoolState(row as never, now.getTime()) ? 'its key does not work right now.'
      : row.exhausted_until && Date.parse(row.exhausted_until) > now.getTime() ? 'it is out of usage.'
      : room.state === 'at_cap' || pastSavedCap ? 'it has reached the usage cap saved for it.'
      : canReach(reach.get(row.id) ?? null, q.repoUrl) === false ? "it can't reach this repository."
      : null
    const theirs = !!row.owner_user_id && row.owner_user_id !== q.viewerId
    return {
      row,
      payer: { id: row.id, label: theirs ? TEAMMATE_ACCOUNT : payerLabel(row.label), remaining: room.state === 'unknown' ? null : Math.max(0, Math.round(100 - room.used)), problem },
    }
  })
}

/** Every saved Cursor account the app may use, the ones that cannot pay included, most unused first. */
export async function listCursorPayers(db: SupabaseClient, projectId: string, q: PayerQuery): Promise<CursorPayer[]> {
  return (await readPayers(db, projectId, q))
    .map((p) => p.payer)
    .sort((a, b) => (b.remaining ?? -1) - (a.remaining ?? -1) || a.label.localeCompare(b.label) || a.id.localeCompare(b.id))
}

/** Does the app have a Cursor key from Integrations? Throws when it cannot be read. */
export async function hasIntegrationsKey(db: SupabaseClient, projectId: string): Promise<boolean> {
  const { data, error } = await db.from('project_settings').select('cursor_api_key_ref').eq('project_id', projectId).maybeSingle()
  if (error) throw new Error(`Cursor connection read failed: ${error.message}`)
  return !!(data as { cursor_api_key_ref?: string | null } | null)?.cursor_api_key_ref
}

/** The account a person chose, ready to pay for this fix, or why it cannot. Never another account. */
export async function resolveChosenCursorKey(
  db: SupabaseClient,
  projectId: string,
  keyId: string,
  q: PayerQuery,
): Promise<{ ok: true; key: CursorKeyPick } | { ok: false; message: string }> {
  if (keyId === INTEGRATIONS) {
    let secret: string | null = null
    try {
      const { data, error } = await db.from('project_settings').select('cursor_api_key_ref').eq('project_id', projectId).maybeSingle()
      if (error) throw error
      const ref = (data as { cursor_api_key_ref?: string | null } | null)?.cursor_api_key_ref ?? null
      if (!ref) return { ok: false, message: `${INTEGRATIONS_LABEL} has no key any more.` }
      secret = await resolveVaultRef(db, ref)
    } catch {
      return { ok: false, message: 'Mushi Mushi could not check the account you chose.' }
    }
    if (!secret) return { ok: false, message: `${INTEGRATIONS_LABEL} can't pay: its key could not be read.` }
    return { ok: true, key: { key: secret, keyId: null, source: 'legacy', label: INTEGRATIONS_LABEL } }
  }
  let found: { row: Row; payer: CursorPayer } | undefined
  try {
    found = (await readPayers(db, projectId, q)).find((p) => p.row.id === keyId)
  } catch {
    return { ok: false, message: 'Mushi Mushi could not check the account you chose.' }
  }
  if (!found) return { ok: false, message: 'This app can no longer use the account you chose.' }
  const { row, payer } = found
  // Goes into the fix's error, which the whole team reads: a universal key's label stays out.
  const name = row.owner_user_id ? 'The chosen account' : payer.label
  if (payer.problem) return { ok: false, message: `${name} can't pay: ${payer.problem}` }
  const secret = await resolveVaultRef(db, row.vault_secret_id ? `vault://${row.vault_secret_id}` : null)
  if (!secret) return { ok: false, message: `${name} can't pay: its key could not be read.` }
  return { ok: true, key: { key: secret, keyId: row.id, source: 'pool', label: name } }
}

/**
 * The payer's name for a fix attempt: the filtered label, or for a universal
 * key only whose it is (payerNameFromRef decides what each viewer reads). An
 * unreadable row names nobody.
 */
export async function payerNameFields(db: SupabaseClient, keyId: string | null): Promise<{ key_label?: string; key_owner?: string }> {
  if (!keyId) return {}
  try {
    const { data, error } = await db.from('byok_keys').select(withOwnerUserColumn('label, project_id, organization_id', await ownerUserColumnReady(db))).eq('id', keyId).maybeSingle()
    const r = data as unknown as { label?: string | null; project_id?: string | null; organization_id?: string | null; owner_user_id?: string | null } | null
    if (error || !r) return {}
    if (r.owner_user_id) return { key_owner: r.owner_user_id }
    return r.project_id || r.organization_id ? { key_label: payerLabel(r.label) } : {}
  } catch {
    return {}
  }
}
