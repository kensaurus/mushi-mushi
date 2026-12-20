// SPDX-License-Identifier: MIT
// Copyright (c) 2024–2026 kensaurus LLC — Mushi Mushi
/**
 * FILE: packages/server/supabase/functions/_shared/cursor-payer.ts
 * PURPOSE: "Who pays" for a Cursor fix (#1417): account names safe to store
 *          and show, the cursorKeyId field, and what a fix attempt says about
 *          its payer. The database half is cursor-payer-db.ts.
 *          Pure: no Deno globals, so vitest imports it directly.
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const SECRET_RE = /crsr_|sk-|ghp_|github_pat|xox[abpr]|Bearer\s/i
/** Labels are free text, and people type the account's address. */
const EMAIL_RE = /\S@\S/

const UNNAMED = 'Cursor account'
/** The app's own Cursor key from Integrations (project_settings.cursor_api_key_ref), as a choice. */
export const INTEGRATIONS = 'integrations'
export const INTEGRATIONS_LABEL = "This app's Cursor connection"

/** The account that paid for a fix's own run (external_agent_ref), as a "Who pays" choice: a pool key id, INTEGRATIONS, or null. */
export function startWithOf(ref: unknown): string | null {
  const r = ref as { key_id?: unknown; key_source?: unknown } | null
  if (typeof r?.key_id === 'string') return r.key_id
  return r?.key_source === 'legacy' ? INTEGRATIONS : null
}

const SHA256_HEX = /^[0-9a-f]{64}$/

/** SHA-256 of a Cursor key, hex. The key itself is never stored. */
export async function legacyKeyFingerprint(key: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key))
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

/** The fingerprint recorded on a legacy-paid run, or null when the run did not record one. */
export function legacyFingerprintOf(ref: unknown): string | null {
  const hash = (ref as { legacy_key_sha256?: unknown } | null)?.legacy_key_sha256
  return typeof hash === 'string' && SHA256_HEX.test(hash) ? hash : null
}

/** Someone else's universal key never shows its label (ADR 0031). */
export const TEAMMATE_ACCOUNT = "A teammate's account"

/** An account name safe to store and show: never a key or an email address. */
export function payerLabel(label: string | null | undefined): string {
  const name = (label ?? '').replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim().slice(0, 80)
  return !name || SECRET_RE.test(name) || EMAIL_RE.test(name) ? UNNAMED : name
}

/** `cursorKeyId` on a dispatch: omitted or "auto" lets Mushi pick; "integrations" is the app's Integrations key; otherwise a saved key's id. */
export function parseCursorKeyChoice(raw: unknown): { ok: true; id: string | null } | { ok: false; message: string } {
  if (raw == null || raw === '' || raw === 'auto') return { ok: true, id: null }
  if (raw === INTEGRATIONS) return { ok: true, id: INTEGRATIONS }
  if (typeof raw === 'string' && UUID_RE.test(raw.trim())) return { ok: true, id: raw.trim() }
  return { ok: false, message: 'cursorKeyId must be the id of a saved Cursor account, or left out so Mushi Mushi picks.' }
}

/**
 * The payer a person reads on a fix, or null when the attempt names none.
 * `viewerId` null = nobody in particular (a pull request body).
 */
export function payerNameFromRef(ref: unknown, viewerId: string | null): string | null {
  if (!ref || typeof ref !== 'object') return null
  const r = ref as { key_label?: unknown; key_owner?: unknown; key_source?: unknown }
  if (r.key_source === 'legacy') return INTEGRATIONS_LABEL
  if (typeof r.key_owner === 'string') return viewerId && r.key_owner === viewerId ? 'Your own account' : TEAMMATE_ACCOUNT
  return typeof r.key_label === 'string' && r.key_label.trim() ? payerLabel(r.key_label) : null
}

/** Did a person choose this attempt's account? Such a fix is never sent again on another one. */
export function payerWasChosen(ref: unknown): boolean {
  return !!ref && typeof ref === 'object' && (ref as { key_chosen?: unknown }).key_chosen === true
}

/** Starts every refusal of a chosen account; fix-worker files it as the account's state, not a server error. */
const NOT_STARTED = 'The Cursor run did not start:'
export const chosenAccountRefusal = (why: string): string => `${NOT_STARTED} ${why} No other account was billed. Press Retry and choose who pays.`
export const isChosenAccountRefusal = (message: string | null | undefined): boolean => (message ?? '').startsWith(NOT_STARTED)

const PAYER_START = '<!-- mushi:payer -->'
const PAYER_END = '<!-- /mushi:payer -->'

/** The PR body with the payer line at its end, or replaced where it is. In code quotes, so a label can never mention or link. */
export function withPayerLine(body: string, name: string): string {
  const block = `${PAYER_START}\nCursor account that paid: \`${name.replace(/`/g, "'")}\`\n${PAYER_END}`
  const start = body.indexOf(PAYER_START)
  const end = start >= 0 ? body.indexOf(PAYER_END, start) : -1
  return end >= 0 ? `${body.slice(0, start)}${block}${body.slice(end + PAYER_END.length)}` : `${body.trimEnd()}${body.trim() ? '\n\n' : ''}${block}`
}
