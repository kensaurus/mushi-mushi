'use client'

/**
 * Once-in-view row stagger for the Sentry comparison table (no scroll scrub).
 */
import { useEffect, useRef, type ReactNode } from 'react'
import { animate, stagger, useReducedMotion } from 'motion/react'

interface ComparisonScrubProps {
  children: ReactNode
}

export function ComparisonScrub({ children }: ComparisonScrubProps) {
  const reducedMotion = useReducedMotion()
  const rootRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (reducedMotion || !rootRef.current) return

    const root = rootRef.current
    const rows = root.querySelectorAll<HTMLElement>(
      'tbody tr, .docs-comparison-row, table tr',
    )
    if (!rows.length) return

    // Only stage rows that are still below the fold. The observer alone missed
    // a jump straight past the table (anchor link, scroll restoration, a fast
    // wheel): isIntersecting never flipped, so the rows stayed dimmed to 0.2,
    // about 1.3:1 contrast. The scroll check reveals them once the table's top
    // has come into the viewport by any route.
    if (root.getBoundingClientRect().top <= window.innerHeight) return

    for (const row of rows) {
      row.style.opacity = '0.2'
      row.style.transform = 'translateX(-8px)'
    }

    let revealed = false
    const reveal = () => {
      if (revealed) return
      revealed = true
      io.disconnect()
      window.removeEventListener('scroll', onScroll)
      animate(
        rows,
        { opacity: 1, x: 0 },
        {
          duration: 0.4,
          ease: [0.22, 1, 0.36, 1],
          delay: stagger(0.06),
        },
      )
    }
    const onScroll = () => {
      if (root.getBoundingClientRect().top < window.innerHeight * 0.8) reveal()
    }

    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) reveal()
      },
      { rootMargin: '0px 0px -20% 0px', threshold: 0.1 },
    )
    io.observe(root)
    window.addEventListener('scroll', onScroll, { passive: true })

    return () => {
      io.disconnect()
      window.removeEventListener('scroll', onScroll)
      for (const row of rows) {
        row.style.opacity = ''
        row.style.transform = ''
      }
    }
  }, [reducedMotion])

  return (
    <div ref={rootRef} className="landing-comparison-scrub">
      {children}
    </div>
  )
}
