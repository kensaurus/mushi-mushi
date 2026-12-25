/** The Ops hub's marks: an icon for what an event is about, a severity shape for how bad it is. */
import { IconBell, IconBilling, IconReleases, IconReports, IconUndo } from '../icons'
import { StatusGlyph } from '../signal/StatusGlyph'
import type { OpsColumn, OpsEventMark as Mark } from '../../lib/opsView'

const ICON: Record<OpsColumn | 'refund', typeof IconBell> = { payments: IconBilling, releases: IconReleases, alerts: IconBell, bugs: IconReports, refund: IconUndo }
const TONE = { resolved: 'ok', urgent: 'danger', warn: 'warn' } as const

export function OpsColumnIcon({ column }: { column: OpsColumn | 'refund' }) {
  const Icon = ICON[column]
  return <Icon className="mr-1 inline size-3.5 shrink-0 align-[-2px]" />
}

export function OpsEventMark({ mark }: { mark: Mark }) {
  if (mark === 'resolved' || mark === 'urgent' || mark === 'warn') return <span className="mr-1 inline-block"><StatusGlyph tone={TONE[mark]} /></span>
  return <OpsColumnIcon column={mark} />
}
