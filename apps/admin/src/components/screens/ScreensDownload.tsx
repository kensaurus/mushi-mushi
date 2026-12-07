/**
 * FILE: apps/admin/src/components/screens/ScreensDownload.tsx
 * PURPOSE: The Screens Download button. It saves the zip at once. With
 *          nothing to save it is disabled for a pointer and a keyboard.
 *          The counts sit in one muted line beside the button; with nothing
 *          to save, that line says why (R4 run 3: a disabled button gave no reason).
 */

import { useId } from 'react'
import { Btn } from '../ui'

/**
 * Why Download is off: the check kept no pictures (none were saved, or they are no longer stored).
 * @internal Exported for tests only.
 */
export const NOTHING_TO_DOWNLOAD = 'Nothing to download: this check has no saved pictures.'

export function ScreensDownload({
  label,
  busy,
  disabled,
  onDownload,
}: {
  /** The counts, from downloadAllLabel. */
  label: string
  busy: string | null
  /** No picture to save. The line beside the button then says so. */
  disabled: boolean
  onDownload: () => void
}) {
  const lineId = useId()
  const empty = disabled && busy == null
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1" data-testid="screens-download">
      <Btn kind="bring" glyph="download" size="sm" variant="ghost" onClick={onDownload} disabled={disabled || busy != null} aria-describedby={lineId}>
        {busy ? `Zipping ${busy}` : 'Download'}
      </Btn>
      <p id={lineId} className="text-xs text-fg-muted" data-testid="screens-download-line">
        {empty ? NOTHING_TO_DOWNLOAD : label}
      </p>
    </div>
  )
}
