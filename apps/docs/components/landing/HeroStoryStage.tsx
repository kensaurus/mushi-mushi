'use client'

/**
 * Plays the hero's picture once, when it is on screen (docs/MOTION.md: a move
 * tells something, then rests). The finished picture is the default: without
 * this script, with reduced motion, or printed, nothing is missing.
 *
 * From 1200px the picture is in the first screen and CSS plays it from the
 * first paint. Below that it sits under the facts, so it waits here until it
 * is scrolled to; if it is already in view when this runs, it stays finished
 * rather than vanish and start again.
 */
import { useEffect, useRef, type ReactNode } from 'react'

export function HeroStoryStage({ children }: { children: ReactNode }) {
  const root = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const el = root.current
    if (!el || typeof IntersectionObserver === 'undefined') return
    if (!window.matchMedia('(max-width: 1199.98px) and (prefers-reduced-motion: no-preference)').matches) return
    if (el.getBoundingClientRect().top < window.innerHeight) return
    el.dataset.play = 'wait'
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry?.isIntersecting) return
        el.dataset.play = 'once'
        observer.disconnect()
      },
      { threshold: 0.45 },
    )
    observer.observe(el)
    return () => {
      observer.disconnect()
      delete el.dataset.play
    }
  }, [])

  return (
    <div className="hero-story__stage" ref={root}>
      {children}
    </div>
  )
}
