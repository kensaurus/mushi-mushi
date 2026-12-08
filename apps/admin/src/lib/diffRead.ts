/**
 * FILE: apps/admin/src/lib/diffRead.ts
 * PURPOSE: A high-risk AI fix merges only after a person read its diff
 *          (ADR 0132). The server decides; the console shows whether a read
 *          is needed and done (`diff_read` on GET /v1/admin/fixes/:id/timeline)
 *          and the diff itself (GET /v1/admin/fixes/:id/diff).
 */

import { apiFetch } from './supabase'

export interface DiffReadView {
  required: boolean
  read: boolean
  status: 'read' | 'not_read' | 'unavailable'
  via: 'console' | 'github_review' | null
  areas: string[]
  reason: string | null
}

interface FixDiffFile {
  filename: string
  status: string
  additions: number
  deletions: number
  patch: string | null
}

export interface FixDiff {
  files: FixDiffFile[]
  complete: boolean
}

/** The merge button waits: the change needs a read and none is recorded. */
export function diffReadBlocksMerge(d: DiffReadView | null | undefined): boolean {
  return d?.required === true && d.read !== true
}

/** "sign-in", "sign-in and payments", "sign-in, payments and the database" (the server's words). */
export function diffAreaWords(areas: readonly string[]): string {
  const list = areas.slice(0, 3)
  if (list.length === 0) return 'a high-risk area'
  return list.length === 1 ? list[0]! : `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`
}

export async function fetchDiffRead(fixId: string): Promise<DiffReadView | null> {
  const res = await apiFetch<{ diff_read?: DiffReadView | null }>(`/v1/admin/fixes/${fixId}/timeline`)
  return res.ok ? (res.data?.diff_read ?? null) : null
}

export async function fetchFixDiff(fixId: string): Promise<{ ok: true; diff: FixDiff } | { ok: false; error: string }> {
  const res = await apiFetch<FixDiff>(`/v1/admin/fixes/${fixId}/diff`)
  if (!res.ok || !res.data) return { ok: false, error: res.error?.message ?? 'Could not load the diff' }
  return { ok: true, diff: { files: res.data.files ?? [], complete: res.data.complete !== false } }
}
