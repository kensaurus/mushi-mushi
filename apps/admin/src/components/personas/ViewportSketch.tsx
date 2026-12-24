/**
 * FILE: apps/admin/src/components/personas/ViewportSketch.tsx
 * PURPOSE: The browser window a persona's visitor gets, drawn to scale at the zoom they read at.
 */

import { personaViewport, type PersonaFields } from '../../lib/personas'

/** The browser window the visitor gets, drawn to scale in a 132 × 96 box. */
export function ViewportSketch({ device, accessibility }: Pick<PersonaFields, 'device' | 'accessibility'>) {
  const v = personaViewport({ device, accessibility })
  const scale = Math.min(124 / v.width, 88 / v.height)
  const w = Math.round(v.width * scale)
  const h = Math.round(v.height * scale)
  const x = (132 - w) / 2
  const y = (96 - h) / 2
  const r = device === 'desktop' ? 3 : 7
  return (
    <svg viewBox="0 0 132 96" width={132} height={96} role="img" aria-label={`Browser window: ${v.label}`} className="shrink-0 text-fg-secondary">
      <rect x={x} y={y} width={w} height={h} rx={r} className="fill-surface-overlay" stroke="currentColor" strokeWidth="1.5" />
      {/* A page's first lines, at the zoom the visitor reads at. */}
      {[0, 1, 2].map((i) => (
        <rect key={i} x={x + 6} y={y + 8 + i * 8 * v.zoom} width={Math.max(8, (w - 12) * (i === 2 ? 0.5 : 0.85))} height={3 * v.zoom} rx={1.5} fill="currentColor" opacity={0.35} />
      ))}
      {device === 'desktop' && <path d={`M${x - 6} ${y + h + 3}H${x + w + 6}`} stroke="currentColor" strokeWidth="2" strokeLinecap="round" />}
    </svg>
  )
}
