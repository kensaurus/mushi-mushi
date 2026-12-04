/**
 * FILE: apps/admin/src/lib/displayName.ts
 * PURPOSE: Raw codes shown where a person reads a name (scorecard 2026-12-03 C2): an event code
 *          sent as a title ("native_secure_auth_storage_unavailable"), a feature code
 *          ("receipt_read"), a model slug ("claude-sonnet-5-5"). One formatter, so every page
 *          says the same name; the raw value stays on hover where the page keeps it.
 */

import { cursorModelLabel } from './cursorModelLabel'

/** A bare machine code: lowercase words joined by underscores, no spaces ("v1.2" is not one). */
const BARE_CODE = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)+$/

/**
 * "native_secure_auth_storage_unavailable" → "Native secure auth storage unavailable",
 * "receipt_read" → "Receipt read". Anything that is not a bare code (a sentence, a name, an app
 * id like "solo-boss") is returned as it is.
 */
export function codeName(raw: string): string {
  const s = raw.trim()
  if (!BARE_CODE.test(s)) return raw
  const words = s.replace(/_+/g, ' ')
  return words.charAt(0).toUpperCase() + words.slice(1)
}

/** "claude-sonnet-5-5" → "Claude Sonnet 5.5", "grok-4.7-high" → "Grok 4.7 High"; empty stays empty. */
export function modelName(slug: string | null | undefined): string {
  return cursorModelLabel(slug) ?? ''
}
