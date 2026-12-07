/**
 * FILE: apps/admin/src/lib/retiredPages.tsx
 * PURPOSE: Console pages retired from the product (MB-013, ADR 0075 §3).
 *          Experiments, Plugins and Feature requests had no use in 90 days
 *          (2026-12-07: 0 experiment assignments, 0 installed plugins and
 *          0 feature votes ever). Their old URLs redirect here for one
 *          release, keeping the app (`project`) and every other param except
 *          the old page's own `tab`. Their code is deleted the release after.
 *
 * The page files stay listed as knip production entries (package.json) until
 * that deletion, so they are not counted as unused meanwhile.
 */

import { Navigate, useLocation } from 'react-router-dom'

/** @internal Exported for tests. */
export const RETIRED_PAGES = {
  '/experiments': '/settings',
  '/marketplace': '/settings',
  '/feature-board': '/feedback',
} as const satisfies Record<string, string>

export type RetiredPath = keyof typeof RETIRED_PAGES

/** A retired page whose old link lands with a line saying where it went (`?retired=`). */
const RETIRED_NOTE: Partial<Record<RetiredPath, string>> = { '/marketplace': 'plugins' }

/**
 * Where a retired page's URL goes. `tab` named one of the old page's tabs, so it is dropped.
 * @internal Exported for tests.
 */
export function retiredPageTarget(path: RetiredPath, search: string, hash = ''): string {
  const params = new URLSearchParams(search)
  params.delete('tab')
  const note = RETIRED_NOTE[path]
  if (note) params.set('retired', note)
  const query = params.toString()
  return `${RETIRED_PAGES[path]}${query ? `?${query}` : ''}${hash}`
}

export function RetiredPageRedirect({ path }: { path: RetiredPath }) {
  const { search, hash } = useLocation()
  return <Navigate to={retiredPageTarget(path, search, hash)} replace />
}
