/**
 * Landing pricing strip — the three self-serve plans at a glance, then /pricing
 * for the estimator. Prices and limits come from PRICING_TIERS so this strip,
 * the pricing table and /cloud cannot disagree.
 *
 * Since 2026-12-09: the price as a big numeral, Free marked as the place to
 * start, and two bars per plan, diagnoses a month and apps, each as long as
 * its share of the largest plan shown (lib/landing-pricing.ts parses the
 * numbers out of PRICING_TIERS; a value that does not parse gets no bar).
 * Every number is also printed as text beside its bar; only the bar itself
 * is hidden from screen readers. Relative imports so
 * lib tests can render it.
 */
import type { CSSProperties } from 'react'
import Link from 'next/link'
import { LANDING_PRICING_STRIP } from '../../lib/landing-copy'
import { jaTierPrice, landingCopy, type LandingLang } from '../../lib/landing-copy-ja'
import { priceAmount, tierBars } from '../../lib/landing-pricing'
import { PRICING_TIERS, type PricingTierRow } from '../../lib/public-copy'

const tiers = LANDING_PRICING_STRIP.tierIds
  .map((id) => PRICING_TIERS.find((t) => t.id === id))
  .filter((t): t is PricingTierRow => t !== undefined)

const bars = tierBars(tiers)

function Bar({ label, value, share }: { label: string; value: string; share: number | null }) {
  return (
    <div className="landing-pricing__meter">
      <span className="landing-pricing__meter-label">{label}</span>
      <span className="landing-pricing__meter-value">{value}</span>
      {share !== null ? (
        <span className="landing-pricing__meter-track" aria-hidden="true">
          <span
            className="landing-pricing__meter-fill"
            style={{ '--share': `${Math.max(share * 100, 2)}%` } as CSSProperties}
          />
        </span>
      ) : null}
    </div>
  )
}

export function PricingStrip({ lang = 'en' }: { lang?: LandingLang } = {}) {
  const copy = landingCopy(lang).LANDING_PRICING_STRIP
  const ja = lang === 'ja'
  return (
    <section className="landing-pricing not-prose" aria-labelledby="landing-pricing-heading">
      <h2 id="landing-pricing-heading" className="landing-section-title">
        {copy.heading}
      </h2>
      <p className="landing-section-lead">{copy.lead}</p>
      <details className="landing-tap landing-pricing__count">
        <summary>{copy.countLabel}</summary>
        <p>{copy.count}</p>
      </details>
      <ul className="landing-pricing__tiers">
        {tiers.map((tier, i) => {
          const amount = priceAmount(tier.monthly)
          const perMonth = /\/\s*mo$/.test(tier.monthly)
          const bar = bars[i]
          const start = tier.id === 'free'
          const diagnoses = tier.diagnoses.replace(/\s*\/\s*mo$/, '')
          return (
            <li key={tier.id} className="landing-pricing__tier" data-start={start ? 'true' : undefined}>
              <span className="landing-pricing__name">
                {tier.name}
                {start ? <span className="landing-pricing__start">{copy.startHere}</span> : null}
              </span>
              <span className="landing-pricing__price">
                {amount ? (
                  <>
                    <span aria-hidden="true">
                      <span className="landing-pricing__amount">{amount}</span>
                      {perMonth ? <span className="landing-pricing__per"> {copy.perMonth}</span> : null}
                    </span>
                    <span className="sr-only">{ja ? jaTierPrice(tier.monthly) : tier.monthly}</span>
                  </>
                ) : (
                  <span className="landing-pricing__amount">{ja ? jaTierPrice(tier.monthly) : tier.monthly}</span>
                )}
              </span>
              <div className="landing-pricing__meters">
                <Bar label={copy.diagnosesLabel} value={diagnoses} share={bar?.diagnosesShare ?? null} />
                <Bar label={copy.appsLabel} value={tier.apps} share={bar?.appsShare ?? null} />
              </div>
            </li>
          )
        })}
      </ul>
      <p className="landing-pricing__note">{copy.priceNote}</p>
      <Link
        className="landing-hero-cta landing-hero-cta--secondary"
        href={copy.href}
        data-mushi-cta={copy.ctaId}
        data-mushi-location="pricing-strip"
      >
        {copy.cta}
      </Link>
    </section>
  )
}
