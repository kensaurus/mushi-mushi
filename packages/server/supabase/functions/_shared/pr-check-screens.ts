/**
 * FILE: packages/server/supabase/functions/_shared/pr-check-screens.ts
 * PURPOSE: The pictures behind a Mushi check's screens item (ADR 0116): each
 *          page before and after, with short-lived read links, and why a page
 *          was not compared. Read only: it decides nothing about the check.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { toPublicSupabaseUrl } from './public-url.ts'
import type { PrCheckRow } from './pr-check-read.ts'
import { fmtScore } from './screen-pair.ts'
import { splitSidePageKey, type PairSideName } from './screen-pair-db.ts'
import { scorecardShotPath, uploadShotNames } from './ux-scorecard-io.ts'
import { UX_CAPTURES_BUCKET } from './ux-runs.ts'

/** Long enough to look at the pictures, short enough that a copied link soon stops working. */
export const SCREENS_URL_TTL_SEC = 900
const MAX_PAGES = 60

/** One side of a page: its picture, or why there is none. */
export type CheckScreenSide = { url: string } | { missing: 'not_captured' | 'not_stored' }

export interface CheckScreen {
  path: string
  before: CheckScreenSide
  after: CheckScreenSide
  /** The page the check says got worse. */
  worse: boolean
  /** What was measured or judged worse. Absent when it did not get worse, or an older check kept no reason for it. */
  worseWhy?: string
  /** Why the page was not compared (screen-pair.ts NotCheckedWhy); null when it was. */
  notCompared: string | null
}

interface ScreensItem {
  id: string
  advisory?: boolean
  detail?: string
  evidence?: { worst?: { path?: unknown; signals?: unknown; before?: unknown; after?: unknown; stoppedLoading?: unknown } | null; worse?: unknown; notChecked?: unknown; compared?: unknown }
}

/**
 * The pages the item says got worse, each with its reason (screen-pair.ts `worse`). A check from before
 * 2026-12-23 has the reason of its lead page only; the others are the ones its sentence names.
 */
function worsePages(item: ScreensItem | undefined, captured: Iterable<string>): Map<string, string | null> {
  const stored = Array.isArray(item?.evidence?.worse) ? (item.evidence.worse as Array<{ path?: unknown; why?: unknown }>) : []
  const out = new Map<string, string | null>()
  for (const w of stored) if (typeof w?.path === 'string') out.set(w.path, typeof w.why === 'string' && w.why ? w.why : null)
  const worst = item?.evidence?.worst
  if (out.size > 0 || typeof worst?.path !== 'string') return out
  const signals = Array.isArray(worst.signals) ? worst.signals.filter((s): s is string => typeof s === 'string') : []
  out.set(worst.path, worst.stoppedLoading === true
    ? 'It loaded before the change and does not load with it'
    : signals.length > 0
      ? signals.join('; ')
      : typeof worst.before === 'number' && typeof worst.after === 'number' ? `The score fell from ${fmtScore(worst.before)} to ${fmtScore(worst.after)} of 10` : null)
  const also = /Also worse: (.*)$/s.exec(item?.detail ?? '')?.[1] ?? ''
  for (const p of captured) if (!out.has(p) && (also.startsWith(`${p} (`) || also.includes(`, ${p} (`))) out.set(p, null)
  return out
}

/** The check's pages, the ones that need a look first. Null when they could not be read. */
export async function screensOfCheck(db: SupabaseClient, projectId: string, check: Pick<PrCheckRow, 'screens_run_id' | 'checks'>): Promise<CheckScreen[] | null> {
  if (!check.screens_run_id) return []
  // The run is read by the app too: a check never opens another app's pictures.
  const { data: run, error: runError } = await db.from('ux_runs').select('id').eq('id', check.screens_run_id).eq('project_id', projectId).maybeSingle()
  if (runError) return null
  if (!run) return []
  const { data, error } = await db.from('ux_surfaces').select('path, thumbs').eq('run_id', check.screens_run_id).limit(400)
  if (error) return null

  const names = new Map<string, string | null>()
  const captured = new Set<string>()
  const keyOf = (side: PairSideName, path: string) => `${side} ${path}`
  for (const row of (data ?? []) as Array<{ path: string; thumbs: unknown }>) {
    const at = splitSidePageKey(row.path)
    if (!at) continue
    captured.add(at.path)
    const shots = uploadShotNames(row.thumbs)
    const name = shots.find((n) => /\/settled\.\w+$/.test(n)) ?? shots[0]
    names.set(keyOf(at.side, at.path), name ? scorecardShotPath(projectId, check.screens_run_id, name) : null)
  }

  const item = (check.checks ?? []).find((c) => c.id === 'screens') as ScreensItem | undefined
  const evidence = item?.evidence
  const pages = [...captured].sort()
  const worse = worsePages(item, pages)
  const why = new Map<string, string>()
  for (const n of Array.isArray(evidence?.notChecked) ? (evidence.notChecked as Array<{ path?: unknown; why?: unknown }>) : []) {
    if (typeof n?.path !== 'string' || typeof n.why !== 'string') continue
    // A look that never came is over (pr-check.ts marks the item advisory): it no longer waits.
    why.set(n.path, item?.advisory && n.why === 'comparing' ? 'side_by_side_timed_out' : n.why)
  }
  // The check named no reason for these: a side that was never captured, or a run nothing was read from yet.
  for (const p of pages) {
    if (why.has(p) || worse.has(p)) continue
    if (!names.has(keyOf('base', p))) why.set(p, 'no_base')
    else if (!names.has(keyOf('head', p))) why.set(p, 'no_head')
    else if (typeof evidence?.compared !== 'number') why.set(p, 'unscored')
  }
  const paths = [...new Set([...worse.keys(), ...why.keys(), ...pages])].slice(0, MAX_PAGES)

  const wanted = paths.flatMap((p) => [names.get(keyOf('base', p)), names.get(keyOf('head', p))]).filter((n): n is string => Boolean(n))
  const urls = new Map<string, string>()
  if (wanted.length > 0) {
    const { data: signed, error: signError } = await db.storage.from(UX_CAPTURES_BUCKET).createSignedUrls(wanted, SCREENS_URL_TTL_SEC)
    if (signError) return null
    // A picture whose file is gone gets no link: it reads "no longer stored", not a broken picture.
    for (const s of signed ?? []) if (s.path && s.signedUrl && !s.error) urls.set(s.path, toPublicSupabaseUrl(s.signedUrl))
  }
  const sideOf = (side: PairSideName, path: string): CheckScreenSide => {
    const name = names.get(keyOf(side, path))
    const url = name ? urls.get(name) : undefined
    return url ? { url } : { missing: name === undefined ? 'not_captured' : 'not_stored' }
  }
  return paths.map((path) => {
    const worseWhy = worse.get(path)
    return { path, before: sideOf('base', path), after: sideOf('head', path), worse: worse.has(path), ...(worseWhy ? { worseWhy } : {}), notCompared: why.get(path) ?? null }
  })
}
