/**
 * A bug's way through the four steps, as one line: level while the app works,
 * down when a bug arrives, up while the fix is written, level again when it is
 * live. The console draws the same line for every bug, so both read as one
 * product (2026-12-25).
 *
 * Decoration only: the steps under it say the same in words, and carry the
 * same numbers. Two drawings, one per layout; app/landing.css shows one.
 */
import { LandingBug } from './LandingBug'

const WIDE = {
  box: '0 0 1048 172',
  way: 'M0 34 H196 C216 34 219 41 223 56 L238 114 C242 130 247 136 264 136 H752 C772 136 780 131 792 120 L866 52 C880 39 888 34 908 34 H1048',
  gap: 'M196 34 C216 34 219 41 223 56 L238 114 C242 130 247 136 264 136 H752 C772 136 780 131 792 120 L866 52 C880 39 888 34 908 34 Z',
  level: 'M196 34 H908',
  stops: [[17, 34], [287, 136], [557, 136], [829, 86]],
  r: 17,
  bug: [422, 126, 38],
} as const

const SMALL = {
  box: '0 0 358 104',
  way: 'M0 20 H62 C70 20 72 23 74 30 L81 68 C83 76 86 80 94 80 H228 C238 80 242 77 249 71 L292 30 C299 23 303 20 312 20 H358',
  gap: 'M62 20 C70 20 72 23 74 30 L81 68 C83 76 86 80 94 80 H228 C238 80 242 77 249 71 L292 30 C299 23 303 20 312 20 Z',
  level: 'M62 20 H312',
  stops: [[14, 20], [106, 80], [198, 80], [270.5, 50.5]],
  r: 13,
  bug: [152, 73, 28],
} as const

export function BugWay() {
  return (
    <div className="bug-way" aria-hidden="true">
      {([['wide', WIDE], ['small', SMALL]] as const).map(([form, d]) => (
        <svg key={form} data-form={form} viewBox={d.box}>
          <path d={d.gap} className="bug-way__gap" />
          <path d={d.level} className="bug-way__level" />
          <path d={d.way} className="bug-way__line" />
          <svg x={d.bug[0] - d.bug[2] / 2} y={d.bug[1] - d.bug[2] / 2} width={d.bug[2]} height={d.bug[2]} viewBox="0 0 44 44">
            <g transform="rotate(90 22 22)">
              <LandingBug />
            </g>
          </svg>
          {d.stops.map(([x, y], i) => (
            <g key={x}>
              <circle cx={x} cy={y} r={d.r} className="bug-way__stop" />
              <text x={x} y={y} dy="0.35em" textAnchor="middle" fontSize={d.r * 1.1} className="bug-way__number">
                {i + 1}
              </text>
            </g>
          ))}
        </svg>
      ))}
    </div>
  )
}
