/**
 * FILE: packages/server/supabase/functions/_shared/request-write-scope.ts
 * PURPOSE: Whether the current request may change something (any method but
 *          GET, HEAD and OPTIONS), readable deep in the call chain.
 *
 * userCanAccessProject keeps an "allowed" answer per worker for 30 s, so a
 * member who was just removed, or whose role was lowered, could still act on
 * a worker that answered before the change. Reads may use that answer; a
 * write must not. The auth middleware runs the rest of each changing request
 * inside this scope, and the access check reads the database afresh there,
 * on every route, without each route passing the method along. Same
 * AsyncLocalStorage pattern as key-project-scope.ts.
 */

import { AsyncLocalStorage } from 'node:async_hooks'

const writeStore = new AsyncLocalStorage<true>()

const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])

/** True for a method that may change something. */
export function isWriteMethod(method: string | undefined | null): boolean {
  return !READ_METHODS.has((method ?? 'GET').toUpperCase())
}

/** Run `fn` marked as a changing request when `method` is not a read. */
export function runForRequestMethod<T>(method: string | undefined | null, fn: () => Promise<T>): Promise<T> {
  return isWriteMethod(method) ? writeStore.run(true, fn) : fn()
}

/** True inside a changing request (see runForRequestMethod). */
export function inWriteRequest(): boolean {
  return writeStore.getStore() === true
}

/**
 * Run `fn` as a read inside a changing request, to list what the caller may read (a key's reach,
 * review r5) where the changing request's rule (no app where the caller is a viewer) must not apply.
 */
export function asRead<T>(fn: () => Promise<T>): Promise<T> {
  return writeStore.exit(fn)
}
