/**
 * FILE: apps/admin/src/components/graph/GroupState.tsx
 * PURPOSE: Where the reports of a group stand, as one small bar. The words beside it say the same, so
 *          the colours never carry it alone.
 */

import { groupStates, type BugGroup, type GroupReportState } from '../../lib/bugGroups'
import { CAME_BACK } from '../../lib/facts'
import { statusLabel } from '../../lib/tokens'
import { IconUndo } from '../icons'
import { StatusGlyph, TONE_INK, type SignalTone } from '../signal/StatusGlyph'
import { StatusMark } from '../signal/StatusMark'

const TONE: Record<GroupReportState, SignalTone> = { open: 'warn', fixing: 'info', fixed: 'ok', dismissed: 'off', guess: 'off' }
const FILL: Record<GroupReportState, string> = { open: 'bg-warn', fixing: 'bg-info', fixed: 'bg-ok', dismissed: 'bg-fg-faint/50', guess: 'bg-edge' }

export function StateBar({ group, className = '' }: { group: BugGroup; className?: string }) {
  const states = groupStates(group)
  return (
    <span role="img" aria-label={states.map((s) => s.words).join(', ')} className={`flex h-2 gap-px overflow-hidden rounded-full ${className}`} data-testid="group-state-bar">
      {states.map((s) => <span key={s.state} className={FILL[s.state]} style={{ flexGrow: s.count, flexBasis: 0 }} />)}
    </span>
  )
}

export function StateWords({ group }: { group: BugGroup }) {
  return (
    <span className="inline-flex min-w-0 flex-wrap items-center gap-x-3">
      {groupStates(group).map((s) => (
        <span key={s.state} className={`inline-flex items-center gap-1 whitespace-nowrap tabular-nums ${TONE_INK[TONE[s.state]]}`}>
          <Mark state={s.state} /> {s.words}
        </span>
      ))}
      {group.came_back > 0 ? <CameBack words={`${group.came_back} ${CAME_BACK.words}`} /> : null}
    </span>
  )
}

/** Beside the state, not in the bar: a bug that came back may be open now or closed again. */
export function CameBack({ words = CAME_BACK.words }: { words?: string }) {
  return (
    <span className="inline-flex items-center gap-1 whitespace-nowrap font-medium tabular-nums text-danger-foreground" title="Opened again after it was closed" data-testid="came-back">
      <IconUndo size={14} /> {words}
    </span>
  )
}

function Mark({ state }: { state: GroupReportState }) {
  return state === 'fixing' ? <StatusMark status="running" size={12} /> : <StatusGlyph tone={TONE[state]} />
}

export function ReportSign({ state, status }: { state: GroupReportState; status: string }) {
  return (
    <span className={`inline-flex min-w-0 items-center gap-1.5 text-sm font-medium ${TONE_INK[TONE[state]]}`}>
      <Mark state={state} /> {state === 'guess' ? 'Signal' : statusLabel(status)}
    </span>
  )
}
