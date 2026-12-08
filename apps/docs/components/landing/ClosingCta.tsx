'use client'

/**
 * Closing CTA — the solo signup and the community line (no scroll hijack).
 * Team and enterprise setup is operator material and never leads (ADR 0052).
 */
import Link from 'next/link'
import { motion } from 'motion/react'
import { landingCopy, type LandingLang } from '@/lib/landing-copy-ja'
import {
  LandingStagger,
  LandingStaggerItem,
  landingStampVariants,
} from './landing-stagger'
import { usePrefersReducedMotion } from './use-prefers-reduced-motion'

export function ClosingCta({ lang = 'en' }: { lang?: LandingLang } = {}) {
  const { LANDING_COMMUNITY, LANDING_OPERATOR } = landingCopy(lang)
  const reduced = usePrefersReducedMotion()

  return (
    <LandingStagger
      as="section"
      className="landing-closing not-prose"
      rootProps={{ 'aria-labelledby': 'landing-closing-heading' }}
    >
      {reduced ? (
        <span className="landing-closing-stamp" aria-hidden="true">
          虫
        </span>
      ) : (
        <motion.span
          className="landing-closing-stamp"
          aria-hidden="true"
          variants={landingStampVariants}
        >
          虫
        </motion.span>
      )}
      <div className="landing-closing__copy">
        <LandingStaggerItem>
          <h2 id="landing-closing-heading" className="landing-section-title">
            {LANDING_OPERATOR.question}
          </h2>
        </LandingStaggerItem>
        <LandingStaggerItem>
          <p className="landing-closing-cta">
            {/* Console signup is another app — plain <a>, same tab, tracked. */}
            {LANDING_OPERATOR.soloHref.startsWith('http') ? (
              <a
                className="landing-closing-link"
                href={LANDING_OPERATOR.soloHref}
                data-mushi-cta={LANDING_OPERATOR.soloCtaId}
                data-mushi-location="closing"
              >
                {LANDING_OPERATOR.soloCta}
              </a>
            ) : (
              <Link
                className="landing-closing-link"
                href={LANDING_OPERATOR.soloHref}
                data-mushi-cta={LANDING_OPERATOR.soloCtaId}
                data-mushi-location="closing"
              >
                {LANDING_OPERATOR.soloCta}
              </Link>
            )}
          </p>
        </LandingStaggerItem>
        <LandingStaggerItem>
          <p className="landing-section-lead landing-closing-team">
            {LANDING_COMMUNITY.lead}{' '}
            <a
              href={LANDING_COMMUNITY.href}
              target="_blank"
              rel="noopener noreferrer"
              data-mushi-cta="landing-discussions"
              data-mushi-location="closing"
            >
              {LANDING_COMMUNITY.label}
            </a>
          </p>
        </LandingStaggerItem>
      </div>
    </LandingStagger>
  )
}
