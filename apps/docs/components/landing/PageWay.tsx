/**
 * The bug's way, drawn through the whole page: one piece between two sections,
 * each entering at the height where the piece before it left. Under the first
 * screen the bug falls off the line; while the page explains the fix it climbs
 * back, piece by piece; at the end the line is level and runs into the seal,
 * 虫, which is Japanese for "bug" (ADR 0164).
 *
 * Decoration only, and a still drawing: complete without a script and with
 * reduced motion. Where the browser can tie a move to an element's own way
 * through the window, the bug also walks its piece (app/landing.css).
 */
import { LandingBug } from './LandingBug'

/** Drawn 1000 units wide and stretched to the window; heights are pixels. The unbroken level is y = 14. */
const PARTS = {
  fall: { way: 'M0 14 H400 C420 14 428 18 433 28 L448 60 C452 68 458 70 470 70 H1000', bug: [47, 58] },
  low: { way: 'M0 70 H1000', bug: [64, 58] },
  up1: { way: 'M0 70 H240 L760 51 H1000', bug: [56, 46.4] },
  up2: { way: 'M0 51 H240 L760 32 H1000', bug: [62, 25.2] },
  up3: { way: 'M0 32 H240 L760 14 H1000', bug: [68, 4.8] },
  home: { way: 'M0 14 H1000', bug: null },
} as const

/** @internal Exported for tests. */
export const PAGE_WAY = PARTS

export type PageWayPart = keyof typeof PARTS

export function PageWay({ part }: { part: PageWayPart }) {
  const { way, bug } = PARTS[part]
  return (
    <div className="page-way not-prose" data-part={part} aria-hidden="true">
      <svg viewBox="0 0 1000 84" preserveAspectRatio="none" className="page-way__drawing">
        {part === 'home' ? null : <path d="M0 14 H1000" className="page-way__level" vectorEffect="non-scaling-stroke" />}
        <path d={way} className="page-way__line" vectorEffect="non-scaling-stroke" />
      </svg>
      {bug ? (
        <span className="page-way__bug" style={{ left: `${bug[0]}%`, top: `${bug[1]}px` }}>
          <span className="page-way__walker">
            <LandingBug />
          </span>
        </span>
      ) : null}
      {part === 'home' ? <span className="landing-closing-stamp">虫</span> : null}
    </div>
  )
}
