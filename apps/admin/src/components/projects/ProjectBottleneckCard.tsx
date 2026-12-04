/**
 * FILE: apps/admin/src/components/projects/ProjectBottleneckCard.tsx
 * PURPOSE: Human-readable alert when a project has a PDCA bottleneck.
 *          No stage letter before the headline: a lone "D" (for the Do stage) read as a stray
 *          glyph or a grade (owner, 2026-12-04). The headline already says what is stuck.
 */

import type { PdcaStageId } from '../../lib/pdca'
import { trackerIdLast } from '../../lib/format'
import {
  bottleneckActionLabel,
  bottleneckDeepLink,
  bottleneckHumanHeadline,
  bottleneckHumanHint,
} from '../../lib/pdcaBottleneck'
import { HumanActionAlert, type HumanActionPreviewItem } from '../HumanActionAlert'

interface FailedFixPreview {
  id: string
  report_id: string
  error_head: string | null
  report_title: string | null
}

export interface ProjectBottleneckCardProps {
  projectId: string
  stage: PdcaStageId
  label: string
  count?: number | null
  failedFixesPreview?: FailedFixPreview[]
  compact?: boolean
}

export function ProjectBottleneckCard({
  projectId,
  stage,
  label,
  count,
  failedFixesPreview,
  compact = false,
}: ProjectBottleneckCardProps) {
  const ctx = { stage, label, count }
  const blockTone =
    stage === 'do' && label.includes('retry')
      ? 'warn'
      : stage === 'plan'
        ? 'info'
        : 'warn'

  const preview: HumanActionPreviewItem[] = (failedFixesPreview ?? []).slice(0, 3).map((fix) => ({
    id: fix.id,
    title: trackerIdLast(fix.report_title?.trim() ?? '') || `Report ${fix.report_id.slice(0, 8)}…`,
    subtitle: fix.error_head,
    href: `/fixes?project=${encodeURIComponent(projectId)}&status=failed#fix-${fix.id}`,
  }))

  return (
    <HumanActionAlert
      tone={blockTone}
      compact={compact}
      headline={bottleneckHumanHeadline(ctx)}
      hint={bottleneckHumanHint(ctx)}
      actionLabel={bottleneckActionLabel(ctx)}
      actionHref={bottleneckDeepLink(stage, projectId, label)}
      preview={preview}
    />
  )
}
