// SPDX-License-Identifier: MIT
// Copyright (c) 2024–2026 kensaurus LLC — Mushi Mushi
/**
 * FILE: packages/server/supabase/functions/_shared/cursor-payer.ts
 * PURPOSE: Which saved Cursor account pays for a fix. The Start a fix dialog
 *          lists healthy accounts by label. "Mushi picks" rotates them, most
 *          remaining credit first, and skips an account with an error.
 *          Pure: no Deno globals, so vitest imports it directly.
 */

import { storedUsage } from './cursor-usage.ts'

/** One saved Cursor account the console may offer. Never carries the key. */
export interface CursorPayerAccount {
  id: string
  /** The account's label. Never the key. */
  label: string
  /** Percent of the plan still unused. Null when the meter has no reading. */
  remaining: number | null
  /** Why this account cannot take a run. Null when it can. */
  error: string | null
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const SECRET_RE = /crsr_|sk-|ghp_|github_pat|xox[abpr]|Bearer\s/i

/** A label safe to show and to put in a pull request. A key-shaped string is not a name. */
export function payerLabel(label: string | null | undefined): string {
  const name = (label ?? '').replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim().slice(0, 80)
  if (!name || SECRET_RE.test(name)) return 'Cursor account'
  return name
}

/** Percent of the plan still unused, from a stored meter reading. */
export function remainingFromUsage(raw: unknown): number | null {
  const u = storedUsage(raw)
  if (!u) return null
  const used = u.total ?? u.first ?? u.other
  if (used == null) return null
  return Math.max(0, Math.round(100 - used))
}

/** Why a saved account cannot pay, or null when it can. */
export function cursorAccountError(
  row: { status?: string | null; test_status?: string | null; last_error?: string | null; exhausted_until?: string | null },
  now = Date.now(),
): string | null {
  if (row.status && row.status !== 'active') return 'not active'
  if (row.test_status && row.test_status.startsWith('error')) return 'the key check failed'
  if (row.last_error && row.last_error.trim()) return 'it has an error'
  const until = row.exhausted_until ? Date.parse(row.exhausted_until) : NaN
  if (Number.isFinite(until) && until > now) return 'used up'
  return null
}

function byCredit(a: CursorPayerAccount, b: CursorPayerAccount): number {
  const ar = a.remaining ?? -1
  const br = b.remaining ?? -1
  if (br !== ar) return br - ar
  return a.label.localeCompare(b.label) || a.id.localeCompare(b.id)
}

/** Healthy accounts, the one with the most credit left first. */
export function healthyPayers(accounts: readonly CursorPayerAccount[]): CursorPayerAccount[] {
  return accounts.filter((a) => a.id && !a.error).sort(byCredit)
}

/** Dialog options: Mushi picks, then each healthy account. A failing account is left out. */
export function payerOptions(accounts: readonly CursorPayerAccount[]): Array<{ id: string; label: string }> {
  const healthy = healthyPayers(accounts)
  if (!healthy.length) return []
  return [
    { id: 'auto', label: 'Mushi picks' },
    ...healthy.map((a) => ({ id: a.id, label: a.remaining == null ? a.label : `${a.label} · ${a.remaining}% left` })),
  ]
}

/**
 * The account that pays. A chosen id is that healthy account, or null when it
 * cannot. Automatic choice rotates healthy accounts, most credit first.
 */
export function chooseCursorPayer(
  accounts: readonly CursorPayerAccount[],
  choice: string | null | undefined,
  lastId: string | null,
): CursorPayerAccount | null {
  const healthy = healthyPayers(accounts)
  if (choice && choice !== 'auto') return healthy.find((a) => a.id === choice) ?? null
  if (!healthy.length) return null
  const i = lastId ? healthy.findIndex((a) => a.id === lastId) : -1
  return healthy[(i + 1) % healthy.length] ?? null
}

/** `cursorKeyId` on a dispatch: omitted or "auto" lets Mushi pick; otherwise a key id. */
export function parseCursorKeyChoice(raw: unknown): { ok: true; id: string | null } | { ok: false; message: string } {
  if (raw == null || raw === '') return { ok: true, id: null }
  if (typeof raw !== 'string') return { ok: false, message: 'cursorKeyId must be a saved Cursor account id, or omitted so Mushi picks.' }
  const id = raw.trim()
  if (!id || id === 'auto') return { ok: true, id: null }
  if (!UUID_RE.test(id)) return { ok: false, message: 'cursorKeyId must be a saved Cursor account id.' }
  return { ok: true, id }
}

/** The line a pull request description uses for the account that paid. */
export function paidByLine(label: string | null | undefined): string {
  return `Paid by: ${payerLabel(label)}`
}

/** The account name stored on a fix attempt, or null when the attempt did not record one. */
export function payerLabelFromRef(ref: unknown): string | null {
  if (!ref || typeof ref !== 'object') return null
  const label = (ref as { key_label?: unknown }).key_label
  if (typeof label !== 'string' || !label.trim()) return null
  return payerLabel(label)
}
