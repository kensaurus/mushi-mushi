/**
 * FILE: packages/server/supabase/functions/_shared/langfuse-delete.ts
 * PURPOSE: Delete Langfuse traces when a data subject is erased (G-13).
 *
 * Langfuse's public API deletes traces by id with
 * `DELETE /api/public/traces` and `{ "traceIds": [...] }` (with their
 * observations and scores). Deletion is asynchronous on Langfuse's side,
 * usually done within 15 minutes, and Langfuse sends no confirmation
 * (https://langfuse.com/docs/administration/data-deletion, read 2026-12-02).
 * Batches of at most 1,000 ids, as Langfuse's own example does.
 *
 * Without platform Langfuse keys nothing was traced, so there is nothing to
 * delete: the result says `not_configured`. Any non-2xx throws, and so does no
 * answer within the timeout; the ids are queued, so the caller keeps them for
 * the next attempt (trace-deletions.ts).
 */
import { platformLangfuseHost } from './langfuse-host.ts'

export const LANGFUSE_DELETE_BATCH = 1000
const LANGFUSE_DELETE_TIMEOUT_MS = 10_000

export type LangfuseDeleteResult = { submitted: number; status: 'deleted' | 'not_configured' | 'nothing_to_delete' }

export async function deleteLangfuseTraces(
  traceIds: readonly string[],
  opts: {
    get?: (name: string) => string | undefined
    fetchImpl?: typeof fetch
    timeoutMs?: number
  } = {},
): Promise<LangfuseDeleteResult> {
  const get = opts.get ?? ((n: string) => Deno.env.get(n))
  const fetchImpl = opts.fetchImpl ?? fetch
  const ids = [...new Set(traceIds.filter((t) => typeof t === 'string' && t.length > 0))]
  const publicKey = get('LANGFUSE_PUBLIC_KEY')
  const secretKey = get('LANGFUSE_SECRET_KEY')
  if (!publicKey || !secretKey) return { submitted: 0, status: 'not_configured' }
  if (ids.length === 0) return { submitted: 0, status: 'nothing_to_delete' }

  const url = `${platformLangfuseHost(get)}/api/public/traces`
  const auth = btoa(`${publicKey}:${secretKey}`)
  let submitted = 0
  for (let i = 0; i < ids.length; i += LANGFUSE_DELETE_BATCH) {
    const batch = ids.slice(i, i + LANGFUSE_DELETE_BATCH)
    const res = await fetchImpl(url, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json', Authorization: `Basic ${auth}` },
      body: JSON.stringify({ traceIds: batch }),
      signal: AbortSignal.timeout(opts.timeoutMs ?? LANGFUSE_DELETE_TIMEOUT_MS),
    })
    if (!res.ok) {
      const detail = await res.text().then((t) => t.slice(0, 200)).catch(() => '')
      throw new Error(`Langfuse trace delete failed: ${res.status} ${detail}`)
    }
    submitted += batch.length
  }
  return { submitted, status: 'deleted' }
}
