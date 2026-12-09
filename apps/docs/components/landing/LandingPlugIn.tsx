/**
 * "What it takes" as a flow: where reports come in, the one list, where the
 * fix goes. Replaced the readme-plug-in.png raster on the landing (2026-12-09):
 * the PNG was English-only and cropped in a fixed-height frame.
 *
 * In (your users; Sentry and Slack marked optional in words, not only by a
 * dashed edge) → Mushi Mushi, one list → out (your AI editor → a draft pull
 * request on GitHub → released, the user told). Three columns from 1024px,
 * one column with downward arrows below that. The longer map with every
 * integration is MediatorMap on /plugins. Relative imports so lib tests can
 * render it.
 */
import { landingCopy, type LandingLang } from '../../lib/landing-copy-ja'

function Arrow({ className }: { className: string }) {
  return (
    <span className={`landing-plug__arrow ${className}`} aria-hidden="true">
      <svg width="28" height="14" viewBox="0 0 28 14" fill="none" focusable="false">
        <path d="M1 7h24M19 1.5L25.5 7 19 12.5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </span>
  )
}

export function LandingPlugIn({ lang = 'en' }: { lang?: LandingLang } = {}) {
  const c = landingCopy(lang).LANDING_PLUG_IN
  return (
    <figure className="landing-plug not-prose" aria-label={c.label}>
      <div className="landing-plug__col landing-plug__col--in">
        <p className="landing-plug__heading">{c.inHeading}</p>
        <ul className="landing-plug__list">
          {c.inputs.map((item) => {
            const optional = item.id !== 'users'
            return (
              <li key={item.id} className="landing-plug__node" data-optional={optional ? 'true' : undefined}>
                <span className="landing-plug__label">
                  {item.label}
                  {optional ? <span className="landing-plug__optional">{c.optional}</span> : null}
                </span>
                <span className="landing-plug__detail">{item.detail}</span>
              </li>
            )
          })}
        </ul>
      </div>

      <Arrow className="landing-plug__arrow--in" />

      <div className="landing-plug__core">
        <span className="landing-plug__stamp" aria-hidden="true">
          虫
        </span>
        <p className="landing-plug__core-name">{c.core.name}</p>
        <p className="landing-plug__core-line">{c.core.line}</p>
      </div>

      <Arrow className="landing-plug__arrow--out" />

      <div className="landing-plug__col landing-plug__col--out">
        <p className="landing-plug__heading">{c.outHeading}</p>
        <ol className="landing-plug__chain">
          {c.outputs.map((item, i) => (
            <li
              key={item.id}
              className="landing-plug__node"
              data-last={i === c.outputs.length - 1 ? 'true' : undefined}
            >
              <span className="landing-plug__label">
                {i === c.outputs.length - 1 ? <span aria-hidden="true">✓ </span> : null}
                {item.label}
              </span>
              <span className="landing-plug__detail">{item.detail}</span>
            </li>
          ))}
        </ol>
      </div>
    </figure>
  )
}
