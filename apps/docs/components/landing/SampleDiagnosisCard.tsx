/**
 * The landing's diagnosis, right after the hero (ADR 0150): the sample of
 * /demo/diagnosis, cut to what a person who does not program reads first. The
 * words come from the same file as that page (data/sample-report.json), so the
 * two never differ. We wrote both the report and the diagnosis, and the line
 * under the card says so every time it renders.
 */
import Link from 'next/link'
import report from '../../data/sample-report.json'
import { landingCopy, type LandingLang } from '../../lib/landing-copy-ja'

const d = report.stage2_analysis

export function SampleDiagnosisCard({ lang = 'en' }: { lang?: LandingLang } = {}) {
  const { LANDING_DIAGNOSIS: C } = landingCopy(lang)
  const L = C.labels
  return (
    <figure className="landing-real-diagnosis not-prose" aria-labelledby="landing-diagnosis-title">
      <div className="landing-real-diagnosis__report">
        <span className="landing-real-diagnosis__label">{L.report}</span>
        <blockquote className="landing-real-diagnosis__quote" lang="en">{report.description}</blockquote>
      </div>

      <div className="landing-real-diagnosis__read">
        <span className="landing-real-diagnosis__label">{L.diagnosis}</span>
        <p id="landing-diagnosis-title" className="landing-real-diagnosis__title" lang="en">
          {d.title}
        </p>
        <ul className="landing-real-diagnosis__chips" aria-label={L.classification}>
          <li>
            {L.severity} <strong lang="en">{d.severity}</strong>
          </li>
          <li>
            {L.evidence} <strong>{C.evidence}</strong>
          </li>
        </ul>
        <dl className="landing-real-diagnosis__fields">
          <dt>{L.cause}</dt>
          <dd lang="en">{d.summary}</dd>
          {C.translation ? (
            <>
              <dt>{L.translation}</dt>
              <dd>{C.translation}</dd>
            </>
          ) : null}
          <dt>{L.fix}</dt>
          <dd>{C.fix}</dd>
        </dl>
        <Link
          className="landing-real-diagnosis__next"
          href="/demo/diagnosis"
          data-mushi-cta="landing-diagnosis-next"
          data-mushi-location="sample-diagnosis"
        >
          {C.nextLabel}
        </Link>
      </div>

      <figcaption className="landing-real-diagnosis__provenance">{C.provenance}</figcaption>
    </figure>
  )
}
