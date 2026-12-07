/**
 * FILE: apps/admin/src/lib/whoPaysChoice.ts
 * PURPOSE: The Start a fix "Who pays" options. Eligible accounts only, most
 *          credit left first. The server list is already filtered.
 */

export interface WhoPaysAccount {
  id: string
  label: string
  remaining: number | null
  error: string | null
}

export interface CursorPayersState {
  accounts: WhoPaysAccount[]
  defaultId: string | null
  loading: boolean
  error: string | null
  /** This app's fixes run on Cursor, or this retry forces Cursor. */
  cursor: boolean
}

export const CURSOR_PAYERS_IDLE: CursorPayersState = { accounts: [], defaultId: null, loading: false, error: null, cursor: false }

/** Eligible accounts, most credit left first. A failing account is left out. */
export function whoPaysOptions(accounts: readonly WhoPaysAccount[]): Array<{ value: string; label: string }> {
  return accounts
    .filter((a) => a.id && !a.error)
    .sort((a, b) => (b.remaining ?? -1) - (a.remaining ?? -1) || a.label.localeCompare(b.label) || a.id.localeCompare(b.id))
    .map((a) => ({ value: a.id, label: a.remaining == null ? a.label : `${a.label} · ${a.remaining}% left` }))
}

/** The account the dialog selects until the person picks another. */
export function defaultPayerId(accounts: readonly WhoPaysAccount[]): string | null {
  return whoPaysOptions(accounts)[0]?.value ?? null
}
