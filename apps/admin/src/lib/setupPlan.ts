/**
 * FILE: apps/admin/src/lib/setupPlan.ts
 * PURPOSE: One prompt setup in the console (ADR 0170): the plan an AI agent
 *          proposed, in words, and what the press and the undo did to each row.
 *          The plan is an approval of kind settings_setup (lib/approvals.ts);
 *          its rows are the server's (_shared/setup-core.ts).
 */

import type { Approval } from './approvals'
import { apiFetchMutate } from './supabase'

export type SetupValue = string | boolean | string[]

export interface SetupRow {
  set: string
  what: string
  was: SetupValue
  to: SetupValue
  why: string
  state?: 'set' | 'out' | 'changed' | 'back' | 'kept'
}

/** The plan's rows: as proposed while it waits, with what became of each once it was pressed. */
export function setupRows(a: Approval): SetupRow[] {
  const rows = a.result?.rows ?? a.target.rows
  return Array.isArray(rows) ? (rows as SetupRow[]) : []
}

export function setupWish(a: Approval): string {
  return typeof a.target.wish === 'string' && a.target.wish ? a.target.wish : a.summary
}

export function setupNotes(a: Approval): string[] {
  return Array.isArray(a.target.notes) ? a.target.notes.filter((n): n is string => typeof n === 'string') : []
}

/** Something was set and nobody put it back yet. */
export function canUndoSetup(a: Approval): boolean {
  return a.kind === 'settings_setup' && a.status === 'approved' && !a.result?.undoneAt && setupRows(a).some((r) => r.state === 'set')
}

const WORDS: Record<string, string> = { '': 'Standard', auto: 'Automatic', inherit: 'Same as the page' }

/** A value as the person reads it: "Bottom left", "On", "Standard". Their own texts stay as written. */
export function setupValueText(set: string, value: SetupValue): string {
  if (set === 'screenshot.notice' && value === false) return 'Hidden'
  if (typeof value === 'boolean') return value ? 'On' : 'Off'
  if (Array.isArray(value)) return value.length > 0 ? value.join(' · ') : 'None'
  if (value in WORDS) return WORDS[value]!
  // The choices are ids ("bottom-left", "high"); colours and texts are the person's.
  return /^(button\.(corner|theme)|alerts\.from)$/.test(set) ? (value.charAt(0).toUpperCase() + value.slice(1)).replace('-', ' ') : value
}

/** `#rrggbb` when the value is a colour, for the small sample beside it. */
export function setupColour(set: string, value: SetupValue): string | null {
  return set === 'button.colour' && typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value) ? value : null
}

/** What became of a row, in words; null while the plan waits. */
export function setupStateText(row: SetupRow): string | null {
  switch (row.state) {
    case 'set': return 'Set'
    case 'out': return 'You left this out'
    case 'changed': return 'Changed since the plan, so left alone'
    case 'back': return 'Back to before'
    case 'kept': return 'Changed since, so kept'
    default: return null
  }
}

const things = (n: number) => `${n} ${n === 1 ? 'setting' : 'settings'}`

/** One line for a pressed plan. */
export function setupOutcomeText(a: Approval): string {
  // Pressed, but what became of each row was not stored: never claim either way.
  if (!Array.isArray(a.result?.rows)) return 'You pressed this, but the result was not stored. Look at the settings to see what changed.'
  const count = (state: SetupRow['state']) => setupRows(a).filter((r) => r.state === state).length
  if (a.result?.undoneAt) return count('kept') > 0 ? `Undone. ${things(count('kept'))} changed since, so kept.` : 'Undone. Everything is back to before.'
  const [set, changed] = [count('set'), count('changed')]
  if (set === 0) return 'Nothing was changed: these settings changed since the plan was made. Ask your agent for a new one.'
  return changed > 0 ? `${things(set)} changed. ${changed} left alone because you changed ${changed === 1 ? 'it' : 'them'} since.` : `${things(set)} changed.`
}

export async function undoSetup(id: string): Promise<{ ok: boolean; message: string | null; approval: Approval | null }> {
  const res = await apiFetchMutate<{ approval?: Approval }>(`/v1/admin/approvals/${encodeURIComponent(id)}/undo`, { method: 'POST' })
  return {
    ok: res.ok,
    message: res.ok ? null : res.error?.message ?? 'No answer came. Reload the page to see whether it was undone.',
    approval: res.data?.approval ?? null,
  }
}

/** What to paste to an AI agent that is connected over MCP. */
export const SETUP_REQUEST = `Set up Mushi Mushi for this app with the Mushi Mushi tools you are connected to.
1. Call setup_options to see what can be set and how it is set now. If you do not have that tool, call enable_toolset with "setup" first.
2. Look at this app's colours, words and layout, then ask me at most three short questions.
3. Send everything as one plan with propose_setup, with a short reason for each change, and give me the link.
I look at it there and press once. Never ask me for a key or a password.`
