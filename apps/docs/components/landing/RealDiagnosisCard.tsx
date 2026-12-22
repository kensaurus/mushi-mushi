/**
 * One real diagnosis, laid out like the report drawer: what the user wrote,
 * then the plain-English read. Copy and provenance live in
 * LANDING_REAL_DIAGNOSIS (lib/landing-copy.ts) — the provenance line is part
 * of the claim, so it renders every time the card does. The report and the
 * model's answer stay in English on both pages; `lang` sets the words around them.
 */
import Link from 'next/link'
import { landingCopy, type LandingLang } from '../../lib/landing-copy-ja'

export function RealDiagnosisCard({ lang = 'en' }: { lang?: LandingLang } = {}) {
  const { LANDING_REAL_DIAGNOSIS: D } = landingCopy(lang)
  const L = D.labels
  return (
    <figure className="landing-real-diagnosis not-prose" aria-labelledby="landing-real-diagnosis-title">
      <div className="landing-real-diagnosis__report">
        <span className="landing-real-diagnosis__label">{L.report}</span>
        <blockquote className="landing-real-diagnosis__quote" lang="en">{D.report}</blockquote>
      </div>

      <div className="landing-real-diagnosis__read">
        <span className="landing-real-diagnosis__label">{L.diagnosis}</span>
        <p id="landing-real-diagnosis-title" className="landing-real-diagnosis__title" lang="en">
          {D.title}
        </p>
        <ul className="landing-real-diagnosis__chips" aria-label={L.classification}>
          <li>
            {L.severity} <strong lang="en">{D.severity}</strong>
          </li>
          <li>
            {L.category} <strong lang="en">{D.category}</strong>
          </li>
          <li>
            {L.evidence} <strong>{D.evidence}</strong> · {D.evidenceFrom}
          </li>
        </ul>
        <dl className="landing-real-diagnosis__fields">
          <dt>{L.cause}</dt>
          <dd lang="en">{D.rootCause}</dd>
          <dt>{L.fix}</dt>
          <dd lang="en">{D.suggestedFix}</dd>
          <dt>{L.editor}</dt>
          <dd>
            {D.editorLead} <code>{D.editorCmd}</code> {D.editorRest}
          </dd>
        </dl>
        <Link
          className="landing-real-diagnosis__next"
          href={D.nextHref}
          data-mushi-cta="landing-diagnosis-next"
          data-mushi-location="real-diagnosis"
        >
          {D.nextLabel}
        </Link>
      </div>

      <figcaption className="landing-real-diagnosis__provenance">{D.provenance}</figcaption>
    </figure>
  )
}
