/**
 * Closing CTA — the solo signup and the community line, in plain HTML: nothing waits for a script.
 * Team and enterprise setup is operator material and never leads (ADR 0052).
 */
import Link from 'next/link'
import { landingCopy, type LandingLang } from '@/lib/landing-copy-ja'
import { PageWay } from './PageWay'

export function ClosingCta({ lang = 'en' }: { lang?: LandingLang } = {}) {
  const { LANDING_COMMUNITY, LANDING_OPERATOR } = landingCopy(lang)

  return (
    <section className="landing-closing not-prose" aria-labelledby="landing-closing-heading">
      {/* The page's line ends here, level again, in the seal. */}
      <PageWay part="home" />
      <div className="landing-closing__copy">
        <h2 id="landing-closing-heading" className="landing-section-title">
          {LANDING_OPERATOR.question}
        </h2>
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
      </div>
    </section>
  )
}
