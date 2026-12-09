/**
 * Landing "More than bug reports": three checks from /what-it-does that a
 * non-coder cares about. Since 2026-12-09 each one shows a small product
 * picture of what it finds (LandingFeatureMock) instead of an icon in a card,
 * then its name, the pain it answers and a plain tag saying what it needs.
 * Names, pains and tags come from FeatureTour's FEATURES and NEED_LABELS, so
 * the landing and the page cannot disagree. None of these is promised as
 * free: per ADR 0056 the landing promises as free only what a new project
 * gets with no keys (the report button, the diagnosis and the one-time check
 * in the hero).
 */
import Link from 'next/link'
import { FEATURES, NEED_LABELS as NEED_LABELS_EN } from '../FeatureTour'
import { LANDING_FEATURES_JA, type LandingLang } from '../../lib/landing-copy-ja'
import { LandingFeatureMock } from './LandingFeatureMock'

/** One of each kind of need: an account to connect, a paid key, your computer. */
/** @internal Exported for tests. */
export const LANDING_FEATURE_IDS = ['vulnerabilities', 'site-watch', 'first-user-test'] as const

export function LandingFeatures({ lang = 'en' }: { lang?: LandingLang } = {}) {
  const ja = lang === 'ja'
  const NEED_LABELS = ja ? LANDING_FEATURES_JA.needLabels : NEED_LABELS_EN
  const text = (f: (typeof FEATURES)[number]) => (ja ? (LANDING_FEATURES_JA.items[f.id] ?? f) : f)
  const shown = LANDING_FEATURE_IDS.map((id) => FEATURES.find((f) => f.id === id)).filter(
    (f): f is (typeof FEATURES)[number] => f !== undefined,
  )
  return (
    <section className="landing-pricing landing-features not-prose" aria-labelledby="landing-features-heading">
      <h2 id="landing-features-heading" className="landing-section-title">
        {ja ? LANDING_FEATURES_JA.heading : 'More than bug reports'}
      </h2>
      <p className="landing-section-lead">
        {ja
          ? LANDING_FEATURES_JA.lead
          : 'Most people who hit a bug just leave. These checks look for bugs before anyone reports them. Turn them on when you want them; each one says what it needs.'}
      </p>
      <ul className="landing-features__list">
        {shown.map((f) => (
          <li key={f.id} className="landing-features__item">
            <LandingFeatureMock id={f.id} lang={lang} />
            <h3 className="landing-features__name">
              <Link href={`/what-it-does#${f.id}`}>{text(f).name}</Link>
            </h3>
            <p className="landing-features__pain">{text(f).pain}</p>
            <span className="landing-features__need">{NEED_LABELS[f.kind]}</span>
          </li>
        ))}
      </ul>
      <p className="landing-features__more">
        <Link href="/what-it-does">
          {ja ? LANDING_FEATURES_JA.more : 'Everything else it does, and what each needs →'}
        </Link>
      </p>
    </section>
  )
}
