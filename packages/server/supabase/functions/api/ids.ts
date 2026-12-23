/**
 * Pure ID format validators for API route params.
 * Kept free of Hono imports so vitest can pin contracts without Deno.
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A UUID of any version, as Postgres takes it: a newer version (7) is an id too. */
export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_RE.test(value);
}
