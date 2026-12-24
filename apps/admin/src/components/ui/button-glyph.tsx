/**
 * FILE: apps/admin/src/components/ui/button-glyph.tsx
 * PURPOSE: The icon of each button kind (lib/buttonKind.ts, ADR 0130), by name, so a call site
 *          writes `glyph="refresh"` and imports nothing.
 */
import type { ReactNode } from 'react'
import type { ButtonGlyph } from '../../lib/buttonKind'

/** 16×16 stroke paths, drawn like components/icons.tsx. */
const GLYPHS: Record<Exclude<ButtonGlyph, 'none'>, ReactNode> = {
  check: <path d="M3 8.5 6.5 12 13 4.5" />,
  wrench: <path d="M13.6 4.6a3.6 3.6 0 0 1-4.8 4.5L4.6 13.3a1.35 1.35 0 0 1-1.9-1.9l4.2-4.2a3.6 3.6 0 0 1 4.5-4.8L9.2 4.6l.4 1.8 1.8.4z" />,
  flag: <path d="M4 14.5v-13M4 2.5h8.5L10 5.75 12.5 9H4" />,
  play: <path d="M5 2.75v10.5L13 8z" fill="currentColor" />,
  pause: <path d="M5.5 3.5v9M10.5 3.5v9" />,
  plane: <path d="M14 2 7.2 8.8M14 2 9.8 14 7.2 8.8 2 6.2z" />,
  tray: <path d="M8 1.5v7M5 6l3 3 3-3M2 10v3.5h12V10" />,
  chevron: <path d="m6 3 5 5-5 5" />,
  external: <path d="M9.5 2.5h4v4M13.5 2.5 7.5 8.5M12 9v3.5a1 1 0 0 1-1 1H3.5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1H7" />,
  down: <path d="m3 6 5 5 5-5" />,
  bin: <path d="M2.5 4h11M6 4V2.25h4V4M4 4l.7 9.75h6.6L12 4M6.75 6.75v4.5M9.25 6.75v4.5" />,
  refresh: <path d="M13.5 6.5A5.75 5.75 0 0 0 3 5M2.5 9.5A5.75 5.75 0 0 0 13 11M3 2v3h3M13 14v-3h-3" />,
  copy: <path d="M5.5 5.5h8v8h-8zM3 10.5h-.5v-8h8V3" />,
  merge: <path d="M4 5.5v5M4 5.5c0 3 3 3.5 6.5 3.5M5.5 4a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0M5.5 12a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0M13.5 9a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0" />,
  download: <path d="M8 2v8M4.75 7 8 10.25 11.25 7M3 13.5h10" />,
  plus: <path d="M8 3v10M3 8h10" />,
  edit: <path d="m10.5 3 2.5 2.5L5.5 13 2.5 13.5 3 10.5z" />,
  stop: <path d="M4 4h8v8H4z" fill="currentColor" />,
  cross: <path d="m4 4 8 8M12 4l-8 8" />,
  undo: <path d="M5.5 3 2.5 6l3 3M2.5 6h7a4 4 0 0 1 0 8H6" />,
  pay: <path d="M1.75 3.5h12.5v9H1.75zM1.75 6.5h12.5M4.25 10h2.5" />,
  key: <path d="M8 5.25a3 3 0 1 1-6 0 3 3 0 0 1 6 0M7.25 7.25 13 13M10.5 10.5 12 9" />,
  power: <path d="M8 1.75v6M4.6 3.9a5.4 5.4 0 1 0 6.8 0" />,
  link: <path d="M6.75 9.25a2.75 2.75 0 0 0 4 0l2-2a2.75 2.75 0 0 0-4-4l-.75.75M9.25 6.75a2.75 2.75 0 0 0-4 0l-2 2a2.75 2.75 0 0 0 4 4l.75-.75" />,
}

export function ButtonGlyphIcon({ name, size }: { name: ButtonGlyph; size: number }) {
  if (name === 'none') return null
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {GLYPHS[name]}
    </svg>
  )
}
