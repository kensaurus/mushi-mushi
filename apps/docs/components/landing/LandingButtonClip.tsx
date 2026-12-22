'use client'

/**
 * The bug button doing its one job on a phone, 15 seconds, no sound: the total
 * breaks, the user taps the button, writes one line, sends it. A made-up shop
 * with the real widget (scripts/docs-walkthroughs, `button-tap-en` and
 * `button-tap-ja`), and the caption says so. It ends when the report is sent:
 * what Mushi Mushi answers is the real diagnosis on the page, never a mock.
 *
 * It sits in the hero from 1024px and in "How it works" below that, so a phone
 * still meets the address box and then the diagnosis first (ADR 0150). The
 * hidden copy downloads nothing: its poster is a `<source media>` over a blank
 * pixel, and the video mounts only once the frame is on screen.
 *
 * Plays only while on screen, never by itself under reduced motion, and the
 * button pauses it (WCAG 2.2.2).
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import walkthroughs from '../../data/walkthroughs.generated.json'
import { publicAssetPath } from '../../lib/public-asset-path'
import { landingCopy } from '../../lib/landing-copy-ja'
import { useLandingLang } from './landing-lang'
import { BLANK_PIXEL } from './blank-pixel'
import { usePrefersReducedMotion } from './use-prefers-reduced-motion'

interface Clip {
  summary: string
  video: string
  poster: string
  width: number
  height: number
}

const CLIPS = walkthroughs as unknown as Record<string, Clip | undefined>

/** Where the clip shows, and the screen widths that download it. */
const PLACES = {
  hero: '(min-width: 1024px)',
  steps: '(max-width: 1023.98px)',
} as const

export function LandingButtonClip({ place }: { place: keyof typeof PLACES }) {
  const lang = useLandingLang()
  const { UI } = landingCopy(lang)
  const clip = CLIPS[`button-tap-${lang}`]
  const reduced = usePrefersReducedMotion()
  const frame = useRef<HTMLDivElement>(null)
  const video = useRef<HTMLVideoElement>(null)
  const [near, setNear] = useState(false)
  const [playing, setPlaying] = useState(false)
  /** What the reader last asked for; null until they press the button. */
  const asked = useRef<boolean | null>(null)

  const play = useCallback(() => {
    const v = video.current
    if (!v) return
    // React leaves `muted` out of server HTML, and only a muted video may start by itself.
    v.muted = true
    // Refused (data saver, low power): the poster stays and the button still works.
    v.play().catch(() => {})
  }, [])

  useEffect(() => {
    const el = frame.current
    if (!el || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry?.isIntersecting) {
          video.current?.pause()
          return
        }
        setNear(true)
        if (asked.current ?? !reduced) play()
      },
      { threshold: 0.35 },
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [play, reduced])

  // The first time on screen the video has only just mounted.
  useEffect(() => {
    if (near && (asked.current ?? !reduced)) play()
  }, [near, play, reduced])

  if (!clip) return null

  const toggle = () => {
    asked.current = !playing
    if (playing) video.current?.pause()
    else if (near) play()
    else setNear(true)
  }

  return (
    <figure className="landing-button-clip" data-place={place}>
      <div className="landing-button-clip__phone" ref={frame}>
        <picture>
          <source media={PLACES[place]} srcSet={publicAssetPath(clip.poster)} />
          <img src={BLANK_PIXEL} alt="" width={clip.width} height={clip.height} decoding="async" draggable={false} />
        </picture>
        {near ? (
          <video
            ref={video}
            src={publicAssetPath(clip.video)}
            width={clip.width}
            height={clip.height}
            aria-label={clip.summary}
            muted
            loop
            playsInline
            preload="metadata"
            onPlay={() => setPlaying(true)}
            onPause={() => setPlaying(false)}
          />
        ) : null}
        <button type="button" className="landing-button-clip__toggle" aria-label={playing ? UI.clipPause : UI.clipPlay} onClick={toggle}>
          <span aria-hidden="true" data-icon={playing ? 'pause' : 'play'} />
        </button>
      </div>
      <figcaption>{UI.clipCaption}</figcaption>
    </figure>
  )
}
