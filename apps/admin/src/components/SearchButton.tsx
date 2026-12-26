/**
 * FILE: apps/admin/src/components/SearchButton.tsx
 * PURPOSE: Compact header trigger for the command palette. The visible
 *          word is "Search" (from xl, where the header has room) and the
 *          accessible name is the same word, so a voice command for the
 *          label on screen hits this button. Cmd/Ctrl+K stays beside it.
 *
 *          The name carries the keycaps too: from xl the button shows
 *          "Search Ctrl K", and a name of "Search" alone failed axe's
 *          label-content-name-mismatch (serious) on every page (Screens
 *          check 2026-12-11, r8: /connect, /ci, /credits, /lessons).
 */

import { useEffect, useState } from 'react'
import { useCommandPalette } from '../lib/useCommandPalette'
import { Kbd } from './ui'
import { searchButtonLabel } from '../lib/searchButtonLabel'

function detectIsMac(): boolean {
  if (typeof navigator === 'undefined') return false
  const platform = (navigator.platform || '').toLowerCase()
  const ua = (navigator.userAgent || '').toLowerCase()
  return platform.includes('mac') || ua.includes('mac os')
}

export function SearchButton() {
  const { open } = useCommandPalette()
  // Detected inside an effect so SSR/hydration produces a stable first
  // render regardless of platform.
  const [isMac, setIsMac] = useState(false)
  useEffect(() => {
    setIsMac(detectIsMac())
  }, [])

  return (
    <button
      type="button"
      onClick={open}
      aria-label={searchButtonLabel(isMac)}
      aria-keyshortcuts="Control+K Meta+K"
      // max-sm: 40 px on phones (28 px at 390 CSS px, live walk 2026-12-01). No box (owner 2026-12-06):
      // a borderless trigger like the rest of the header; the keycaps say it is search.
      className="inline-flex items-center justify-center gap-1.5 h-7 w-8 max-sm:h-10 max-sm:w-10 2xl:w-auto 2xl:min-w-36 2xl:justify-start rounded-sm px-0 2xl:px-2 text-xs text-fg-muted hover:bg-surface-overlay hover:text-fg motion-safe:transition-opacity focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/60 shrink-0"
    >
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        className="h-3.5 w-3.5 text-fg-faint"
        aria-hidden="true"
      >
        <circle cx="11" cy="11" r="7" />
        <path d="m20 20-3-3" strokeLinecap="round" />
      </svg>
      {/* The spaces are for axe: it joins side-by-side spans and kbds with none ("SearchCtrlK"), and
          the name "Search (Ctrl K)" does not hold that (live check of 0.1.835). Flex ignores them. */}
      <span className="hidden 2xl:inline">Search</span>{' '}
      <span className="hidden 2xl:flex items-center gap-0.5 text-2xs text-fg-muted">
        <Kbd>{isMac ? '⌘' : 'Ctrl'}</Kbd>{' '}
        <Kbd>K</Kbd>
      </span>
    </button>
  )
}
