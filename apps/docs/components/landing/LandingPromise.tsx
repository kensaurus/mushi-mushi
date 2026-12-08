/**
 * Landing "Built on one promise": the experience promise (ADR 0131) as the
 * reason the product works the way it does. The sentence, the loop it protects
 * (flow → breakdown → repair → back in flow) and the seven promises, one line
 * each, linking to /concepts/experience-promise. Added on the owner's
 * instruction of 2026-12-08; the hero and its one sentence stay (ADR 0075).
 * Plain words only: no codes, no philosophers (docs/experience/README.md).
 */
import Link from 'next/link'

const LOOP = [
  { step: 'In flow', line: 'Your user is doing what they meant to do.' },
  { step: 'Breakdown', line: 'Something stops them.' },
  { step: 'Visible', line: 'They can see what happened.' },
  { step: 'Repair', line: 'Retry, undo, a guided step or a fix. Then back in flow.' },
] as const

const PROMISES = [
  { id: 'N1', name: 'Intent first', line: 'Start from what the person was trying to do.' },
  { id: 'N2', name: 'Keep the time span', line: 'A sign at once, progress when it’s slow, nothing typed is lost.' },
  { id: 'N3', name: 'Tools disappear, seams show, breakage hands control back', line: 'Every error says what happened and the next step.' },
  { id: 'N4', name: 'Displays agree with each other and with reality', line: '“Fixed” only once it’s live for them.' },
  { id: 'N5', name: 'Respect body and habit', line: 'Easy to reach and read. Learned spots don’t move.' },
  { id: 'N6', name: 'Others stay visible and undoable', line: 'Every AI change can be seen, explained and undone.' },
  { id: 'N7', name: 'Join what the user felt with what the system saw', line: 'Their words next to the logs and the code.' },
] as const

export function LandingPromise() {
  return (
    <section className="landing-pricing not-prose" aria-labelledby="landing-promise-heading">
      <h2 id="landing-promise-heading" className="landing-section-title">
        Built on one promise
      </h2>
      <p className="landing-section-lead">
        <strong>
          Never take the user’s flow away from their intent. When it happens, make it visible and recoverable.
        </strong>{' '}
        That is why a diagnosis starts from what your user was trying to do, and why Mushi Mushi tells them “fixed”
        only once the fix is live.
      </p>
      <ol className="m-0 mb-6 grid list-none gap-3 p-0 sm:grid-cols-4" aria-label="The loop the promise protects">
        {LOOP.map((s, i) => (
          <li key={s.step} className="landing-diagnosis-card">
            <span className="landing-diagnosis-step">
              {i + 1} · {s.step}
              {i < LOOP.length - 1 ? <span aria-hidden="true"> →</span> : <span aria-hidden="true"> ↺</span>}
            </span>
            <span className="landing-diagnosis-role">{s.line}</span>
          </li>
        ))}
      </ol>
      <ul className="m-0 grid list-none gap-3 p-0 sm:grid-cols-2 lg:grid-cols-4">
        {PROMISES.map((p) => (
          <li key={p.id} className="landing-diagnosis-card">
            <span className="landing-diagnosis-step">{p.id}</span>
            <span className="landing-diagnosis-name">{p.name}</span>
            <span className="landing-diagnosis-role">{p.line}</span>
          </li>
        ))}
        <li className="landing-diagnosis-card">
          <span className="landing-diagnosis-name">How it works in practice</span>
          <Link href="/concepts/experience-promise" className="text-sm font-medium text-mushi-vermillion hover:underline">
            Read the experience promise →
          </Link>
          <Link href="/concepts/how-it-broke" className="text-sm font-medium text-mushi-vermillion hover:underline">
            How an experience broke →
          </Link>
        </li>
      </ul>
    </section>
  )
}
