/**
 * FILE: packages/server/supabase/functions/_shared/request-steps.ts
 * PURPOSE: What one request did before an error, for the error's event in Sentry.
 *
 * One worker answers many requests at the same time, and the Deno SDK (9.47.1) keeps one list of
 * steps and one set of tags for all of them. So each request has its own here, in its own async
 * context (as in request-memo.ts). Outside a request there is none.
 */

import { AsyncLocalStorage } from 'node:async_hooks'

export interface RequestStep {
  type: 'http'
  category: 'fetch'
  timestamp?: number
  level?: 'fatal' | 'error' | 'warning' | 'log' | 'info' | 'debug'
  data: { method?: string; host?: string; status_code?: number }
}

interface RequestNotes {
  steps: RequestStep[]
  traceId?: string
}

/** The last steps are the ones that explain an error. */
const MAX_STEPS = 30

const store = new AsyncLocalStorage<RequestNotes>()

/** Run a request with its own notes. Inside another one it shares that one's. */
export function withRequestNotes<T>(run: () => T): T {
  return store.getStore() ? run() : store.run({ steps: [] }, run)
}

export function requestNotes(): RequestNotes | undefined {
  return store.getStore()
}

/** Keep a finished request to outside as method, host and status. Its path and query can hold a key or a search word. */
export function noteFetch(step: { timestamp?: number; level?: RequestStep['level']; data?: Record<string, unknown> }): void {
  const notes = store.getStore()
  if (!notes) return
  const { method, url, status_code: status } = step.data ?? {}
  notes.steps.push({
    type: 'http',
    category: 'fetch',
    timestamp: step.timestamp,
    level: step.level,
    data: {
      method: typeof method === 'string' ? method : undefined,
      host: hostOf(url),
      status_code: typeof status === 'number' ? status : undefined,
    },
  })
  if (notes.steps.length > MAX_STEPS) notes.steps.shift()
}

function hostOf(url: unknown): string | undefined {
  try {
    return new URL(String(url)).host || undefined
  } catch {
    return undefined
  }
}
