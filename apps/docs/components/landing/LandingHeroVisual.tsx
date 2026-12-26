/**
 * The hero's picture: one bug, from the tap to its cause (award round,
 * 2026-12-25). Somebody taps the button on a made-up shop whose total says
 * $NaN, the bug walks along the line, Field Kenji looks at it through his
 * magnifier, and the specimen label says what comes back. It names no cause:
 * one we wrote ourselves would pass for an answer the product gave.
 *
 * - One drawing, two compositions, both in landing.css (`.hero-story`): side
 *   by side from 1200px, stacked below that. All sizes are in `em`, and 1em is
 *   a share of the picture's own width, so it scales as a drawing does.
 * - The line stands still and the bug moves (docs/MOTION.md allows transform
 *   and opacity only). It plays once and rests; HeroStoryStage says when.
 * - The button is the widget's own tag (packages/web/src/styles.ts): white,
 *   a thin edge, a black foot, a small dot. Its words are the film's words.
 * - No link and no button in here: the hero keeps its one action (ADR 0056).
 *   To a screen reader it is one picture with one sentence.
 * - The phone is HTML, not a film: words stay sharp, and Japanese is Japanese.
 *   The film of the real button plays in "How it works" (LandingButtonClip).
 */
import { landingCopy, type LandingLang } from '../../lib/landing-copy-ja'
import { HeroStoryStage } from './HeroStoryStage'
import { LandingBug } from './LandingBug'
import magnify from '../../assets/mascot/mascot-magnify.webp'

export function LandingHeroVisual({ lang = 'en' }: { lang?: LandingLang } = {}) {
  const { LANDING_HERO_STORY: S } = landingCopy(lang)
  return (
    <figure className="hero-story">
      <HeroStoryStage>
        <div role="img" aria-label={S.summary} className="hero-story__picture">
          <div className="hero-story__phone">
            <div className="hero-story__screen">
              <p className="hero-story__shop">
                Plant<b>Shop</b>
              </p>
              <p className="hero-story__cart">{S.shop.cart}</p>
              <p className="hero-story__row">
                <span>{S.shop.first}</span>
                <span className="hero-story__count">
                  <i>−</i>2<i>+</i>
                </span>
              </p>
              <p className="hero-story__row">
                <span>{S.shop.second}</span>
                <span>$12.00</span>
              </p>
              <p className="hero-story__total">
                <span>{S.shop.total}</span>
                <span className="hero-story__nan">$NaN</span>
              </p>
              <p className="hero-story__checkout">{S.shop.checkout}</p>
            </div>
            <span className="hero-story__report">{S.shop.report}</span>
          </div>

          <div className="hero-story__kenji">
            {/* Wide screens load it early: it is their largest picture, and it comes about two seconds
                sooner for about 0.15 s of first text. On a phone it is under the words, so not there.
                fetchPriority="low" on the image stops React's own early load, which knows no width. */}
            <link rel="preload" as="image" type="image/webp" href={magnify.src} media="(min-width: 1200px)" fetchPriority="high" />
            <img src={magnify.src} alt="" width={600} height={600} decoding="async" fetchPriority="low" draggable={false} />
          </div>

          {/* The bug's way, once per composition; landing.css shows one. A dot
              is a station; the last one, filled red, sits on the label. */}
          <svg className="hero-story__way" data-form="wide" viewBox="0 0 740 580" aria-hidden="true">
            <path d="M246 475 H254 Q270 475 270 459 V278 Q270 262 286 262 H483" />
            <path d="M500 289 V355" />
            <circle cx="302" cy="262" r="8" />
          </svg>
          <svg className="hero-story__way" data-form="tall" viewBox="0 0 342 470" aria-hidden="true">
            <path d="M130 203 V240 Q130 252 142 252 H190" />
            <path d="M210 272 V332" />
            <circle cx="130" cy="226" r="5" />
          </svg>

          <p className="hero-story__said">
            <small>{S.received}</small>
            <q>{S.said}</q>
          </p>

          <span className="hero-story__bug">
            <LandingBug />
          </span>

          <div className="hero-story__label">
            <small>{S.backLabel}</small>
            <b>{S.back}</b>
            <p>{S.backMore}</p>
          </div>
        </div>
      </HeroStoryStage>
      <figcaption>{S.caption}</figcaption>
    </figure>
  )
}
