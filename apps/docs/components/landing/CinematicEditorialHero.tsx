/**
 * Landing hero (ADR 0056, 0150): H1, the plain subline, then exactly one
 * action: the free check's address box (no sign-up, nothing to install), with
 * a facts row under it. Beside them one picture of one bug, from the tap to
 * its cause (LandingHeroVisual). A diagnosis follows the hero, and the second
 * action, the install box, follows that (LandingInstall).
 *
 * The words are there at the first paint: until 2026-12-25 they started at
 * opacity 0 and waited for the script. Only the picture moves, once.
 */
import type { ReactNode } from 'react'
import { landingCopy, type LandingLang } from '../../lib/landing-copy-ja'
import { LandingLangProvider } from './landing-lang'
import { LandingCheckBox } from './LandingCheckBox'
import { LandingHeroVisual } from './LandingHeroVisual'

interface CinematicEditorialHeroProps {
  eyebrow?: string
  title: ReactNode
  lead?: ReactNode
  /** The page language (/ is en, /ja is ja). The check box reads it from context. */
  lang?: LandingLang
}

export function CinematicEditorialHero({ eyebrow, title, lead, lang = 'en' }: CinematicEditorialHeroProps) {
  const { LANDING_HERO, UI } = landingCopy(lang)
  return (
    <LandingLangProvider lang={lang}>
      {/* React moves this into <head>. The header is drawn before the browser has read this
          far, so its landing look (landing.css, globals.css) hangs on a mark that comes first. */}
      <meta name="mushi-landing" content="" />
      <header className="docs-editorial-hero landing-cinematic-hero not-prose">
        <div className="landing-cinematic-hero__content">
          {eyebrow ? (
            <p className="docs-editorial-hero__eyebrow">
              <span className="docs-editorial-hero__stamp landing-hanko" aria-hidden="true" />
              {eyebrow}
            </p>
          ) : null}
          <h1 className="docs-editorial-hero__title">{title}</h1>
          {lead ? <p className="docs-editorial-hero__lead">{lead}</p> : null}
          {/* Primary action (ADR 0056): value before trust. */}
          <LandingCheckBox />
          <ul className="landing-hero-facts" aria-label={UI.factsLabel}>
            {LANDING_HERO.facts.map((fact) => (
              <li key={fact}>{fact}</li>
            ))}
          </ul>
        </div>

        <LandingHeroVisual lang={lang} />
      </header>
    </LandingLangProvider>
  )
}
