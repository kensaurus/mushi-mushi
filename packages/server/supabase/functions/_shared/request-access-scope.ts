/**
 * FILE: packages/server/supabase/functions/_shared/request-access-scope.ts
 * PURPOSE: How long a project-access answer may be used, by who is asking (lead 2026-12-07).
 *
 *   - An API key request (SDK, CLI, MCP, local worker) may use an "allowed" answer its edge
 *     worker kept for up to 30 s (api/shared.ts projectAccessCache). It is marked here.
 *   - A console session reads afresh on every request, so removing a person or lowering their
 *     role takes effect on their next one. Inside one read request the answer is shared: one
 *     lookup however many times it is asked, and one for a whole list of apps.
 *   - Anything else (a callback, a job) reads afresh each time.
 *
 * The shared answer ends when the handler returns: a stream or background work that asks later
 * reads afresh. Same AsyncLocalStorage pattern as request-write-scope.ts.
 */

import { AsyncLocalStorage } from 'node:async_hooks'

interface ConsoleRead {
  userId: string
  open: boolean
  answers: Map<string, Promise<unknown>>
  asked: { ids: string[]; batch: Promise<Map<string, unknown>> } | null
}

const store = new AsyncLocalStorage<'key' | ConsoleRead>()

/** Run an API key's request: it may use a kept "allowed" answer. */
export function runAsKeyRequest<T>(fn: () => Promise<T>): Promise<T> {
  return store.run('key', fn)
}

/** Whether this request may use an "allowed" answer kept from an earlier one. */
export function mayUseKeptAccess(): boolean {
  return store.getStore() === 'key'
}

/** Run a console read. A fan-out's sub-requests (nav-meta) join the request they belong to. */
export async function runAsConsoleRead<T>(userId: string, fn: () => Promise<T>): Promise<T> {
  const outer = store.getStore()
  if (typeof outer === 'object' && outer.open && outer.userId === userId) return fn()
  const scope: ConsoleRead = { userId, open: true, answers: new Map(), asked: null }
  try {
    return await store.run(scope, fn)
  } finally {
    scope.open = false
  }
}

/**
 * The answer for one app inside this console read, or null when there is no such request to share
 * in. Apps asked for in the same tick (a list) go out as one `readMany`, which answers for every id.
 * A failed read is not kept.
 */
export function sharedAccess<T>(userId: string, projectId: string, readMany: (ids: string[]) => Promise<Map<string, T>>): Promise<T> | null {
  const scope = store.getStore()
  if (typeof scope !== 'object' || !scope.open || scope.userId !== userId) return null
  const kept = scope.answers.get(projectId) as Promise<T> | undefined
  if (kept) return kept
  if (!scope.asked) {
    const ids: string[] = []
    const batch = Promise.resolve().then(() => {
      scope.asked = null
      return readMany(ids)
    })
    scope.asked = { ids, batch }
  }
  scope.asked.ids.push(projectId)
  const answer = (scope.asked.batch as Promise<Map<string, T>>).then((all) => all.get(projectId)!)
  scope.answers.set(projectId, answer)
  answer.catch(() => scope.answers.delete(projectId))
  return answer
}
