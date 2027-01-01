/**
 * The landing's diagnosis, right after the hero (ADR 0150): the sample of
 * /demo/diagnosis. First that it is a sample, then the report, the answer in
 * plain words and the text to paste. The part for programmers and the full text
 * open on a tap. The words come from the same files as that page
 * (data/sample-report.json, sample-fix-prompt.json), so the two never differ.
 */
import Link from 'next/link'
import prompts from '../../data/sample-fix-prompt.json'
import report from '../../data/sample-report.json'
import { landingCopy, type LandingLang } from '../../lib/landing-copy-ja'
import { CopyTextButton } from './CopyTextButton'

const d = report.stage2_analysis

export function SampleDiagnosisCard({ lang = 'en' }: { lang?: LandingLang } = {}) {
  const { LANDING_DIAGNOSIS: C, UI } = landingCopy(lang)
  const L = C.labels
  return (
    <figure className="landing-real-diagnosis landing-sample not-prose" aria-labelledby="landing-diagnosis-title" data-consent-waits="">
      <figcaption className="landing-real-diagnosis__provenance">{C.provenance}</figcaption>

      <div className="landing-real-diagnosis__report">
        <span className="landing-real-diagnosis__label">{L.report}</span>
        <blockquote className="landing-real-diagnosis__quote" lang="en">{report.description}</blockquote>
      </div>

      <div className="landing-real-diagnosis__read">
        <span className="landing-real-diagnosis__label">{L.diagnosis}</span>
        <p id="landing-diagnosis-title" className="landing-real-diagnosis__title" lang="en">
          {d.title}
        </p>
        <p className="landing-real-diagnosis__plain" lang="en">{d.summary}</p>
        {C.translation ? (
          <p className="landing-real-diagnosis__plain">
            <span className="landing-real-diagnosis__label">{L.translation}</span> {C.translation}
          </p>
        ) : null}

        <p className="landing-real-diagnosis__plain landing-real-diagnosis__fix">{C.fix}</p>
        <CopyTextButton text={prompts.fixPrompt} label={C.copyLabel} copiedLabel={UI.copied} ctaId="landing-copy-sample" location="sample-diagnosis" />
        <details className="landing-tap">
          <summary>{C.readLabel}</summary>
          <pre className="landing-tap__text" lang="en" tabIndex={0}>{prompts.fixPrompt}</pre>
        </details>
        <details className="landing-tap">
          <summary>{C.technicalLabel}</summary>
          <dl className="landing-real-diagnosis__fields">
            <dt>{L.severity}</dt>
            <dd lang="en">{d.severity}</dd>
            <dt>{L.evidence}</dt>
            <dd>{C.evidence}</dd>
            <dt>{L.cause}</dt>
            <dd lang="en">{d.rootCause}</dd>
            <dt>{L.fix}</dt>
            <dd lang="en">{d.suggestedFix}</dd>
          </dl>
          <Link
            className="landing-real-diagnosis__next"
            href="/demo/diagnosis"
            data-mushi-cta="landing-diagnosis-next"
            data-mushi-location="sample-diagnosis"
          >
            {C.nextLabel}
          </Link>
        </details>
        <p className="landing-real-diagnosis__caution">{C.caution}</p>
      </div>
    </figure>
  )
}
