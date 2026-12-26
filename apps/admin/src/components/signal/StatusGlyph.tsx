/**
 * FILE: apps/admin/src/components/signal/StatusGlyph.tsx
 * PURPOSE: The shape that carries a status beside its colour (2026-11-18). Red/green fails
 *          colour-vision deficiency, so every status mark on the console also has a shape:
 *          ▲ critical / failed, ◆ serious / slow / waiting, ● ok / passed, ■ running / info,
 *          ○ off / not set up. Decorative by default (the text next to it names the state);
 *          pass `label` when the glyph stands alone.
 *
 *          The shapes also differ in weight: solid is what needs a person, and the alarm is the
 *          largest and has its "!". What went well is a small dot; a note and "off" are outlines. All
 *          were solid and one size, and an alarm did not stand out from a note (2026-12-25). The box
 *          stays 12 px for every tone, so the words beside the marks stay in one line.
 */

export type SignalTone = 'danger' | 'warn' | 'ok' | 'info' | 'off'

/** The mark's own colour, where the shape is drawn by `Sign`. */
export const TONE_MARK: Record<SignalTone, string> = {
  danger: 'text-danger',
  warn: 'text-warn',
  ok: 'text-ok',
  info: 'text-info',
  off: 'text-fg-faint',
}

/** Deep text colour for a tone (status ink beside the bright mark). */
export const TONE_INK: Record<SignalTone, string> = {
  danger: 'text-danger-foreground',
  warn: 'text-warn-foreground',
  ok: 'text-ok-foreground',
  info: 'text-info-foreground',
  off: 'text-fg-secondary',
}

/** The glyph a tone uses, for plain-text contexts (titles, aria labels, table cells). */
export const TONE_CHAR: Record<SignalTone, string> = {
  danger: '▲',
  warn: '◆',
  ok: '●',
  info: '■',
  off: '○',
}

const PATHS: Record<SignalTone, string> = {
  // A little over the edge of the box; the "!" is cut out (evenodd).
  danger: 'M6-1.3 13.2 11.7H-1.2zM5.1 3.4 5.4 7.7h1.2l.3-4.3zM5.2 8.7v1.6h1.6V8.7z',
  warn: 'M6 .5 11.5 6 6 11.5.5 6z',
  ok: 'M6 2.4a3.6 3.6 0 1 1 0 7.2 3.6 3.6 0 0 1 0-7.2z',
  info: 'M2.6 2.6h6.8v6.8H2.6z',
  off: 'M6 2.4a3.6 3.6 0 1 1 0 7.2 3.6 3.6 0 0 1 0-7.2z',
}
const OUTLINE: ReadonlySet<SignalTone> = new Set(['info', 'off'])

export function StatusGlyph({
  tone,
  pulse = false,
  label,
  className = '',
}: {
  tone: SignalTone
  /** A soft ping behind the mark (critical cards). Off under prefers-reduced-motion. */
  pulse?: boolean
  /** Accessible name when the glyph is the only thing saying the state. */
  label?: string
  className?: string
}) {
  const a11y = label ? { role: 'img' as const, 'aria-label': label } : { 'aria-hidden': true as const }
  const svg = (
    <svg
      viewBox="0 0 12 12"
      className={`relative h-3 w-3 shrink-0 overflow-visible ${TONE_MARK[tone]} ${pulse ? '' : className}`}
      fill={OUTLINE.has(tone) ? 'none' : 'currentColor'}
      fillRule="evenodd"
      stroke={OUTLINE.has(tone) ? 'currentColor' : undefined}
      strokeWidth={OUTLINE.has(tone) ? 1.5 : undefined}
      data-tone={tone}
      {...(pulse ? { 'aria-hidden': true as const } : a11y)}
    >
      <path d={PATHS[tone]} />
    </svg>
  )
  if (!pulse) return svg
  return (
    <span className={`relative inline-flex h-3 w-3 shrink-0 items-center justify-center ${className}`} {...a11y}>
      <span className={`absolute inline-flex h-full w-full rounded-full opacity-60 motion-safe:animate-ping ${tone === 'danger' ? 'bg-danger' : 'bg-warn'}`} />
      {svg}
    </span>
  )
}
