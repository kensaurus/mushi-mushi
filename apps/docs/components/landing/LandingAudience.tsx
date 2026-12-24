/**
 * Landing "Who it's for" strip: the three groups from /who-its-for, one pain
 * each, linking to their section. Added on the owner's instruction of
 * 2026-10-29 (ADR 0052 amendment); the hero keeps its two actions (ADR 0056).
 * Since 2026-12-09 a typographic list, not cards: who (display type) → the
 * pain in one line → the link, one row each, hairlines between.
 */
import Link from 'next/link'
import { LANDING_AUDIENCE_JA, type LandingLang } from '../../lib/landing-copy-ja'

const GROUPS = [
  {
    id: 'you-build-apps-with-ai-mostly-on-your-own',
    who: 'You build apps with AI, mostly on your own',
    pain: 'A user says it’s broken, and you didn’t write the code by hand.',
  },
  {
    id: 'youre-a-developer-and-you-own-your-code',
    who: 'You’re a developer and you own your code',
    pain: 'Sorting bug reports takes your morning, and every pull request from an agent needs a careful read.',
  },
  {
    id: 'you-run-a-team-or-a-company',
    who: 'You run a team or a company',
    pain: 'Bug reports are scattered across Slack, support, reviews and Sentry.',
  },
] as const

/** Persona pages for the situations a non-technical visitor names first (audit 2026-11-11). */
const SITUATIONS = [
  { label: 'built with Lovable or Bolt', href: '/use-cases/no-code-founder' },
  { label: 'apps for clients', href: '/use-cases/agency-client-apps' },
  { label: 'a phone app', href: '/use-cases/mobile-app' },
] as const

export function LandingAudience({ lang = 'en' }: { lang?: LandingLang } = {}) {
  const ja = lang === 'ja'
  const J = LANDING_AUDIENCE_JA
  return (
    <section className="landing-pricing landing-audience not-prose" aria-labelledby="landing-audience-heading">
      <h2 id="landing-audience-heading" className="landing-section-title">
        {ja ? J.heading : 'Who it’s for'}
      </h2>
      <ol className="landing-audience__list">
        {GROUPS.map((g, i) => (
          <li key={g.id} className="landing-audience__row">
            <span className="landing-audience__num" aria-hidden="true">
              {String(i + 1).padStart(2, '0')}
            </span>
            <h3 className="landing-audience__who">{ja ? J.groups[g.id].who : g.who}</h3>
            <p className="landing-audience__pain">{ja ? J.groups[g.id].pain : g.pain}</p>
            <Link href={`/who-its-for#${g.id}`} className="landing-audience__link">
              {ja ? J.more : 'What it does for you →'}
            </Link>
          </li>
        ))}
      </ol>
      <p className="landing-section-lead landing-audience__situations">
        {ja ? J.situationsLead : 'Your situation:'}{' '}
        {SITUATIONS.map((s, i) => (
          <span key={s.href}>
            {i > 0 ? ' · ' : null}
            <Link href={s.href}>
              {ja ? J.situations[s.href] : s.label}
            </Link>
          </span>
        ))}
      </p>
    </section>
  )
}
