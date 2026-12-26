/**
 * "How it works" — four steps, each saying what you do and what Mushi Mushi
 * does (ADR 0056), then a link to the sample diagnosis that shows them on one
 * bug. The bug's way (BugWay) runs through the steps; beside them, at every
 * width, the film of the real button. The words are simply there: revealed by a
 * script, they stayed invisible for a visitor who jumped into the section. The full six-stage loop (<LoopPipeline />)
 * lives on /concepts/closed-loop.
 */
import Link from 'next/link'
import { landingCopy, type LandingLang } from '@/lib/landing-copy-ja'
import { BugWay } from './BugWay'
import { LandingButtonClip } from './LandingButtonClip'
import { LandingLangProvider } from './landing-lang'

export function DiagnosisScrollStage({ lang = 'en' }: { lang?: LandingLang } = {}) {
  const { LANDING_HOW_IT_WORKS, LANDING_HOW_STEPS, LANDING_SAMPLE_LINK } = landingCopy(lang)

  return (
    <section className="landing-diagnosis not-prose" aria-labelledby="landing-diagnosis-heading">
      <h2 id="landing-diagnosis-heading" className="landing-section-title">
        {LANDING_HOW_IT_WORKS.heading}
      </h2>

      <div className="landing-diagnosis-with-film">
        <LandingLangProvider lang={lang}>
          <LandingButtonClip />
        </LandingLangProvider>

        <div className="landing-how">
          <BugWay />
          <ol className="landing-how__steps">
            {LANDING_HOW_STEPS.map((step, i) => (
              <li key={step.name} className="landing-how__step">
                <span className="landing-how__number">
                  <span className="sr-only">{step.step}</span>
                  <span aria-hidden="true">{i + 1}</span>
                </span>
                <h3 className="landing-diagnosis-name">{step.name}</h3>
                <p className="landing-diagnosis-role">
                  <strong>{LANDING_HOW_IT_WORKS.youLabel}</strong> {step.you}
                </p>
                <p className="landing-diagnosis-role">
                  <strong>{LANDING_HOW_IT_WORKS.mushiLabel}</strong> {step.role}
                </p>
              </li>
            ))}
          </ol>
        </div>
      </div>

      <p className="landing-section-lead">{LANDING_HOW_IT_WORKS.stayInCharge}</p>

      <p className="landing-section-lead landing-diagnosis-sample">
        {LANDING_HOW_IT_WORKS.sampleLead}{' '}
        <Link href={LANDING_SAMPLE_LINK.href} data-mushi-cta="landing-how-sample" data-mushi-location="how-it-works">
          {LANDING_SAMPLE_LINK.label} →
        </Link>
      </p>
    </section>
  )
}
