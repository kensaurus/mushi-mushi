/**
 * Landing "Who it's for" strip: the three groups from /who-its-for, one pain
 * each, linking to their section. Added on the owner's instruction of
 * 2026-10-29 (ADR 0052 amendment); the hero keeps its two actions (ADR 0056).
 */
import Link from 'next/link'
import { LANDING_AUDIENCE_JA, type LandingLang } from '@/lib/landing-copy-ja'

const GROUPS = [
  {
    id: 'you-build-apps-with-ai-mostly-on-your-own',
    who: 'You build apps with AI, mostly on your own',
    pain: 'A user says it’s broken, and you didn’t write the code by hand.',
  },
  {
    id: 'youre-a-developer-and-you-own-your-code',
    who: 'You’re a developer and you own your code',
    pain: 'Triage eats your mornings, and agent PRs need a careful read.',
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
    <section className="landing-pricing not-prose" aria-labelledby="landing-audience-heading">
      <h2 id="landing-audience-heading" className="landing-section-title">
        {ja ? J.heading : 'Who it’s for'}
      </h2>
      <ul className="m-0 grid list-none gap-3 p-0 sm:grid-cols-3">
        {GROUPS.map((g) => (
          <li key={g.id} className="landing-diagnosis-card">
            <span className="landing-diagnosis-name">{ja ? J.groups[g.id].who : g.who}</span>
            <span className="landing-diagnosis-role">{ja ? J.groups[g.id].pain : g.pain}</span>
            <Link href={`/who-its-for#${g.id}`} className="text-sm font-medium text-mushi-vermillion hover:underline">
              {ja ? J.more : 'What it does for you →'}
            </Link>
          </li>
        ))}
      </ul>
      <p className="landing-section-lead">
        {ja ? J.situationsLead : 'Your situation:'}{' '}
        {SITUATIONS.map((s, i) => (
          <span key={s.href}>
            {i > 0 ? ' · ' : null}
            <Link href={s.href} className="text-mushi-vermillion hover:underline">
              {ja ? J.situations[s.href] : s.label}
            </Link>
          </span>
        ))}
      </p>
    </section>
  )
}
