/**
 * FILE: apps/admin/src/lib/listRows.ts
 * PURPOSE: The rows of a list answer. `coerceApiResult` (lib/apiEnvelope.ts) hands over a bare array when the
 *          route sent only `data`, and `{ data, total, … }` when it sent more, so a reader must take both.
 *          Reading `.data` alone left the Sudden jumps charts blank on every app (walk of 2026-12-27).
 */

export function listRows<T>(payload: T[] | { data: T[] } | null | undefined): T[] {
  if (!payload) return []
  return Array.isArray(payload) ? payload : (payload.data ?? [])
}
