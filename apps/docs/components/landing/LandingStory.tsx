/**
 * One real bug from one of Kenji's own apps, from the report to the fix, told
 * with its wrong turns (ADR 0164). Every day, count and quote comes from the
 * console's record and the pull requests; `lib/landing-copy.ts` says which.
 * The screens are drawings of the real one, and the caption says so.
 *
 * The line beside the days is the page's line (PageWay), turned to run down:
 * the further right, the worse. It ends level.
 */
import type { CSSProperties } from 'react'
import { landingCopy, type LandingLang } from '../../lib/landing-copy-ja'

/** Where each day starts and ends on the line, 0 is level. One pair a step. */
const LINE = [[0, 34], [34, 34], [34, 14], [14, 0]] as const

function Screen({ after, label }: { after?: boolean; label: string }) {
  return (
    <div className="landing-story__screen">
      <span className="landing-story__when">{label}</span>
      <div className="landing-story__phone" data-after={after ? 'true' : undefined} lang="en">
        <span className="landing-story__title">Reading done</span>
        <span className="landing-story__text" />
        <span className="landing-story__text" />
        <span className="landing-story__text" />
        <span className="landing-story__again">Try Another</span>
        <span className="landing-story__on">Continue to Listening</span>
        <span className="landing-story__tabs">
          <i />
          <i />
          <i />
          <i />
        </span>
      </div>
    </div>
  )
}

export function LandingStory({ lang = 'en' }: { lang?: LandingLang } = {}) {
  const { LANDING_STORY: S } = landingCopy(lang)
  const most = Math.max(...S.fixes.map((f) => f.lines))
  return (
    <section className="landing-story not-prose" aria-labelledby="landing-story-heading">
      <h2 id="landing-story-heading" className="landing-section-title">
        {S.heading}
      </h2>
      <p className="landing-section-lead">{S.lead}</p>

      <div className="landing-story__body">
        <figure className="landing-story__screens">
          <div role="img" aria-label={S.screensSummary} className="landing-story__pair">
            <Screen label={S.before} />
            <Screen label={S.after} after />
          </div>
          <figcaption>{S.screensCaption}</figcaption>
        </figure>

        <div>
          <figure className="landing-story__report">
            <blockquote lang="en">{S.quote}</blockquote>
            <figcaption>{S.quoteBy}</figcaption>
          </figure>

          <ol className="landing-story__days">
            {S.days.map((d, i) => {
              const [from, to] = LINE[i] ?? [0, 0]
              return (
                <li key={d.day} className="landing-story__day">
                  <svg viewBox="0 0 44 100" preserveAspectRatio="none" aria-hidden="true" className="landing-story__line">
                    <path d={`M${from + 5} 0 C${from + 5} 60 ${to + 5} 40 ${to + 5} 100`} vectorEffect="non-scaling-stroke" />
                  </svg>
                  <span className="landing-story__stop" style={{ left: `${from + 5}px` }} aria-hidden="true" />
                  <h3 className="landing-story__name">
                    <span>{d.day}</span> {d.name}
                  </h3>
                  <p>{d.text}</p>
                  {i === 2 ? (
                    <ul className="landing-story__fixes" aria-label={S.fixesLabel}>
                      {S.fixes.map((f) => (
                        <li key={f.label} data-in={f.went ? 'true' : undefined} style={{ '--share': `${(f.lines / most) * 100}%` } as CSSProperties}>
                          <span>{f.label}</span>
                          <span className="landing-story__bar" aria-hidden="true" />
                          <span>{f.what}</span>
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </li>
              )
            })}
          </ol>
          <p className="landing-story__end">{S.end}</p>
        </div>
      </div>
    </section>
  )
}
