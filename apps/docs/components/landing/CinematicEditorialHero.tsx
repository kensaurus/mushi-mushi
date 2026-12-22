'use client'

/**
 * Cinematic landing hero (ADR 0056, 0150) — H1, the plain subline, then exactly
 * one action: the free check's address box (no sign-up, nothing to install),
 * with a facts row under it. A diagnosis follows the hero, and the second
 * action, the install box, follows that (LandingInstall). Motion stamp / line
 * stagger. No scroll timelines (docs/MOTION.md).
 *
 * 2026-12-09: the three.js ink canvas (InkMothCanvas) and its radial-gradient
 * poster are gone; they painted grey and pink blobs under the hero visual that
 * read as a rendering fault.
 */
import type { ReactNode } from 'react'
import { motion } from 'motion/react'
import { landingCopy, type LandingLang } from '@/lib/landing-copy-ja'
import { LandingLangProvider } from './landing-lang'
import { LandingCheckBox } from './LandingCheckBox'
import { usePrefersReducedMotion } from './use-prefers-reduced-motion'
import { landingStampVariants } from './landing-stagger'
import { LandingHeroVisual } from './LandingHeroVisual'

interface CinematicEditorialHeroProps {
  eyebrow?: string
  title: ReactNode
  lead?: ReactNode
  /** The page language (/ is en, /ja is ja). The hero's children read it from context. */
  lang?: LandingLang
}

const STAMP_EASE = [0.22, 1, 0.36, 1] as const

export function CinematicEditorialHero({
  eyebrow,
  title,
  lead,
  lang = 'en',
}: CinematicEditorialHeroProps) {
  const { LANDING_HERO, UI } = landingCopy(lang)
  const reducedMotion = usePrefersReducedMotion()
  // Was `reducedMotion || useReducedMotion()`. Motion's hook reads matchMedia
  // during render, so it disagrees with the server on the hydration pass; the
  // OR masked that here but left the hazard one edit away from mattering.
  const skipEnter = reducedMotion

  return (
    <LandingLangProvider lang={lang}>
    <header className="docs-editorial-hero landing-cinematic-hero not-prose">
      {/* Desktop only: the real-bug clip's poster (play on click) with Field
          Kenji peering at it through his magnifier. Phones download none of
          it and stay address-box-first (LandingHeroVisual). */}
      <LandingHeroVisual />

      <div className="landing-cinematic-hero__content">
        {eyebrow ? (
          <p className="docs-editorial-hero__eyebrow">
            {skipEnter ? (
              <span className="docs-editorial-hero__stamp landing-hanko" aria-hidden="true" />
            ) : (
              <motion.span
                className="docs-editorial-hero__stamp landing-hanko"
                aria-hidden="true"
                variants={landingStampVariants}
                initial="hidden"
                animate="visible"
              />
            )}
            {eyebrow}
          </p>
        ) : null}
        {skipEnter ? (
          <h1 className="docs-editorial-hero__title">{title}</h1>
        ) : (
          <motion.h1
            className="docs-editorial-hero__title"
            initial={{ opacity: 0, y: 18 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.55, ease: STAMP_EASE, delay: 0.08 }}
          >
            {title}
          </motion.h1>
        )}
        {lead ? (
          skipEnter ? (
            <p className="docs-editorial-hero__lead">{lead}</p>
          ) : (
            <motion.p
              className="docs-editorial-hero__lead"
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.45, ease: STAMP_EASE, delay: 0.2 }}
            >
              {lead}
            </motion.p>
          )
        ) : null}
        {/* Primary action (ADR 0056): value before trust. */}
        <LandingCheckBox />
        <ul className="landing-hero-facts" aria-label={UI.factsLabel}>
          {LANDING_HERO.facts.map((fact) => (
            <li key={fact}>{fact}</li>
          ))}
        </ul>
      </div>
    </header>
    </LandingLangProvider>
  )
}
