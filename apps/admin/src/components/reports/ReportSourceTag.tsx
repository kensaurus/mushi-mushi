/**
 * FILE: apps/admin/src/components/reports/ReportSourceTag.tsx
 * PURPOSE: One small tag naming where a bug came from (lib/reportSourceKind.ts),
 *          with a glyph so it never relies on colour. Dense: a 2xs label with
 *          a hairline border, the same weight as the row's other chips.
 */

import { REPORT_SOURCE_META, reportSourceKind, reportSourceLabel, type ReportSourceInput } from '../../lib/reportSourceKind'
import { Badge } from '../ui'
import { reportChipLabel } from '../../lib/reporterLabel'
import { Sign } from '../signal/Sign'

/**
 * `reporterKind` (the bug page, review r4 P2-10): a report from the widget or SDK names who sent it
 * through reporterLabel.ts's words ("From your team"), so the chip, the Reporter row and the Felt strip
 * say the same.
 */
export function ReportSourceTag({ report, className = '', reporterKind }: { report: ReportSourceInput; className?: string; reporterKind?: string | null }) {
  const kind = reportSourceKind(report)
  const meta = REPORT_SOURCE_META[kind]
  const who = kind === 'user' ? reportChipLabel(reporterKind) : null
  return (
    <Badge
      className={`inline-flex shrink-0 items-center gap-1 text-2xs font-medium leading-tight ${meta.tone} ${className}`}
      title={meta.hint}
      data-testid="report-source-tag"
      data-source-kind={kind}
    >
      <Sign char={meta.glyph} />
      <span data-word="">{who ?? reportSourceLabel(report)}</span>
    </Badge>
  )
}
