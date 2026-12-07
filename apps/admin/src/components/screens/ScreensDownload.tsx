/**
 * FILE: apps/admin/src/components/screens/ScreensDownload.tsx
 * PURPOSE: The Screens "Download" button. The zip's counts (how many
 *          pictures, how many not scored) sit in a disclosure, not on the button.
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
    <details className={`text-sm ${disabled ? 'pointer-events-none opacity-60' : ''}`} data-testid="screens-download">
      <summary className="inline-flex min-h-8 cursor-pointer list-none items-center text-sm font-medium text-fg max-sm:min-h-10 [&::-webkit-details-marker]:hidden">
        {busy ? `Zipping ${busy}` : 'Download'}
      </summary>
      <div className="mt-1 flex flex-col items-start gap-2 border-t border-edge pt-2">
        <p className="text-sm text-fg">{label}</p>
        <Btn size="sm" onClick={onDownload} disabled={disabled || busy != null}>
          Save zip
        </Btn>
      </div>
    </details>
  )
}
