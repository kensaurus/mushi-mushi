/**
 * The hero's right half on a desktop: a phone where a user reports a bug with
 * the button (LandingButtonClip), with the guide beside it. Until 2026-12-22
 * it was the poster of the two-minute console video, which still plays under
 * "See it work, on a real bug".
 *
 * - The guide slot (`HERO_GUIDES`) holds Field Kenji with his magnifier,
 *   peering at the screen, and takes a second character later: with two
 *   entries, globals.css (`[data-guides="2"]`) sets them side by side.
 * - Below 1024px none of it renders a pixel: the poster and the figures are
 *   `<source media>` with a blank-pixel fallback, and the block is
 *   display: none, so a phone downloads nothing and stays address-box-first.
 */
import { BLANK_PIXEL } from './blank-pixel'
import { LandingButtonClip } from './LandingButtonClip'
import magnify from '../../assets/mascot/mascot-magnify.webp'
import magnifySm from '../../assets/mascot/mascot-magnify-sm.webp'

const DESKTOP = '(min-width: 1024px)'

interface HeroGuide {
  id: string
  /** 600 px and 300 px renders, square, feet on one baseline (docs/mascot/README.md). */
  full: string
  small: string
}

/** Left to right. Each pose shows the job; a second character joins here. */
const HERO_GUIDES: readonly HeroGuide[] = [{ id: 'kenji', full: magnify.src, small: magnifySm.src }]

export function LandingHeroVisual() {
  return (
    <div className="landing-hero-visual">
      <LandingButtonClip place="hero" />

      <div className="landing-hero-guide" data-guides={HERO_GUIDES.length} aria-hidden="true">
        {HERO_GUIDES.map((guide) => (
          <picture key={guide.id} className="landing-hero-guide__figure" data-guide={guide.id}>
            <source
              media={DESKTOP}
              srcSet={`${guide.small} 300w, ${guide.full} 600w`}
              sizes={HERO_GUIDES.length > 1 ? '9rem' : '14rem'}
            />
            <img src={BLANK_PIXEL} alt="" width={224} height={224} decoding="async" draggable={false} />
          </picture>
        ))}
      </div>
    </div>
  )
}
