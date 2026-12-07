/**
 * FILE: apps/admin/src/components/screens/ScreensDownload.tsx
 * PURPOSE: The Screens Download button. It saves the zip at once. With
 *          nothing to save it is disabled for a pointer and a keyboard.
 *          The counts sit in one muted line beside the button.
 */

import { Btn } from '../ui'

export function ScreensDownload({
  label,
  busy,
  disabled,
  onDownload,
}: {
  /** The counts, from downloadAllLabel. */
  label: string
  busy: string | null
  disabled: boolean
  onDownload: () => void
}) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1" data-testid="screens-download">
      <Btn kind="bring" glyph="download" size="sm" variant="ghost" onClick={onDownload} disabled={disabled || busy != null}>
        {busy ? `Zipping ${busy}` : 'Download'}
      </Btn>
      <p className="text-xs text-fg-muted">{label}</p>
    </div>
  )
}
