/**
 * FILE: apps/admin/src/components/signal/EmptyWay.tsx
 * PURPOSE: The picture of an empty page: Kenji on the line every bug walks (lib/bugWay.ts), so an empty page
 *          says which kind of empty it is before a word is read.
 *
 *          `new`    nothing has come yet: he points at the place where the first one will fall in.
 *          `clear`  there is nothing left to do: the line is level, he sits and reads.
 *          `none`   a filter or a search found nothing: he looks into the empty dip.
 *          `off`    this is not switched on here: the line stops, and he has the laptop out.
 *
 *          Decorative: the page's own sentence says the same. One per screen (docs/mascot/README.md). Give
 *          `clear` only where every read has answered.
 */

import { WAY_WEIGHT, wayPath, type WayBox } from '../../lib/bugWay'
import type { MascotPose } from '../../lib/fieldGuide'
import { useMarkPageEmpty } from '../../lib/pageHelpContext'
import { Mascot } from '../mascot/Mascot'

export type EmptyKind = 'new' | 'clear' | 'none' | 'off'

const WIDTH = 288
/** The level line, where his shoes stand, and the floor of the dip. */
const LEVEL = 92
const WAY: WayBox = { width: 184, top: LEVEL, floor: LEVEL + 36, round: 8 }
/** Room below the line: the dip's, or none. */
const HEIGHT = { flat: LEVEL + 8, dip: WAY.floor + 6 }

interface Scene {
  pose: MascotPose
  /** Where he stands: the middle of the picture of him, in px. */
  stands: number
  /** The line that is there. */
  ink: string
  /** The line that is still to come, dashed. */
  ahead?: { d: string; from?: number }
}

const SCENE: Record<EmptyKind, Scene> = {
  new: { pose: 'point', stands: 52, ink: `M0 ${LEVEL}H104`, ahead: { d: wayPath(WAY), from: 104 } },
  clear: { pose: 'allclear', stands: 144, ink: `M0 ${LEVEL}H${WIDTH}` },
  none: { pose: 'magnify', stands: 134, ink: `${wayPath(WAY)}H${WIDTH}` },
  off: { pose: 'laptop', stands: 84, ink: `M0 ${LEVEL}H128`, ahead: { d: `M160 ${LEVEL}H${WIDTH}` } },
}

export function EmptyWay({ kind }: { kind: EmptyKind }) {
  // He stands here, so the note at the top of the page comes without him.
  useMarkPageEmpty()
  const { pose, stands, ink, ahead } = SCENE[kind]
  const height = HEIGHT[kind === 'new' || kind === 'none' ? 'dip' : 'flat']
  return (
    <div aria-hidden="true" className="relative max-w-full shrink-0" style={{ width: WIDTH, height }} data-empty-kind={kind}>
      <div className="absolute -translate-x-1/2" style={{ left: stands, top: LEVEL - 90 }}>
        <Mascot pose={pose} size="md" surface="line" />
      </div>
      <svg width={WIDTH} height={height} viewBox={`0 0 ${WIDTH} ${height}`} fill="none" strokeLinecap="round" strokeWidth={WAY_WEIGHT} preserveAspectRatio="xMinYMin slice" className="absolute inset-0 max-w-full">
        {ahead ? <path d={ahead.d} transform={ahead.from ? `translate(${ahead.from} 0)` : undefined} className="stroke-edge" strokeDasharray="1 7" /> : null}
        <path d={ink} className="stroke-fg" />
      </svg>
    </div>
  )
}
