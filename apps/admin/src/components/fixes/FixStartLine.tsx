/**
 * FILE: apps/admin/src/components/fixes/FixStartLine.tsx
 * PURPOSE: What starts a fix in this app, in one sentence: on Fixes beside "Fixes are not paused", and on Home
 *          under "0 being fixed" while bugs are open. Only Settings said it, so a list that stood still looked
 *          broken (2027-01-01). Nothing is said when the setting could not be read.
 *          It takes the colour of its place: with its own it was dark on the brown ground of Home (2027-01-01).
 */

import { Link } from 'react-router-dom'
import { usePageData } from '../../lib/usePageData'
import { AUTOFIX_MODE_PATH, fixStartWords, isAutofixMode } from '../settings/autofixMode'

export function FixStartLine({ projectId }: { projectId: string }) {
  const { data } = usePageData<{ autofix_mode?: string; can_toggle?: boolean }>(`/v1/admin/projects/${projectId}/autofix`)
  if (!data || !isAutofixMode(data.autofix_mode)) return null
  return (
    <span data-testid="fix-start-line">
      {fixStartWords(data.autofix_mode)}
      {data.can_toggle ? <> <Link to={AUTOFIX_MODE_PATH} className="inline-flex min-h-6 items-center font-medium underline underline-offset-2">Change</Link></> : null}
    </span>
  )
}
