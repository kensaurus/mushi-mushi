/**
 * FILE: packages/server/supabase/functions/_shared/fix-parts.ts
 * PURPOSE: Which parts of an app a fix changes, because each part goes live in its own way. A website
 *          release proves nothing about a Supabase function or a migration: two lets-talk fixes that
 *          only changed a function read "live" while it was never deployed (2026-12-29).
 *
 * Pure: no imports.
 */

export interface FixParts {
  /** A Supabase server function changed: live when a function deploy that contains it worked. */
  functions: boolean
  /** Migration files: live when the database lists them as applied. */
  migrations: string[]
  /** Anything else that ships, or nothing that ships: live with the app's own deploy. */
  app: boolean
}

/** Tests, documents and workflow files ship nowhere. */
const NOT_SHIPPED = /(^|\/)(__tests__|tests?|e2e|docs|\.github)\/|[._](test|spec)\.[a-z]+$|\.mdx?$/i

export function fixParts(files: readonly string[]): FixParts {
  const shipped = files.map((f) => f.replace(/\\/g, '/')).filter((f) => !NOT_SHIPPED.test(f))
  const functions = shipped.some((f) => /(^|\/)supabase\/functions\//.test(f))
  const migrations = shipped.filter((f) => /(^|\/)supabase\/migrations\/[^/]+\.sql$/.test(f))
  const app = shipped.some((f) => !/(^|\/)supabase\//.test(f)) || (!functions && migrations.length === 0)
  return { functions, migrations, app }
}

/** Why a merged fix with server parts is not called live, in one sentence; null when it has none. */
export function serverPartsNote(files: unknown): string | null {
  const parts = fixParts(Array.isArray(files) ? files.filter((f): f is string => typeof f === 'string') : [])
  if (parts.functions && parts.migrations.length > 0) return 'It changes a server function and the database. An app release does not deploy those, and Mushi Mushi has not seen both go live yet.'
  if (parts.functions) return 'It changes a server function. An app release does not deploy that, and Mushi Mushi has not seen a function deploy with it yet.'
  if (parts.migrations.length > 0) return 'It changes the database. An app release does not do that, and Mushi Mushi has not seen the migration in the database yet.'
  return null
}
