/**
 * Report-group merge (/graph?tab=backend "Merge groups").
 *
 * The route used to ignore every write error and answer `{ ok: true }`, so a
 * failed move still deleted the source group and reported success. Each step
 * is now checked, and the source group is only deleted after its reports
 * moved and the target's count was written.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { reporterIsAddressable } from './reporter-token.ts'

export type MergeGroupsResult =
  | { ok: true; moved: number; reportCount: number }
  | { ok: false; step: 'move' | 'count' | 'update' | 'delete'; message: string }

/** Roles that may merge (and so delete) report groups. Viewers only read. */
export function canMergeReportGroups(role: string | null | undefined): boolean {
  return role === 'owner' || role === 'admin' || role === 'member'
}

/**
 * How many people reported each group's bug, for "You and a few others reported this" (reporter-copy.ts
 * groupBucket). Counted from the reports, each person once: the stored `report_count` is the size of one
 * match, so on 2026-12-24 a person whose own two reports made a group read that others had it too.
 * The key is one device's: two keys of one signed-in person (end_user_id) are one person.
 */
export async function groupPeople(db: SupabaseClient, groupIds: readonly string[]): Promise<{ people: Map<string, number>; error: string | null }> {
  if (groupIds.length === 0) return { people: new Map(), error: null }
  const { data, error } = await db.from('reports').select('report_group_id, reporter_token_hash, end_user_id').in('report_group_id', [...groupIds]).not('reporter_token_hash', 'is', null)
  /** Per group, one set of keys and user ids for each person. */
  const seen = new Map<string, Array<Set<string>>>()
  for (const r of (data ?? []) as Array<{ report_group_id: string; reporter_token_hash: string; end_user_id: string | null }>) {
    if (!reporterIsAddressable(r.reporter_token_hash)) continue
    const ids = [r.reporter_token_hash, ...(r.end_user_id ? [r.end_user_id] : [])]
    const known = seen.get(r.report_group_id) ?? []
    const same = known.filter((person) => ids.some((id) => person.has(id)))
    seen.set(r.report_group_id, [...known.filter((person) => !same.includes(person)), new Set([...ids, ...same.flatMap((person) => [...person])])])
  }
  return { people: new Map([...seen].map(([id, who]) => [id, who.length])), error: error?.message ?? null }
}

export async function mergeReportGroups(
  db: SupabaseClient,
  sourceGroupId: string,
  targetGroupId: string,
  /** Both groups' project: the move never touches another project's reports. */
  projectId?: string,
): Promise<MergeGroupsResult> {
  let move = db
    .from('reports')
    .update({ report_group_id: targetGroupId })
    .eq('report_group_id', sourceGroupId)
  if (projectId) move = move.eq('project_id', projectId)
  const { data: moved, error: moveErr } = await move.select('id')
  if (moveErr) return { ok: false, step: 'move', message: moveErr.message }

  const { count, error: countErr } = await db
    .from('reports')
    .select('id', { count: 'exact', head: true })
    .eq('report_group_id', targetGroupId)
  if (countErr || count == null) return { ok: false, step: 'count', message: countErr?.message ?? 'count unavailable' }

  const { error: updateErr } = await db
    .from('report_groups')
    .update({ report_count: count, updated_at: new Date().toISOString() })
    .eq('id', targetGroupId)
  if (updateErr) return { ok: false, step: 'update', message: updateErr.message }

  const { error: deleteErr } = await db.from('report_groups').delete().eq('id', sourceGroupId)
  if (deleteErr) return { ok: false, step: 'delete', message: deleteErr.message }

  return { ok: true, moved: (moved ?? []).length, reportCount: count }
}

export type GroupUnderResult =
  | { ok: true; groupId: string; canonicalId: string }
  | { ok: false; status: 400 | 404 | 500; message: string }

/**
 * "Same as another report" for a report the dedup never grouped: put it in
 * the other report's group (made if that one has none), so it can close as a
 * duplicate and its reporter follows the other report. Triage 2026-12-05:
 * the close picker said "(group it first)" and the console had no way to
 * group a report, so a person could not close an obvious duplicate.
 */
export async function groupUnderReport(
  db: SupabaseClient,
  input: { projectId: string; reportId: string; targetId: string },
): Promise<GroupUnderResult> {
  const { projectId, reportId, targetId } = input
  if (targetId === reportId) return { ok: false, status: 400, message: 'A report cannot be the same as itself. Pick the other report.' }
  const { data: target, error: targetErr } = await db
    .from('reports')
    .select('id, report_group_id, title, summary, description')
    .eq('id', targetId)
    .eq('project_id', projectId)
    .maybeSingle()
  if (targetErr) return { ok: false, status: 500, message: targetErr.message }
  if (!target) return { ok: false, status: 404, message: 'That report is not in this app.' }
  const t = target as { id: string; report_group_id: string | null; title: string | null; summary: string | null; description: string | null }

  const { data: self, error: selfErr } = await db
    .from('reports')
    .select('report_group_id')
    .eq('id', reportId)
    .eq('project_id', projectId)
    .maybeSingle()
  if (selfErr) return { ok: false, status: 500, message: selfErr.message }
  const oldGroupId = (self as { report_group_id?: string | null } | null)?.report_group_id ?? null

  let groupId = t.report_group_id
  let canonicalId = targetId
  if (groupId) {
    const { data: group, error: groupErr } = await db
      .from('report_groups')
      .select('canonical_report_id')
      .eq('id', groupId)
      .maybeSingle()
    if (groupErr) return { ok: false, status: 500, message: groupErr.message }
    const current = (group as { canonical_report_id?: string | null } | null)?.canonical_report_id ?? null
    if (current && current !== reportId) {
      canonicalId = current
    } else {
      // The group was led by the report being closed (or by nobody): the other report leads now.
      const { error } = await db.from('report_groups').update({ canonical_report_id: targetId }).eq('id', groupId)
      if (error) return { ok: false, status: 500, message: error.message }
    }
  } else {
    const label = (t.title || t.summary || t.description || '').slice(0, 100)
    const { data: made, error: makeErr } = await db
      .from('report_groups')
      .insert({ project_id: projectId, canonical_report_id: targetId, title: `Group: ${label}`, report_count: 1 })
      .select('id')
      .single()
    if (makeErr || !made) return { ok: false, status: 500, message: makeErr?.message ?? 'group not made' }
    groupId = (made as { id: string }).id
    const { error } = await db.from('reports').update({ report_group_id: groupId }).eq('id', targetId).eq('project_id', projectId)
    if (error) return { ok: false, status: 500, message: error.message }
  }

  const { error: moveErr } = await db
    .from('reports')
    .update({ report_group_id: groupId })
    .eq('id', reportId)
    .eq('project_id', projectId)
  if (moveErr) return { ok: false, status: 500, message: moveErr.message }

  for (const gid of new Set([groupId, oldGroupId].filter((g): g is string => Boolean(g)))) {
    const { count, error: countErr } = await db
      .from('reports')
      .select('id', { count: 'exact', head: true })
      .eq('report_group_id', gid)
    if (countErr || count == null) continue
    await db.from('report_groups').update({ report_count: count, updated_at: new Date().toISOString() }).eq('id', gid)
  }
  return { ok: true, groupId, canonicalId }
}
