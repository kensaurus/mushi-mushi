/**
 * The bug, drawn once: the ladybug of the mark, seen from above. It walks in
 * the hero's picture and sits on the line in "How it works". Colours come from
 * the drawing around it (`--s-ink`, app/landing.css).
 */
export function LandingBug() {
  return (
    <svg viewBox="-22 -24 44 44" aria-hidden="true" className="landing-bug">
      <path
        d="M-4 -15 q-3 -6 -8 -6 M4 -15 q3 -6 8 -6 M-12 -2 h-7 M12 -2 h7 M-12 6 l-6 4 M12 6 l6 4"
        className="landing-bug__line"
      />
      <ellipse cy="2" rx="13" ry="14" className="landing-bug__shell" />
      <path d="M-8.5 -8.5 A9 8 0 0 1 8.5 -8.5 Z" className="landing-bug__ink" />
      <path d="M0 -9 V16" className="landing-bug__line" />
      <circle cx="-6" cy="0" r="2.6" className="landing-bug__ink" />
      <circle cx="6" cy="0" r="2.6" className="landing-bug__ink" />
      <circle cx="-5" cy="8.5" r="2.3" className="landing-bug__ink" />
      <circle cx="5" cy="8.5" r="2.3" className="landing-bug__ink" />
    </svg>
  )
}
