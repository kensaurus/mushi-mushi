/**
 * FILE: packages/server/supabase/functions/_shared/console-write-hooks.ts
 * PURPOSE: What a worker forgets after a console write (MB-089).
 *
 * Some reads keep an answer per worker for a short while (Home, 10 s; access is still checked on
 * every call). A console write can change any of them, so jwtAuth calls consoleWriteHappened()
 * once a changing request has run, and every kept answer registered here is dropped on this
 * worker. Other workers follow within their own TTL.
 *
 * Dependency-free so auth.ts can import it without growing other functions.
 */

const forgets = new Set<() => void>()

/** Run `forget` after every console write on this worker. */
export function onConsoleWrite(forget: () => void): void {
  forgets.add(forget)
}

/** A console write ran on this worker: drop every kept answer registered with onConsoleWrite. */
export function consoleWriteHappened(): void {
  for (const forget of forgets) forget()
}
