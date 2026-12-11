/**
 * FILE: apps/admin/src/components/ui/strip-scroll.tsx
 * PURPOSE: The frame every tab strip that can overflow sits in (walk r9 #47 + NEW 8). While more
 *          tabs sit past an edge, a small arrow sits over that edge's fade and scrolls the strip a
 *          page when pressed. At 390 px the fade alone read as a word cut off ("Progres",
 *          "Settin", "User activit"). The arrow is pointer-only (aria-hidden, out of the tab
 *          order): keyboard and screen-reader users move through the tabs themselves, and the
 *          chosen tab is scrolled into view (lib/useEdgeFade `selected`).
 *
 *          Dense by design (console-dense-not-bloated): no box, no fill of its own, the arrow is
 *          as wide as the fade (2rem) and as tall as the strip.
 */

import type { ReactNode } from 'react'
import type { EdgeFade } from '../../lib/useEdgeFade'

function StripArrow({ side, onPage }: { side: 'left' | 'right'; onPage: (dir: -1 | 1) => void }) {
  return (
    <button
      type="button"
      tabIndex={-1}
      aria-hidden="true"
      data-strip-arrow={side}
      onClick={() => onPage(side === 'right' ? 1 : -1)}
      className={`absolute inset-y-0 ${side === 'right' ? 'right-0' : 'left-0'} z-1 flex w-8 cursor-pointer items-center ${side === 'right' ? 'justify-end' : 'justify-start'} text-fg-secondary hover:text-fg`}
    >
      <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d={side === 'right' ? 'M6 3l5 5-5 5' : 'M10 3l-5 5 5 5'} />
      </svg>
    </button>
  )
}

/**
 * Wraps one scrolling strip (the element `fade.ref` points at) and draws the edge arrows.
 * Layout classes a caller would put on the strip (`self-start`, `w-full`) go on `className`.
 */
export function StripScrollFrame<T extends HTMLElement>({
  fade,
  className = '',
  children,
}: {
  fade: EdgeFade<T>
  className?: string
  children: ReactNode
}) {
  return (
    <div className={`relative min-w-0 max-w-full ${className}`} data-strip-frame>
      {children}
      {fade.less && <StripArrow side="left" onPage={fade.page} />}
      {fade.more && <StripArrow side="right" onPage={fade.page} />}
    </div>
  )
}
