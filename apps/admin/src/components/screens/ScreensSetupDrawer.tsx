/**
 * FILE: apps/admin/src/components/screens/ScreensSetupDrawer.tsx
 * PURPOSE: "Set up checks": the site check, the signed-in check, a phone
 *          capture and a folder of screenshots. They are forms, so they live
 *          in this drawer and not on the Screens status view.
 */

import { useEffect } from 'react'
import { Card } from '../ui'
import { Drawer } from '../Drawer'
import { ScreensAdd, type LastBuild } from './ScreensAdd'
import { ScreensSiteCheck, type SiteRetry } from './ScreensSiteCheck'
import { ScreensAutoCapture, type CaptureRetry } from './ScreensAutoCapture'
import { ScreensSignedInCheck } from './ScreensSignedInCheck'
import type { PreparedScreens } from '../../lib/screens'

export function ScreensSetupDrawer({
  open,
  onClose,
  projectId,
  appName,
  lead,
  filesReady,
  siteRetry,
  prefill,
  focus = null,
  pickNonce,
  captureRetry,
  initial,
  last,
  onUploaded,
  onUploadFailed,
  onReadyChange,
  onSiteDone,
  onSiteFailed,
  onSignedIn,
  retryKey = 'new',
}: {
  open: boolean
  onClose: () => void
  projectId: string
  appName: string
  /** Another button on the page is the main one. */
  lead: boolean
  filesReady: boolean
  siteRetry: SiteRetry | null
  prefill: string | null
  /** `upload` scrolls the folder form into view. A site check leaves this empty. */
  focus?: string | null
  pickNonce: number
  captureRetry: (CaptureRetry & { forRun: string }) | null
  initial: PreparedScreens | null
  last: LastBuild | null
  onUploaded: (id: string) => void
  onUploadFailed: () => void
  onReadyChange: (ready: boolean) => void
  onSiteDone: (id: string) => void
  onSiteFailed: () => void
  onSignedIn: (id: string) => void
  /** Remounts the folder picker when a failed check asks for the same files again. */
  retryKey?: string
}) {
  useEffect(() => {
    if (!open || focus !== 'upload') return
    document.getElementById('screens-setup-upload')?.scrollIntoView?.()
  }, [open, focus])
  return (
    <Drawer open={open} onClose={onClose} title="Set up checks" width="lg">
      <div className="flex flex-col gap-4 px-4 py-3">
        <p className="max-w-reading text-sm text-fg-secondary">Four ways to add screens. Pick the one that fits your app.</p>
        <ScreensSiteCheck projectId={projectId} primary={!lead && !filesReady} retry={siteRetry} prefill={prefill} onDone={onSiteDone} onFailed={onSiteFailed} />
        <ScreensSignedInCheck projectId={projectId} onOpen={onSignedIn} />
        <ScreensAutoCapture projectId={projectId} retry={captureRetry} />
        <Card id="screens-setup-upload" className="flex flex-col gap-4 p-4 sm:p-5">
          <div>
            <h3 className="text-base font-semibold text-fg">Add your own screenshots</h3>
            <p className="mt-0.5 max-w-reading text-sm text-fg-secondary">Drop a folder of pictures from a phone, an emulator or a capture script.</p>
          </div>
          <ScreensAdd
            key={retryKey}
            projectId={projectId}
            appName={appName}
            initial={initial}
            last={last}
            onDone={onUploaded}
            onFailed={onUploadFailed}
            primary={!lead}
            pickNonce={pickNonce}
            onReadyChange={onReadyChange}
          />
          <CaptureHelp />
        </Card>
      </div>
    </Drawer>
  )
}

/** By hand, folded away: the buttons above do this for you. */
function CaptureHelp() {
  return (
    <details className="rounded-lg border border-edge-subtle bg-surface px-4 py-3 text-sm text-fg-secondary">
      <summary className="inline-flex min-h-8 cursor-pointer items-center text-sm font-semibold text-fg max-sm:min-h-10">Do it by hand</summary>
      <ol className="mt-2 flex max-w-reading list-decimal flex-col gap-2 pl-5">
        <li>
          <span className="font-medium text-fg">Android phone or emulator:</span> open each screen and run{' '}
          <code className="rounded-xs bg-surface-overlay px-1 font-mono">adb exec-out screencap -p &gt; home.png</code> in Git Bash. Name each file after the screen, then drop the folder above.
        </li>
        <li>
          <span className="font-medium text-fg">Every screen at once, with its version:</span> the capture scripts in Mushi's <code className="rounded-xs bg-surface-overlay px-1 font-mono">docs/templates/ux-native/</code> write a folder (with a build.json) you can drop above.
        </li>
      </ol>
    </details>
  )
}
