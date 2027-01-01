'use client'

/**
 * The hero's one action (ADR 0150, note of 2027-01-01). While the free check
 * is on it is the check's address box. Otherwise it is a button to the install
 * box further down this page, so the first press of a new visitor always works.
 *
 * The static page carries the button; the box takes its place after the server
 * says the check is on (lib/check-offer.ts). Both fit the height this block
 * keeps (`.landing-hero-action`), so nothing under it moves.
 */
import { useCheckState } from '@/lib/check-offer'
import { landingCopy } from '@/lib/landing-copy-ja'
import { LandingCheckBox } from './LandingCheckBox'
import { useLandingLang } from './landing-lang'

export function LandingHeroAction() {
  const { LANDING_INSTALL_LEAD, LANDING_HERO_SETUP } = landingCopy(useLandingLang())
  return (
    <div className="landing-hero-action">
      {useCheckState() === 'on' ? (
        <LandingCheckBox />
      ) : (
        <>
          <a href="#install" className="landing-hero-action__button" data-mushi-cta={LANDING_HERO_SETUP.id} data-mushi-location="hero">
            {LANDING_INSTALL_LEAD}
          </a>
          <p className="landing-hero-action__note">{LANDING_HERO_SETUP.note}</p>
        </>
      )}
    </div>
  )
}
