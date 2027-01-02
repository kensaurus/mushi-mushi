/**
 * FILE: apps/admin/src/components/bug/SourceName.tsx
 * PURPOSE: Who or what sent a bug, as its own logo or picture and one name (lib/reportSourceKind). A
 *          report an agent or the team wrote says so, in the chip's words (lib/reporterLabel).
 */

import { REPORT_SOURCE_META, reportSourceKind, reportSourceLabel, type ReportSourceInput, type ReportSourceKind } from '../../lib/reportSourceKind'
import { reportChipLabel } from '../../lib/reporterLabel'
import { IconBell, IconEye, IconInfo, IconNote, IconSettings, IconUser } from '../icons'
import { BrandIcon } from '../ui/BrandIcon'

const ICON: Record<Exclude<ReportSourceKind, 'sentry'>, typeof IconUser> = {
  user: IconUser, alarm: IconBell, task: IconSettings, test: IconInfo, check: IconEye, backlog: IconNote,
}

export function SourceName({ report, className = '' }: { report: ReportSourceInput & { reporter_kind?: string | null }; className?: string }) {
  const kind = reportSourceKind(report)
  const Icon = kind === 'sentry' ? null : ICON[kind]
  return (
    <span className={`inline-flex min-w-0 items-center gap-1.5 text-sm font-medium text-fg ${className}`} title={REPORT_SOURCE_META[kind].hint} data-testid="bug-source" data-source-kind={kind}>
      {Icon ? <Icon size={16} /> : <BrandIcon brand="sentry" mono decorative size={16} />}
      {(kind === 'user' ? reportChipLabel(report.reporter_kind) : null) ?? reportSourceLabel(report)}
    </span>
  )
}
