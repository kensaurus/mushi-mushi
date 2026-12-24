/**
 * FILE: apps/admin/src/components/promises/NorthStarLine.tsx
 * PURPOSE: Whose voice the promise numbers test (owner's console audit, 2026-12-16), above the
 *          promises on Home and Promises: on Mushi Mushi's own app, that its users are its builders;
 *          everywhere, which app is the north-star baseline and why. On Promises the app owner can
 *          pick another baseline in a drawer (NorthStarBaselineDrawer); the data's pick is the default.
 */

import type { SettingMarks } from '../../lib/settingMarks'
import { Link } from 'react-router-dom'
import { NorthStarBaselineDrawer } from './NorthStarBaselineDrawer'
import { baselineLine, BUILDERS_LINE, showBuildersLine, type BaselineAnswer } from '../../lib/northStar'

export function NorthStarLine({
  projectId,
  baseline,
  editable = false,
  onSaved,
  marks,
}: {
  projectId: string
  baseline: BaselineAnswer | null | undefined
  editable?: boolean
  onSaved?: () => void
  marks?: SettingMarks | null
}) {
  const line = baselineLine(baseline)
  const builders = showBuildersLine(projectId)
  if (!line && !builders) return null
  return (
    <div className="mb-2 space-y-0.5 text-sm" data-testid="north-star-line">
      {builders ? (
        <p className="font-medium text-fg" data-testid="north-star-builders">
          {BUILDERS_LINE}
        </p>
      ) : null}
      {line ? (
        <p className="flex flex-wrap items-center gap-x-2 text-fg-secondary" data-testid="north-star-baseline">
          <span>{line}</span>
          {baseline?.baseline && !baseline.isThis ? (
            <Link to={`/promises?project=${encodeURIComponent(baseline.baseline.projectId)}`} className="font-medium text-link underline underline-offset-2 max-sm:leading-10">
              Open its promises
            </Link>
          ) : null}
        </p>
      ) : null}
      {/* The owner's pick lives in a drawer: a status page sets nothing up (IA rule 5). */}
      {editable && baseline?.canSet && baseline.apps.length > 1 ? <NorthStarBaselineDrawer projectId={projectId} baseline={baseline} onSaved={onSaved} marks={marks} /> : null}
    </div>
  )
}
