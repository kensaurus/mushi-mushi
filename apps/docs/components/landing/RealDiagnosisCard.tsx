/**
 * One diagnosis the model wrote, on /demo/diagnosis under the sample: what the
 * user wrote, then the answer. Copy and provenance live in
 * LANDING_REAL_DIAGNOSIS (lib/landing-copy.ts) — the provenance line is part
 * of the claim, so it renders every time the card does. The landing showed this
 * card until 2027-01-01; its words are for programmers (ADR 0150, §3).
 */
import Link from 'next/link'
import { LANDING_REAL_DIAGNOSIS as D } from '../../lib/landing-copy'

export function RealDiagnosisCard() {
  const L = D.labels
  return (
    <figure className="landing-real-diagnosis not-prose" aria-labelledby="landing-real-diagnosis-title">
      <div className="landing-real-diagnosis__report">
        <span className="landing-real-diagnosis__label">{L.report}</span>
        <blockquote className="landing-real-diagnosis__quote">{D.report}</blockquote>
      </div>

      <div className="landing-real-diagnosis__read">
        <span className="landing-real-diagnosis__label">{L.diagnosis}</span>
        <p id="landing-real-diagnosis-title" className="landing-real-diagnosis__title">
          {D.title}
        </p>
        <ul className="landing-real-diagnosis__chips" aria-label={L.classification}>
          <li>
            {L.severity} <strong>{D.severity}</strong>
          </li>
          <li>
            {L.category} <strong>{D.category}</strong>
          </li>
          <li>
            {L.evidence} <strong>{D.evidence}</strong> · {D.evidenceFrom}
          </li>
        </ul>
        <dl className="landing-real-diagnosis__fields">
          <dt>{L.cause}</dt>
          <dd>{D.rootCause}</dd>
          <dt>{L.fix}</dt>
          <dd>{D.suggestedFix}</dd>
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
