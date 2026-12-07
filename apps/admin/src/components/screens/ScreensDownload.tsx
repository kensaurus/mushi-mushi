/**
 * FILE: apps/admin/src/components/screens/ScreensDownload.tsx
 * PURPOSE: The Screens "Download" button. The zip's counts (how many
 *          pictures, how many not scored) sit in the menu, not on the button.
 */

import { useState } from 'react'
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
  const [open, setOpen] = useState(false)
  return (
    <div className="relative">
      <Btn variant="ghost" size="sm" aria-expanded={open} aria-haspopup="menu" onClick={() => setOpen((v) => !v)} data-testid="screens-download">
        {busy ? `Zipping ${busy}` : 'Download'}
      </Btn>
      {open ? (
        <div role="menu" className="absolute right-0 z-20 mt-1 w-72 rounded-md border border-edge bg-surface-raised p-3 shadow-raised">
          <p className="text-sm text-fg">{label}</p>
          <Btn size="sm" className="mt-2" onClick={() => { setOpen(false); onDownload() }} disabled={disabled || busy != null}>
            Save zip
          </Btn>
        </div>
      ) : null}
    </div>
  )
}
