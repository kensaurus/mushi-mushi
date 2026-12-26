/**
 * FILE: apps/admin/src/components/reports/WhereLinks.tsx
 * PURPOSE: Where in the app a bug happened, as plain links: its area, then its page. The same on the open
 *          bug and in the panel beside the list. Where neither is known, the code path as text.
 */

import { FactLink } from './BugFacts'

export function WhereLinks({ area, page, path = null }: { area: string | null | undefined; page: string | null; path?: string | null }) {
  if (!area && !page) return path ? <span className="wrap-anywhere">{path}</span> : null
  return (
    <span className="flex min-w-0 flex-wrap items-baseline gap-x-2">
      {area ? <FactLink to={`/reports?area=${encodeURIComponent(area)}`} title={`Bugs in ${area}`}>{area}</FactLink> : null}
      {page ? <FactLink to={`/activity?route=${encodeURIComponent(page)}`} title={`Activity for page: ${page}`}>{page}</FactLink> : null}
    </span>
  )
}
