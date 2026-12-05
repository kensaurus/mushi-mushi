/**
 * FILE: apps/admin/src/lib/platformIntegrationForm.ts
 * PURPOSE: Pure draft ↔ request-body mapping for the platform integration
 *          cards (IntegrationsPage). Most fields are plain strings; a `list`
 *          field (e.g. Sentry's extra project slugs) is a comma-separated
 *          string in the form and a string array on the wire.
 */

import type { FieldSource, PlatformDef } from '../components/integrations/types'

/**
 * "a, b  c,,b" → ["a", "b", "c"] (trimmed, deduped, order kept).
 * @internal Exported for unit tests only.
 */
export function parseListInput(raw: string): string[] {
  return [...new Set(raw.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean))]
}

/** Saved GET values → editable draft strings (lists joined with ", "). */
export function draftFromSaved(saved: Record<string, unknown>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(saved).map(([k, v]) => [
      k,
      v == null ? '' : Array.isArray(v) ? v.filter((s) => typeof s === 'string').join(', ') : String(v),
    ]),
  )
}

function sameList(a: readonly string[], b: unknown): boolean {
  const saved = Array.isArray(b) ? b.filter((s): s is string => typeof s === 'string') : []
  return a.length === saved.length && a.every((v, i) => v === saved[i])
}

/**
 * Request body for PUT /v1/admin/integrations/platform/:kind: only the fields
 * the user changed. Untouched values (booleans and numbers the form shows as
 * text, masked secrets) are never echoed back as strings, and a save that
 * never touched a list field keeps working before the server migration that
 * adds its column. A list field is sent as an array; clearing a field sends
 * `''` (or `[]`), which the server stores as cleared.
 */
export function platformSaveBody(
  def: Pick<PlatformDef, 'fields'>,
  draft: Record<string, string>,
  saved: Record<string, unknown>,
): Record<string, unknown> {
  const listFields = new Set(def.fields.filter((f) => f.list).map((f) => f.name))
  const savedDraft = draftFromSaved(saved)
  const body: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(draft)) {
    if (!listFields.has(k)) {
      if (v !== savedDraft[k]) body[k] = v
      continue
    }
    const next = parseListInput(v)
    if (!sameList(next, saved[k])) body[k] = next
  }
  return body
}

/**
 * Secret fields whose value this project stores itself — what the card's
 * "Remove key" clears. A field the resolver tracks counts only when its
 * source is 'project' (an org default or env var is not this project's to
 * remove); an untracked one (e.g. a webhook secret) counts when it is set.
 */
export function projectStoredSecretFields(
  def: Pick<PlatformDef, 'fields'>,
  config: Record<string, unknown>,
  sourceByField: Record<string, unknown> | undefined,
): string[] {
  return def.fields
    .filter((f) => f.type === 'password')
    .filter((f) => {
      if (sourceByField && f.name in sourceByField) return sourceByField[f.name] === 'project'
      const v = config[f.name]
      return v != null && v !== ''
    })
    .map((f) => f.name)
}

/** Primary Sentry project slug first, then the extras; deduped. */
export function sentryProjectsFromConfig(config: Record<string, unknown>): string[] {
  const primary = typeof config.sentry_project_slug === 'string' ? config.sentry_project_slug.trim() : ''
  const extra = Array.isArray(config.sentry_extra_project_slugs)
    ? config.sentry_extra_project_slugs.filter((s): s is string => typeof s === 'string')
    : []
  return [...new Set([primary, ...extra].map((s) => s.trim()).filter(Boolean))]
}

/**
 * Required fields a save would leave empty: not in the draft, not covered by
 * an org default or an environment variable. A `requiredToConnectOnly` field
 * does not block a save that changes the card's other fields.
 */
export function missingRequiredFields<F extends { name: string; required?: boolean; requiredToConnectOnly?: boolean }>(
  def: { fields: readonly F[] },
  draft: Record<string, string>,
  changed: Record<string, unknown>,
  sourceByField: Record<string, FieldSource | undefined> = {},
): F[] {
  return def.fields.filter((f) => {
    if (!f.required) return false
    if ((draft[f.name] ?? '').trim()) return false
    const src = sourceByField[f.name]
    if (src === 'env' || src === 'org') return false
    if (f.requiredToConnectOnly && Object.keys(changed).some((k) => k !== f.name)) return false
    return true
  })
}

/**
 * True when every required field is set: on the project, or filled by the
 * resolver from org defaults or an environment variable. The Sentry card and
 * the Bugs page's "Import from Sentry" panel share this test.
 */
export function platformRequiredOk(
  def: Pick<PlatformDef, 'fields'>,
  config: Record<string, unknown>,
  sourceByField?: Record<string, FieldSource>,
): boolean {
  return def.fields.filter((f) => f.required).every((f) => {
    if (config[f.name] != null) return true
    const src = sourceByField?.[f.name]
    return src === 'org' || src === 'env'
  })
}
