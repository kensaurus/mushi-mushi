/**
 * Landing pricing strip — the three self-serve plans at a glance, then /pricing for the
 * estimator. Prices and limits come from PRICING_TIERS so this strip, the
 * pricing table and /cloud cannot disagree.
 */
import Link from 'next/link'
import { LANDING_PRICING_STRIP } from '@/lib/landing-copy'
import { jaTierPrice, jaTierQuota, landingCopy, type LandingLang } from '@/lib/landing-copy-ja'
import { PRICING_TIERS, type PricingTierRow } from '@/lib/public-copy'

const tiers = LANDING_PRICING_STRIP.tierIds
  .map((id) => PRICING_TIERS.find((t) => t.id === id))
  .filter((t): t is PricingTierRow => t !== undefined)

export function PricingStrip({ lang = 'en' }: { lang?: LandingLang } = {}) {
  const copy = landingCopy(lang).LANDING_PRICING_STRIP
  const ja = lang === 'ja'
  return (
    <section className="landing-pricing not-prose" aria-labelledby="landing-pricing-heading">
      <h2 id="landing-pricing-heading" className="landing-section-title">
        {copy.heading}
      </h2>
      <p className="landing-section-lead">{copy.lead}</p>
      <ul className="landing-pricing__tiers">
        {tiers.map((tier) => (
          <li key={tier.id} className="landing-pricing__tier">
            <span className="landing-pricing__name">{tier.name}</span>
            <span className="landing-pricing__price">{ja ? jaTierPrice(tier.monthly) : tier.monthly}</span>
            <span className="landing-pricing__quota">
              {ja ? jaTierQuota(tier.apps, tier.diagnoses) : `${tier.apps === '1' ? '1 app' : `${tier.apps} apps`} · ${tier.diagnoses} diagnoses`}
            </span>
          </li>
        ))}
      </ul>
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
