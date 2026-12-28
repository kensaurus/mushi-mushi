/**
 * FILE: apps/admin/src/components/bug/SourceName.tsx
 * PURPOSE: Who or what sent a bug, as its own logo or picture and one name (lib/reportSourceKind).
 */

import { REPORT_SOURCE_META, reportSourceKind, reportSourceLabel, type ReportSourceInput, type ReportSourceKind } from '../../lib/reportSourceKind'
import { IconBell, IconEye, IconInfo, IconNote, IconSettings, IconUser } from '../icons'
import { BrandIcon } from '../ui/BrandIcon'

const ICON: Record<Exclude<ReportSourceKind, 'sentry'>, typeof IconUser> = {
  user: IconUser, alarm: IconBell, task: IconSettings, test: IconInfo, check: IconEye, backlog: IconNote,
}

export function SourceName({ report, className = '' }: { report: ReportSourceInput; className?: string }) {
  const kind = reportSourceKind(report)
  const Icon = kind === 'sentry' ? null : ICON[kind]
  return (
    <span className={`inline-flex min-w-0 items-center gap-1.5 text-sm font-medium text-fg ${className}`} title={REPORT_SOURCE_META[kind].hint} data-testid="bug-source" data-source-kind={kind}>
      {Icon ? <Icon size={16} /> : <BrandIcon brand="sentry" mono decorative size={16} />}
      {reportSourceLabel(report)}
    </span>
  )
}
