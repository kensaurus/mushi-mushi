/**
 * FILE: apps/admin/src/components/release/DeployAgeText.tsx
 * PURPOSE: "37 hours ago" for a deploy, in the one rounding Home, Releases, Progress and Apps use
 *          (lib/deployAge.ts, review r9 NEW 11), with the exact time on hover.
 */

import { Tooltip } from '../ui/misc'
import { deployAge } from '../../lib/deployAge'
import { consoleDate } from '../../lib/format'

export function DeployAgeText({ at, now = Date.now() }: { at: string; now?: number }) {
  const age = deployAge(at, now)
  if (!age) return null
  return (
    <Tooltip content={consoleDate(at, { time: true })}>
      <span className="cursor-help" data-testid="deploy-age">
        {age.words}
      </span>
    </Tooltip>
  )
}
