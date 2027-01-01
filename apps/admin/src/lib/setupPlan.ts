/**
 * FILE: apps/admin/src/lib/setupPlan.ts
 * PURPOSE: One prompt setup in the console (ADR 0170): the plan an AI agent, or the
 *          person's answers in Set up, proposed, in words, and what the press and the undo did to each row.
 *          The plan is an approval of kind settings_setup (lib/approvals.ts);
 *          its rows are the server's (_shared/setup-core.ts).
 */

import type { Approval } from './approvals'
import { cliCommand } from './cliSetupCommands'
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
  if (set === 0) return 'Nothing was changed: these settings changed since the plan was made. Make a new plan.'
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

/** The one address of the one prompt setup: Set up, open at the request and the five questions. */
export const ONE_PROMPT_PATH = '/onboarding?tab=prompt'
/** For somebody new and for somebody who is stuck: one name, one place. */
export const ONE_PROMPT_LABEL = 'Set up or fix with one prompt'

/**
 * What to paste to an AI agent for an app that is set up. Its owner may be stuck rather than new (owner, 2026-12-30), so
 * the agent first looks for what is broken and says so, and only then suggests settings. It names the app, because one
 * agent may reach several, and says what to do for an agent that is not connected over MCP yet.
 */
export function setupRequest(projectId?: string): string {
  return `Help me with Mushi Mushi in this app, with the Mushi Mushi tools you are connected to.${projectId ? ` In Mushi Mushi this app is project ${projectId}: give that id to each tool below.` : ''}
1. Call diagnose_setup. Tell me in plain words what works, what does not, and what to do first. If only I can do it, tell me which page to open.
   If you do not have the tools below, call enable_toolset with "setup" first.
   If you have no Mushi Mushi tools at all, run: ${cliCommand('npx mushi-mushi setup --ide claude')}
   In Cursor, use --ide cursor. Then ask me to restart you, sign in to Mushi Mushi, choose this app, tick "Also allow changes", and paste this request again. Stop there.
2. Ask me what I am stuck on or want to change, in at most three short questions. If I want nothing changed, stop there.
3. Call setup_options to see what can be set and how it is set now. Look at this app's colours, words and layout, and at how its repo names branches, where that matters for what I said.
4. Send everything as one plan with propose_setup, with a short reason for each change, and give me the link.
I look at it there and press once. Never ask me for a key or a password.`
}

/**
 * The same for an app that is not set up yet. That agent has no Mushi Mushi tools, and an editor reads a new
 * connection only after a restart, so the request ends with the line to paste then.
 */
export function firstSetupRequest(projectId: string): string {
  return `Add Mushi Mushi to this app. It puts a bug report button in the app and explains every report.
1. In this app's folder, run: ${cliCommand(`npx mushi-mushi --yes --project-id ${projectId}`)}
   It prints a sign-in link. Show it to me and wait while I approve. If it prints code, add it to the file it names and make sure the app uses it.
   In Next.js, wrap {children} in app/layout.tsx with the new <Providers>: the button does not show until you do this.
   If it stops with an error, tell me what it said and stop here.
2. So that you can use Mushi Mushi yourself, run: ${cliCommand('npx mushi-mushi setup --ide claude')}
   In Cursor, use --ide cursor.
3. Then ask me to restart you, sign in to Mushi Mushi, choose this app, tick "Also allow changes", and paste this line:
   Suggest how Mushi Mushi should look and alert me in this app: use setup_options, then propose_setup, and give me the link.
Never ask me for a key or a password.`
}
