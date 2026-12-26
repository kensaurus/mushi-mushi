/**
 * Landing "Built on one promise": the experience promise (ADR 0131) as the
 * reason the product works the way it does. Added on the owner's instruction
 * of 2026-12-08; the hero and its one sentence stay (ADR 0075).
 *
 * Redrawn 2026-12-09 (owner: "the landing page looks really badly designed"):
 * twelve look-alike cards became one picture. The promise is a pull quote;
 * under it, the loop it protects (In flow → Breakdown → Visible → Repair, and
 * back) with each of the seven promises pinned to the station it protects.
 * Horizontal from 1024px, a vertical rail on phones. All text is HTML; the
 * glyphs and arrows are decoration (aria-hidden).
 *
 * Plain words only: no codes beyond N1–N7, no philosophers
 * (docs/experience/README.md). /ja renders the same section from
 * LANDING_PROMISE_JA. Relative imports so lib tests can render it.
 */
import Link from 'next/link'
import { landingCopy, type LandingLang } from '../../lib/landing-copy-ja'

/**
 * Which station each promise protects (owner brief, 2026-12-09): intent and
 * body/habit while in flow, the time span at the breakdown, seams/control and
 * felt+saw when it is made visible, displays agreeing and others undoable at
 * the repair.
 */
/** @internal Exported for tests. */
export const PROMISE_STATION: Readonly<Record<string, 0 | 1 | 2 | 3>> = {
  N1: 0,
  N5: 0,
  N2: 1,
  N3: 2,
  N7: 2,
  N4: 3,
  N6: 3,
}

function StationGlyph({ index }: { index: number }) {
  const common = {
    width: 22,
    height: 22,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.8,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    'aria-hidden': true,
    focusable: false,
  }
  switch (index) {
    case 0: // in flow: a steady wave
      return (
        <svg {...common}>
          <path d="M3 12c2.5-4 5.5-4 8 0s5.5 4 8 0" />
          <path d="M18 8l3 4-3 4" />
        </svg>
      )
    case 1: // breakdown: a line that snaps
      return (
        <svg {...common}>
          <path d="M3 12h6l2-4" />
          <path d="M13 16l2-4h6" />
        </svg>
      )
    case 2: // visible: an eye
      return (
        <svg {...common}>
          <path d="M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6z" />
          <circle cx="12" cy="12" r="2.6" />
        </svg>
      )
    default: // repair: around and back
      return (
        <svg {...common}>
          <path d="M20 12a8 8 0 1 1-2.35-5.65" />
          <path d="M20 4v4.5h-4.5" />
        </svg>
      )
  }
}

export function LandingPromise({ lang = 'en' }: { lang?: LandingLang } = {}) {
  const c = landingCopy(lang).LANDING_PROMISE
  return (
    <section className="landing-pricing landing-promise not-prose" aria-labelledby="landing-promise-heading">
      <h2 id="landing-promise-heading" className="landing-section-title">
        {c.heading}
      </h2>

      <figure className="landing-promise__quote">
        <blockquote>
          <p>{c.promise}</p>
        </blockquote>
        <figcaption>{c.why}</figcaption>
      </figure>

      <details className="landing-promise__parts">
        <summary>{c.partsLabel}</summary>
        <div className="landing-promise__diagram">
          <ol className="landing-promise__loop" aria-label={c.loopLabel}>
            {c.loop.map((station, i) => {
              const pins = c.promises.filter((p) => PROMISE_STATION[p.id] === i)
              return (
                <li key={station.step} className="landing-promise__station" data-station={i}>
                  <span className="landing-promise__mark" aria-hidden="true">
                    <StationGlyph index={i} />
                  </span>
                  {i < c.loop.length - 1 ? <span className="landing-promise__arrow" aria-hidden="true" /> : null}
                  <div className="landing-promise__body">
                    <h3 className="landing-promise__step">
                      <span className="landing-promise__num">{i + 1}</span> {station.step}
                      {i === c.loop.length - 1 ? <span aria-hidden="true"> ↺</span> : null}
                    </h3>
                    <p className="landing-promise__line">{station.line}</p>
                    {pins.length > 0 ? (
                      <ul className="landing-promise__pins" aria-label={c.promisesLabel}>
                        {pins.map((p) => (
                          <li key={p.id} className="landing-promise__pin">
                            <span className="landing-promise__id">{p.id}</span>
                            <span className="landing-promise__name">{p.name}</span>
                            <span className="landing-promise__pin-line">{p.line}</span>
                          </li>
                        ))}
                      </ul>
                    ) : null}
                  </div>
                </li>
              )
            })}
          </ol>
          {/* Repair returns to In flow: a bracket under the row on a desktop,
              a closing line on the rail on a phone. */}
          <p className="landing-promise__return">
            <span className="landing-promise__return-label">
              <span aria-hidden="true">↺ </span>
              {c.loopBack}: {c.loop[c.loop.length - 1].step} → {c.loop[0].step}
            </span>
          </p>
        </div>
      </details>

      <p className="landing-promise__links">
        <Link href="/concepts/experience-promise">{c.readPromise}</Link>
        <Link href="/concepts/how-it-broke">{c.readBroke}</Link>
      </p>
    </section>
  )
}
