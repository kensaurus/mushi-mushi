/**
 * FILE: apps/admin/src/components/screens/mapScreens.ts
 * PURPOSE: Every screen of a check as the map shows it: scored, or shown without a score and why.
 */

import { keepShotUrls } from '../../lib/screens'
import { isNotLoaded, notCheckedReason, notReachedLink, runInProgress, type UxScorecardData } from '../../lib/uxScorecard'
import type { MapScreen } from './ScreensMap'

export type ScreensData = UxScorecardData & { shots?: Record<string, string> }

export function mapScreens(data: ScreensData | null): MapScreen[] {
  if (!data) return []
  const rows = new Map(data.rows.map((r) => [r.key, r]))
  // A reload keeps each picture's URL while it lives, so the browser does not download it again (an ended check only).
  const shots = keepShotUrls(data.shots, { ended: !runInProgress(data.run) })
  const keys = [...new Set([...data.rows.map((r) => r.key), ...(data.unscored ?? []).map((u) => u.key), ...Object.keys(shots ?? {})])]
  return keys.map((key) => {
    const row = rows.get(key) ?? null
    const unscored = data.unscored?.find((u) => u.key === key)
    const label = row?.label ?? unscored?.label ?? key
    // A capture that landed on another screen is shown, never scored as the page it was asked for.
    const missed = notReachedLink(unscored)
    // A page that did not finish loading is shown, never scored or counted (batch 4).
    // An address that showed the site's not-found page is shown the same way (live re-score 2026-12-04).
    return {
      key,
      label,
      url: shots?.[key] ?? null,
      row: missed != null ? null : row,
      notReached: missed,
      looksLikeHome: missed == null && !row && unscored?.looksLikeHome === true,
      notLoaded: missed == null && !row && isNotLoaded(unscored),
      notFound: missed == null && !row && unscored?.notFound === true,
      notChecked: missed == null && !row && unscored?.notChecked ? notCheckedReason(unscored.note) : null,
      budgetLeft: missed == null && !row && unscored?.budgetLeft === true,
      // A website check's tag: a public page, signed out, a redirect, look-alikes (glot.it 2026-12-09).
      site: data.run?.siteCheck?.pages?.[key] ?? null,
    }
  })
}
