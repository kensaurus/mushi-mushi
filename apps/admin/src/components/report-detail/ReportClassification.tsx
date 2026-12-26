import { BrandName, modelBrand } from '../ui/titleIcons'
import { modelWords } from '../../lib/modelWords'
import type { ReactNode } from 'react'
import {
  ImageZoom,
  InfoHint,
  Tooltip,
  Badge,
  ProseBlock,
} from '../ui'
import { roundLongDecimals } from '../../lib/format'
import {
  CATEGORY_LABELS,
  severityLabel,
} from '../../lib/tokens'
import { reportEvidence } from '../../lib/assessment'
import { EvidenceLadder } from '../evidence/EvidenceLadder'
import { IconCamera, IconIntelligence } from '../icons'
import { useFreshScreenshot } from '../../lib/useFreshScreenshot'
import { summaryPlace } from './summaryPlace'
import type { ReportDetail } from './types'
import { isSampleModel, SAMPLE_EXPLANATION_LABEL } from '../../lib/reportInternals'
import { severityTone } from '../../lib/chipTone'
import { hasBreakdown } from '../../lib/experienceView'

export function ClassificationFields({ report, showInternals = false, summaryAbove = false }: { report: ReportDetail; showInternals?: boolean; /** The title card says the summary. */ summaryAbove?: boolean }) {
  const reproductionHint = (report.stage1_classification as { reproductionHint?: string } | null)?.reproductionHint
  const categoryLabel = CATEGORY_LABELS[report.category] ?? report.category
  const severityText = report.severity ? severityLabel(report.severity) : 'Unset'
  // ADR 0133: how much evidence there is, in words. The model's own confidence is never shown.
  const evidence = reportEvidence(report)

  // One level of card (sweep 2026-11-18): the section is the card, so its
  // facts are plain rows, not boxes inside it. The summary shows here only
  // when no other place on the page shows it (summaryPlace).
  const showSummary = Boolean(report.summary) && !summaryAbove && summaryPlace(report) === 'classification'
  // Review r3 P1-4: when the report shows how it broke (the strip above), the category says the
  // same thing more coarsely, so it drops to a small last row; without a breakdown it leads.
  const categoryAside = hasBreakdown(report)
  const categoryHint = 'Coarse-grained type assigned by the Stage-1 classifier.'
  return (
    <>
      <dl
        // mushi-mushi-allowlist: label / value rows, the value column may shrink to 0
        className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 gap-y-1.5 text-xs"
        data-testid="classification-rows"
      >
        {!categoryAside && (
          <ClassRow label="Category" hint={categoryHint}>
            <Badge>{categoryLabel}</Badge>
          </ClassRow>
        )}
        <ClassRow label="Severity" hint="Estimated user impact, used to drive routing and SLA.">
          {report.severity ? (
            <Badge tone={severityTone(report.severity).tone} icon={severityTone(report.severity).glyph}>{severityText}</Badge>
          ) : (
            <span className="text-fg-muted">Unset</span>
          )}
        </ClassRow>
        <ClassRow label="Evidence" hint="How much Mushi Mushi saw: a guess, one kind of sign, two kinds that agree, reproduced, or confirmed live. Below reproduced, read it as provisional.">
          <EvidenceLadder value={evidence} testId="classification-evidence" />
        </ClassRow>
        {report.component && (
          <ClassRow label="Component" hint="The UI component or code area the LLM believes is responsible.">
            <code className="break-all font-mono text-2xs text-fg-secondary">{report.component}</code>
          </ClassRow>
        )}
        {reproductionHint && (
          <ClassRow label="How to reproduce">
            <span className="text-fg-secondary">{reproductionHint}</span>
          </ClassRow>
        )}
        {categoryAside && (
          <ClassRow label="Category" hint={`${categoryHint} How it broke, above, says more.`}>
            <span className="text-2xs text-fg-muted" data-testid="classification-category-aside">{categoryLabel}</span>
          </ClassRow>
        )}
      </dl>

      {showSummary && (
        <div className="mt-2 border-t border-edge-subtle pt-2" data-testid="classification-summary">
          <p className="mb-0.5 flex items-center gap-1 text-xs font-semibold text-fg-secondary">
            <IconIntelligence className="text-info" /> LLM summary
          </p>
          <ProseBlock value={roundLongDecimals(report.summary ?? '')} mode="auto" />
        </div>
      )}

      <ModelFooter model={report.stage1_model} latency={report.stage1_latency_ms} showInternals={showInternals} />
    </>
  )
}

function ClassRow({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <>
      <dt className="inline-flex items-center gap-1 whitespace-nowrap font-medium text-fg-muted">
        {label}
        {hint ? <InfoHint content={hint} /> : null}
      </dt>
      <dd className="min-w-0">{children}</dd>
    </>
  )
}

/**
 * Which model sorted the bug and how long it took: pipeline detail, for
 * operator accounts. Everyone else sees nothing here, except on the sample
 * report, which says plainly that its explanation was written in advance.
 */
function ModelFooter({ model, latency, showInternals }: { model: string | null; latency: number | null; showInternals: boolean }) {
  if (isSampleModel(model)) {
    return <p className="mt-2 border-t border-edge-subtle pt-2 text-xs text-fg-muted">{SAMPLE_EXPLANATION_LABEL}</p>
  }
  if (!showInternals) return null
  if (!model && latency == null) return null
  return (
    <div className="mt-2 flex flex-wrap items-center gap-1.5 border-t border-edge-subtle pt-2">
      {model && (
        <span className="inline-flex min-w-0 max-w-full items-center gap-1 rounded-sm bg-surface-overlay/35 px-1.5 py-px text-2xs">
          <span className="shrink-0 text-3xs font-semibold text-fg-secondary">Model</span>
          <span className="min-w-0 truncate text-fg-secondary" title={model}><BrandName brand={modelBrand(model)} size={12} truncate>{modelWords(model)}</BrandName></span>
        </span>
      )}
      {latency != null && (
        <Tooltip content="End-to-end classification latency (Stage-1 only).">
          <Badge tone="neutral" className="tabular-nums cursor-help">
            <span className="text-3xs font-semibold text-fg-secondary not-italic font-sans">Latency</span>
            {latency.toLocaleString()} ms
          </Badge>
        </Tooltip>
      )}
    </div>
  )
}

/**
 * ScreenshotHero — the user-captured screenshot, full width. The screenshot is
 * the single most useful piece of triage evidence (2026-04-19), so it is the
 * first row of the bug page's Evidence area and starts open. The row is its
 * frame: no box of its own (ADR 0147 §1).
 */
export function ScreenshotHero({ url, reportId, className = '' }: { url: string; reportId: string; className?: string }) {
  // The link lasts an hour: a failed load asks for a fresh one, once.
  const { src, onError } = useFreshScreenshot(reportId, url)
  if (!src) return null
  return (
    <figure className={`overflow-hidden ${className}`}>
      <ImageZoom
        src={src}
        onError={onError}
        alt="Bug report screenshot"
        thumbClassName="block w-full max-h-96 object-cover object-top"
      />
      <figcaption className="flex items-center gap-1.5 pt-1.5 text-2xs text-fg-faint">
        <IconCamera />
        <span>What the reporter saw. Press it to zoom.</span>
      </figcaption>
    </figure>
  )
}

/** @deprecated Import from `components/ui` — re-exported for back-compat. */
export { EmptySectionMessage } from '../ui/empty-section-message'
