/**
 * FILE: apps/admin/src/components/lessons/lessonApproveMany.ts
 * PURPOSE: "Approve selected" / "Approve all shown" on Rules in use: one
 *          request for many waiting lessons (POST /v1/admin/lessons/approve-many),
 *          and its result in plain words: how many were approved, how many
 *          already were, and each one that was not, grouped by why.
 */

import { apiFetch } from '../../lib/supabase'
import { apiErrorText } from '../../lib/apiErrorText'

/** The server's cap on one request (APPROVE_MANY_MAX). */
export const APPROVE_MANY_MAX = 200

export interface ApproveManyResult {
  approved: string[]
  alreadyApproved: string[]
  failed: Array<{ id: string; reason: string }>
}

export async function approveLessons(ids: readonly string[]): Promise<{ ok: true; data: ApproveManyResult } | { ok: false; message: string }> {
  const res = await apiFetch<ApproveManyResult>('/v1/admin/lessons/approve-many', {
    method: 'POST',
    body: JSON.stringify({ ids: ids.slice(0, APPROVE_MANY_MAX) }),
  })
  if (!res.ok || !res.data) return { ok: false, message: apiErrorText(res.error, 'Nothing was approved. Try again in a moment.') }
  return { ok: true, data: { approved: res.data.approved ?? [], alreadyApproved: res.data.alreadyApproved ?? [], failed: res.data.failed ?? [] } }
}

const lessons = (n: number) => `${n} lesson${n === 1 ? '' : 's'}`

/**
 * @internal Exported for tests. The result as one headline and one line per
 * reason a lesson was not approved ("2 not approved: This lesson is retired…").
 */
export function approveManyResultLines(r: ApproveManyResult): { tone: 'ok' | 'warn' | 'danger'; headline: string; failures: string[] } {
  const parts: string[] = []
  if (r.approved.length) parts.push(`Approved ${lessons(r.approved.length)}. Agents can read ${r.approved.length === 1 ? 'it' : 'them'} now.`)
  if (r.alreadyApproved.length) parts.push(`${lessons(r.alreadyApproved.length)} ${r.alreadyApproved.length === 1 ? 'was' : 'were'} already approved.`)
  const byReason = new Map<string, number>()
  for (const f of r.failed) byReason.set(f.reason, (byReason.get(f.reason) ?? 0) + 1)
  const failures = [...byReason].map(([reason, n]) => `${n} not approved: ${reason}`)
  if (!parts.length && !failures.length) parts.push('Nothing to approve.')
  if (!parts.length) parts.push('No lesson was approved.')
  const tone = r.failed.length === 0 ? 'ok' : r.approved.length > 0 ? 'warn' : 'danger'
  return { tone, headline: parts.join(' '), failures }
}
