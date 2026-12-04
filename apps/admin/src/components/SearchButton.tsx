/**
 * FILE: apps/admin/src/components/SearchButton.tsx
 * PURPOSE: Header trigger for the command palette. The visible word is
 *          "Search" at every width, and the accessible name contains that
 *          word (a name of "Open command palette" did not). The shortcut
 *          hint stays beside it from xl up.
 */

import { useEffect, useState } from 'react'
import { useCommandPalette } from '../lib/useCommandPalette'
import { Kbd } from './ui'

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
      aria-label="Search"
      // max-sm: 40 px tall on phones (28 px at 390 CSS px, live walk 2026-12-01).
      // Width follows the word "Search" so a fixed icon box does not clip it.
      className="inline-flex items-center justify-center gap-1.5 h-7 max-sm:h-10 max-sm:min-w-10 xl:min-w-36 rounded-sm border border-edge-subtle bg-surface-raised/50 px-2 text-xs text-fg-muted hover:text-fg hover:border-edge motion-safe:transition-opacity focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/60 shrink-0"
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
      <span>Search</span>
      <span className="hidden xl:flex items-center gap-0.5 text-2xs text-fg-muted" aria-hidden="true">
        <Kbd>{isMac ? '⌘' : 'Ctrl'}</Kbd>
        <Kbd>K</Kbd>
      </span>
    </button>
  )
}
