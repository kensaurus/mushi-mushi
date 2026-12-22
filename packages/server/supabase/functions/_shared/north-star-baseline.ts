/**
 * FILE: packages/server/supabase/functions/_shared/north-star-baseline.ts
 * PURPOSE: Whose voice the north-star numbers test (owner's console audit, 2026-12-16). Each app's
 *          promise numbers count its own reports, but an owner's apps are not alike: Mushi Mushi's own
 *          app is reported on by its builders, so its "your users" numbers test Mushi Mushi, not
 *          anyone's users. The baseline app is the one whose numbers stand for "your users":
 *            - by default, worked out from data: the owner's app with the most reports from its users
 *              (reporter_kind end_user) in the last 30 days;
 *            - the owner can choose another one (owner_console_settings.baseline_project_id).
 *          Promise health says which app it is and why, so a number is never read as the wrong voice.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'

type Db = Pick<SupabaseClient, 'from'>

export const BASELINE_DAYS = 30
const DAY_MS = 86_400_000

export interface BaselineApp {
  projectId: string
  name: string
  /** Reports from the app's users in the last 30 days. */
  userReports: number
  /** 'owner_chose': the owner picked it; 'most_user_reports': worked out from data. */
  why: 'owner_chose' | 'most_user_reports'
}

export interface BaselineAnswer {
  baseline: BaselineApp | null
  /** The app being looked at is the baseline. */
  isThis: boolean
  /** The person looking owns the app, so the choice is theirs. */
  canSet: boolean
  /** Every app of the owner with its user reports, most first: the choices. */
  apps: Array<{ projectId: string; name: string; userReports: number }>
}

/** @internal Exported for tests. The default: most user reports; ties go to the app's name, so it never flips. */
export function pickBaseline(apps: ReadonlyArray<{ projectId: string; name: string; userReports: number }>, chosen: string | null): BaselineApp | null {
  const mine = chosen ? apps.find((a) => a.projectId === chosen) : undefined
  if (mine) return { ...mine, why: 'owner_chose' }
  const best = [...apps].sort((a, b) => b.userReports - a.userReports || a.name.localeCompare(b.name))[0]
  return best && best.userReports > 0 ? { ...best, why: 'most_user_reports' } : null
}

/** The owner's choice, or null when none was made (or the table is not there yet). Undefined: not read. */
export async function readChoice(db: Db, ownerId: string): Promise<string | null | undefined> {
  const { data, error } = await db.from('owner_console_settings').select('baseline_project_id').eq('user_id', ownerId).maybeSingle()
  if (error) return (error as { code?: string }).code === '42P01' ? null : undefined
  return (data as { baseline_project_id?: string | null } | null)?.baseline_project_id ?? null
}

/** Save (or clear) the owner's baseline app. Only one of their own apps may be chosen. */
export async function writeBaseline(db: Db, ownerId: string, projectId: string | null): Promise<'saved' | 'not_theirs' | 'failed'> {
  if (projectId) {
    const { data, error } = await db.from('projects').select('id').eq('id', projectId).eq('owner_id', ownerId).maybeSingle()
    if (error) return 'failed'
    if (!data) return 'not_theirs'
  }
  const { error } = await db.from('owner_console_settings').upsert({ user_id: ownerId, baseline_project_id: projectId, set_at: new Date().toISOString() }, { onConflict: 'user_id' })
  return error ? 'failed' : 'saved'
}

/**
 * The baseline for one app's page: its owner's apps, their user reports in 30 days and the owner's
 * choice. Null when it could not be read (the page then says nothing about it, never a guess).
 */
export async function northStarBaseline(db: Db, userId: string, projectId: string, now: number = Date.now()): Promise<BaselineAnswer | null> {
  const p = await db.from('projects').select('owner_id').eq('id', projectId).maybeSingle()
  if (p.error) return null
  const owner = (p.data as { owner_id?: string | null } | null)?.owner_id ?? null
  if (!owner) return { baseline: null, isThis: false, canSet: false, apps: [] }
  const [owned, chosen] = await Promise.all([
    db.from('projects').select('id, name').eq('owner_id', owner).limit(200),
    readChoice(db, owner),
  ])
  if (owned.error || chosen === undefined) return null
  const list = (owned.data ?? []) as Array<{ id: string; name: string | null }>
  const since = new Date(now - BASELINE_DAYS * DAY_MS).toISOString()
  const counts = await Promise.all(
    list.map((a) =>
      db.from('reports').select('id', { count: 'exact', head: true }).eq('project_id', a.id).eq('reporter_kind', 'end_user').gte('created_at', since),
    ),
  )
  if (counts.some((c) => (c as { error?: unknown }).error)) return null
  const apps = list
    .map((a, i) => ({ projectId: a.id, name: a.name ?? 'Unnamed app', userReports: (counts[i] as { count?: number | null }).count ?? 0 }))
    .sort((a, b) => b.userReports - a.userReports || a.name.localeCompare(b.name))
  const baseline = pickBaseline(apps, chosen)
  return { baseline, isThis: baseline?.projectId === projectId, canSet: owner === userId, apps }
}
