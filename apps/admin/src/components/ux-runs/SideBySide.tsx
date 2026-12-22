/**
 * FILE: apps/admin/src/components/ux-runs/SideBySide.tsx
 * PURPOSE: One screen before and after, next to each other: a synced UX run
 *          (UxSurfaceDetail) and a pull request's check (CheckScreens). A side
 *          without a picture says why instead of leaving a gap.
 */

import { useState, type ReactNode } from 'react'

export interface ScreenShot {
  caption: ReactNode
  alt: string
  url: string | null
  /** Why there is no picture. */
  missing?: string
}

const FRAME = 'block w-full rounded-md border border-edge-subtle bg-surface'

function Shot({ shot, openFull }: { shot: ScreenShot; openFull: boolean }) {
  const [failed, setFailed] = useState<string | null>(null)
  const none = !shot.url ? shot.missing ?? 'No picture.' : failed === shot.url ? 'The picture did not load. Close this and open it again.' : null
  const img = <img src={shot.url ?? undefined} alt={shot.alt} className={`${FRAME} h-auto`} onError={() => setFailed(shot.url)} />
  return (
    <figure className="m-0 min-w-0">
      <figcaption className="mb-1 text-xs text-fg-secondary">{shot.caption}</figcaption>
      {none ? (
        <p className={`${FRAME} p-3 text-xs text-fg-secondary`}>{none}</p>
      ) : openFull ? (
        <a href={shot.url!} target="_blank" rel="noreferrer" aria-label={`${shot.alt}, full size in a new tab`} className="block rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/60">
          {img}
        </a>
      ) : (
        img
      )}
    </figure>
  )
}

/** `stack`: one under the other on a phone, for desktop pictures that are unreadable at half its width. */
export function SideBySide({ before, after, stack = false, openFull = false, className = '' }: { before: ScreenShot; after: ScreenShot; stack?: boolean; openFull?: boolean; className?: string }) {
  return (
    <div className={`grid gap-2 ${stack ? 'grid-cols-1 sm:grid-cols-2' : 'grid-cols-2'} ${className}`}>
      <Shot shot={before} openFull={openFull} />
      <Shot shot={after} openFull={openFull} />
    </div>
  )
}
