/**
 * FILE: packages/server/supabase/functions/_shared/postgrest-filter.ts
 *
 * Caller input placed inside a PostgREST filter string (`.or(...)`). There a
 * `,` starts another condition and `(` `)` open or close a group, so a raw
 * value can add conditions of its own (security pass 2026-12-14). Every
 * `.or()` that carries request input goes through one of these.
 */

/**
 * A value as one PostgREST literal: double-quoted, with `"` and `\` escaped,
 * so `,` `.` `:` `(` `)` stay data. Equality keeps its meaning; in a
 * like/ilike value `%` and `_` stay wildcards, so add them around it.
 */
export const orQuote = (v: string): string => `"${v.replace(/["\\]/g, '\\$&')}"`

/**
 * A search term for an unquoted like/ilike value: `,` `(` `)` become spaces,
 * and `%` `_` `\` are escaped so they match themselves.
 */
export function orFilterTerm(q: string): string {
  return q.replace(/[,()]/g, ' ').replace(/[%_\\]/g, (ch) => `\\${ch}`)
}
