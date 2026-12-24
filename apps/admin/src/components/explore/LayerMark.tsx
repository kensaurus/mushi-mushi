import type { ReactNode } from 'react'
import { LAYER_COLORS } from './exploreLayers'
import type { ExploreLayer } from './exploreTypes'

/**
 * A code layer: a square in its colour and its name in ordinary ink. The names were written in the
 * layer's own colour, which is made for bars and lines (2.2:1 on white for Library).
 */
export function LayerMark({ layer, children }: { layer: ExploreLayer; children: ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-fg">
      <span aria-hidden="true" className="size-2 shrink-0 rounded-xs" style={{ backgroundColor: LAYER_COLORS[layer] ?? LAYER_COLORS.other }} />
      {children}
    </span>
  )
}
