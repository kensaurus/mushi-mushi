/**
 * FILE: apps/admin/src/lib/userRetry.ts
 * PURPOSE: Tell a person's Retry press from an automatic reload (MB-089). A read the server failed
 *          waits out a backoff (lib/supabase.ts); Realtime, focus, polls and mounting panels wait,
 *          but a person who presses Retry gets a real request.
 *
 *          A Retry button runs its handler through asUserRetry. apiFetch and usePageData's reload()
 *          read inUserRetry() synchronously inside it, so nothing that happens to run later counts.
 */

let depth = 0

/** Run a Retry button's handler: the reads it starts skip the server-failure backoff once. */
export function asUserRetry(handler: () => unknown): void {
  depth += 1
  try {
    handler()
  } finally {
    depth -= 1
  }
}

/** True only while a Retry handler is running (synchronously). */
export function inUserRetry(): boolean {
  return depth > 0
}
