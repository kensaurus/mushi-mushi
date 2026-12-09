/**
 * The small product pictures on the landing's three extra checks
 * (LandingFeatures, 2026-12-09): a vulnerability row, an uptime strip with one
 * night-time outage, a first-time user lost on a shop screen. Each is drawn in
 * HTML and SVG (the vulnerability row is real: lodash 4.17.15 is High on OSV),
 * carries an "Example" tag, and is one image to a screen reader
 * (role="img" with the copy's description). Words from LANDING_FEATURE_MOCKS.
 */
import type { CSSProperties } from 'react'
import { landingCopy, type LandingLang } from '../../lib/landing-copy-ja'

/** 48 half-hour bars from 12:00; the outage at 03:12 is bar 30. */
const BARS = 48
/** @internal Exported for tests. */
export const OUTAGE_BAR = 30
/** Night (00:00–06:00) as bar indexes. */
const NIGHT = { from: 24, to: 36 }
/** Fixed bar heights (response time), so the picture is the same on every render. */
const HEIGHTS = Array.from({ length: BARS }, (_, i) => 10 + ((i * 7 + (i % 5) * 3) % 9))

function Example({ label }: { label: string }) {
  return (
    <span className="landing-mock__example" aria-hidden="true">
      {label}
    </span>
  )
}

function VulnerabilityMock({ lang }: { lang: LandingLang }) {
  const { LANDING_FEATURE_MOCKS: M } = landingCopy(lang)
  const v = M.vulnerabilities
  return (
    <div className="landing-mock landing-mock--vuln" role="img" aria-label={v.aria}>
      <Example label={M.example} />
      <div className="landing-mock__table" aria-hidden="true">
        <span className="landing-mock__th">{v.cols.pkg}</span>
        <span className="landing-mock__th">{v.cols.version}</span>
        <span className="landing-mock__th">{v.cols.severity}</span>
        {v.rows.map((r) => (
          <span key={r.pkg} className="landing-mock__row">
            <span className="landing-mock__pkg">{r.pkg}</span>
            <span className="landing-mock__ver">{r.version}</span>
            <span className="landing-mock__sev" data-level={r.level}>
              <span aria-hidden="true">▲</span> {r.severity}
            </span>
          </span>
        ))}
      </div>
    </div>
  )
}

function SiteWatchMock({ lang }: { lang: LandingLang }) {
  const { LANDING_FEATURE_MOCKS: M } = landingCopy(lang)
  const w = M['site-watch']
  return (
    <div className="landing-mock landing-mock--watch" role="img" aria-label={w.aria}>
      <Example label={M.example} />
      <div aria-hidden="true">
        <p className="landing-mock__caption">{w.range}</p>
        <div className="landing-mock__spark">
          <svg viewBox={`0 0 ${BARS * 10} 40`} preserveAspectRatio="none" focusable="false">
            <rect
              className="landing-mock__night"
              x={NIGHT.from * 10}
              y={0}
              width={(NIGHT.to - NIGHT.from) * 10}
              height={40}
            />
            {HEIGHTS.map((h, i) =>
              i === OUTAGE_BAR ? (
                <rect key={i} className="landing-mock__bar landing-mock__bar--down" x={i * 10 + 1} y={0} width={8} height={40} />
              ) : (
                <rect key={i} className="landing-mock__bar" x={i * 10 + 1} y={40 - h} width={8} height={h} />
              ),
            )}
          </svg>
          <span
            className="landing-mock__incident"
            style={{ '--x': `${((OUTAGE_BAR + 0.5) / BARS) * 100}%` } as CSSProperties}
          >
            {w.incident}
          </span>
        </div>
        <div className="landing-mock__ticks">
          {w.ticks.map((t, i) => (
            <span key={`${t}-${i}`}>{t}</span>
          ))}
        </div>
      </div>
    </div>
  )
}

function FirstUserMock({ lang }: { lang: LandingLang }) {
  const { LANDING_FEATURE_MOCKS: M } = landingCopy(lang)
  const f = M['first-user-test']
  return (
    <div className="landing-mock landing-mock--first" role="img" aria-label={f.aria}>
      <Example label={M.example} />
      <div className="landing-mock__stage" aria-hidden="true">
        <div className="landing-mock__phone">
          <span className="landing-mock__phone-bar">{f.screen}</span>
          <span className="landing-mock__tiles">
            <span />
            <span />
            <span />
            <span />
          </span>
          <span className="landing-mock__tap" />
        </div>
        <p className="landing-mock__note">{f.note}</p>
      </div>
    </div>
  )
}

export function LandingFeatureMock({ id, lang }: { id: string; lang: LandingLang }) {
  if (id === 'vulnerabilities') return <VulnerabilityMock lang={lang} />
  if (id === 'site-watch') return <SiteWatchMock lang={lang} />
  if (id === 'first-user-test') return <FirstUserMock lang={lang} />
  return null
}
