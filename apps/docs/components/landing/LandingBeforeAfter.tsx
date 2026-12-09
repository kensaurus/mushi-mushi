/**
 * One bug report, with and without Mushi Mushi, on one clock. Replaced the
 * readme-before-after.png raster on the landing (2026-12-09): the PNG was
 * English-only, cropped mid-word in its frame and labelled as a live preview.
 *
 * Two lanes share one time axis. Without it, the five steps spread over the
 * whole axis (muted, a dashed line, the lost days hatched); with Mushi Mushi
 * they finish in the first half (vermillion, a solid line ending in a check).
 * The axis labels are loose on purpose: an order of magnitude, not a promise.
 *
 * Layout: lanes run left to right from 1024px, labels alternating above and
 * below the line; below that, time runs down the page and the lanes sit side
 * by side. Every step is real text in an <ol>, with its time in words for
 * screen readers; the axis and the marks are decoration. Relative imports so
 * lib tests can render it.
 */
import type { CSSProperties } from 'react'
import { landingCopy, type LandingLang } from '../../lib/landing-copy-ja'

type Tick = 'report' | 'seconds' | 'minutes' | 'hours' | 'days' | 'week'

/** Where each tick sits on the axis, in percent. */
/** @internal Exported for tests. */
export const AXIS_AT: Readonly<Record<Tick, number>> = {
  report: 0,
  seconds: 14,
  minutes: 32,
  hours: 54,
  days: 78,
  week: 100,
}

type WithoutStep = 'broken' | 'whichPage' | 'daysLost' | 'guess' | 'leave'
type WithStep = 'tap' | 'evidence' | 'cause' | 'fix' | 'tell'

interface LaneEvent<K extends string> {
  key: K
  /** Position on the axis, percent. */
  at: number
  /** For a span (the lost days): where it ends. */
  to?: number
  /** The tick read out with the step. */
  when: Tick
  side: 'above' | 'below'
}

/** @internal Exported for tests. */
export const WITHOUT_EVENTS: readonly LaneEvent<WithoutStep>[] = [
  { key: 'broken', at: AXIS_AT.report, when: 'report', side: 'below' },
  { key: 'whichPage', at: AXIS_AT.hours, when: 'hours', side: 'above' },
  { key: 'daysLost', at: AXIS_AT.hours, to: AXIS_AT.days, when: 'days', side: 'below' },
  { key: 'guess', at: AXIS_AT.days + 2, when: 'days', side: 'above' },
  { key: 'leave', at: AXIS_AT.week, when: 'week', side: 'below' },
]

/** @internal Exported for tests. */
export const WITH_EVENTS: readonly LaneEvent<WithStep>[] = [
  { key: 'tap', at: AXIS_AT.report, when: 'report', side: 'below' },
  { key: 'evidence', at: AXIS_AT.seconds, when: 'seconds', side: 'above' },
  { key: 'cause', at: 24, when: 'seconds', side: 'below' },
  { key: 'fix', at: 36, when: 'minutes', side: 'above' },
  { key: 'tell', at: 50, when: 'hours', side: 'below' },
]

const WITH_END = WITH_EVENTS[WITH_EVENTS.length - 1].at

const TICKS = Object.keys(AXIS_AT) as Tick[]

function anchor(at: number): 'start' | 'middle' | 'end' {
  return at <= 0 ? 'start' : at >= 100 ? 'end' : 'middle'
}

export function LandingBeforeAfter({ lang = 'en' }: { lang?: LandingLang } = {}) {
  const c = landingCopy(lang).LANDING_BEFORE_AFTER
  const withoutId = `landing-ba-without-${lang}`
  const withId = `landing-ba-with-${lang}`

  const when = (tick: Tick) => <span className="sr-only"> ({c.axis[tick]})</span>

  return (
    <figure className="landing-ba not-prose">
      <figcaption className="landing-ba__caption">{c.caption}</figcaption>
      <div className="landing-ba__chart">
        <p id={withoutId} className="landing-ba__head landing-ba__head--without">
          <strong>{c.without.title}</strong> <span>{c.without.outcome}</span>
        </p>
        <ol
          className="landing-ba__track landing-ba__track--without"
          aria-labelledby={withoutId}
          style={{ '--end': '100%' } as CSSProperties}
        >
          {WITHOUT_EVENTS.map((e) => {
            const span = e.to !== undefined
            const at = span ? (e.at + (e.to ?? e.at)) / 2 : e.at
            return (
              <li
                key={e.key}
                className={`landing-ba__event${span ? ' landing-ba__event--span' : ''}`}
                data-side={e.side}
                data-anchor={anchor(at)}
                style={
                  {
                    '--at': `${at}%`,
                    ...(span ? { '--from': `${e.at}%`, '--to': `${e.to}%` } : {}),
                  } as CSSProperties
                }
              >
                {span ? (
                  <span className="landing-ba__span" aria-hidden="true" />
                ) : (
                  <span className="landing-ba__dot" aria-hidden="true" />
                )}
                <span className="landing-ba__label">
                  {c.without.steps[e.key]}
                  {when(e.when)}
                </span>
              </li>
            )
          })}
        </ol>

        <p id={withId} className="landing-ba__head landing-ba__head--with">
          <strong>{c.with.title}</strong> <span>{c.with.outcome}</span>
        </p>
        <ol
          className="landing-ba__track landing-ba__track--with"
          aria-labelledby={withId}
          style={{ '--end': `${WITH_END}%` } as CSSProperties}
        >
          {WITH_EVENTS.map((e, i) => (
            <li
              key={e.key}
              className={`landing-ba__event${i === WITH_EVENTS.length - 1 ? ' landing-ba__event--done' : ''}`}
              data-side={e.side}
              data-anchor={anchor(e.at)}
              style={{ '--at': `${e.at}%` } as CSSProperties}
            >
              <span className="landing-ba__dot" aria-hidden="true">
                {i === WITH_EVENTS.length - 1 ? '✓' : i + 1}
              </span>
              <span className="landing-ba__label">
                {e.key === 'cause' ? (
                  <>
                    {c.with.steps.cause} <code className="landing-ba__file">cart.tsx:42</code>
                  </>
                ) : (
                  c.with.steps[e.key]
                )}
                {when(e.when)}
              </span>
            </li>
          ))}
        </ol>

        <div className="landing-ba__axis" aria-hidden="true">
          <span className="landing-ba__axis-label">{c.axisLabel}</span>
          {TICKS.map((t) => (
            <span
              key={t}
              className="landing-ba__tick"
              data-anchor={anchor(AXIS_AT[t])}
              style={{ '--at': `${AXIS_AT[t]}%` } as CSSProperties}
            >
              {c.axis[t]}
            </span>
          ))}
        </div>
      </div>
    </figure>
  )
}
