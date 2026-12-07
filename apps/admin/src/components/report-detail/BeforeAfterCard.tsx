/**
 * FILE: apps/admin/src/components/report-detail/BeforeAfterCard.tsx
 * PURPOSE: Side-by-side "Before → After" panel for a report that has a fix
 * attempt. Answers the question triagers and reporters keep asking — "what
 * did the app look like when this was filed, and what actually changed?" —
 * on one surface instead of scattering it across screenshot hero, fix panel,
 * judge card, and CI cell.
 *
 * BEFORE = capture-time evidence (screenshot, severity/category, error count,
 * reported time). AFTER = the fix outcome (PR state + link, files/lines
 * changed, CI conclusion, judge verdict, close time). No new data — this
 * composes fields already on `ReportDetail`.
 */

import { RelativeTime, Badge } from '../ui'
import { ActionPill, InlineProof } from './ReportSurface'
import type { ReportDetail, ReportFixAttempt } from './types'
import { CHIP_TONE, prStateChipTone } from '../../lib/chipTone'
import { shippedInPr } from '../../lib/shippedIn'
import { useFreshScreenshot } from '../../lib/useFreshScreenshot'

interface Props {
  report: ReportDetail
  className?: string
}

function Chip({ tone, children }: { tone?: string; children: React.ReactNode }) {
  return (
    <Badge
      className={`inline-flex items-center rounded-sm px-1.5 py-0.5 text-3xs font-mono ${
        tone ?? 'border border-edge-subtle bg-surface-overlay/40 text-fg-muted'
      }`}
    >
      {children}
    </Badge>
  )
}

export function BeforeAfterCard({ report, className = '' }: Props) {
  // The link lasts an hour: a failed load asks for a fresh one, once.
  const shot = useFreshScreenshot(report.id, report.screenshot_url)
  const fix: ReportFixAttempt | undefined = report.fix_attempts?.[0]
  // Only render once there is an "after" to show — a PR, a finished attempt,
  // or a closed loop. A report that is still just classified has no after side.
  const status = report.status?.toLowerCase() ?? ''
  const hasAfter = Boolean(fix?.pr_url) || status === 'fixed' || status === 'verified'
  if (!fix || !hasAfter) return null

  const errorCount = (report.console_logs ?? []).filter((l) => l.level === 'error').length
  // Its own PR closed and the change went out in a batch PR (linked, or folded and waiting, F8).
  // The closed PR's CI result is about a PR nobody merges, so it is left out (console walk
  // 2026-12-04, report page gap A: "PR merged" and a red "CI failed" beside "shipped in #1698").
  const via = shippedInPr(fix)
  const foldNum = (report.custom_metadata?.folded_into as { pr_number?: unknown } | undefined)?.pr_number
  const folded = !via && fix.pr_state === 'closed' && typeof foldNum === 'number' ? foldNum : null
  const batch = via?.number ?? folded
  const ci = batch == null ? fix.check_run_conclusion?.toLowerCase() ?? null : null
  const judge = report.judge_eval ?? null
  // Never "merged" unless it merged: a fix closed by hand with no PR has no PR state to show.
  const prState = fix.pr_state ?? (fix.merged_at ? 'merged' : fix.pr_url ? 'open' : null)
  // A merged PR's After time is its merge (F3, user-walk 2026-12-06: "After: 3 hours ago, PR merged"
  // for a merge made minutes earlier; completed_at is when the agent finished and opened the PR).
  const closedAt = (prState === 'merged' ? fix.merged_at ?? fix.shipped_at : null) ?? fix.completed_at ?? fix.check_run_updated_at ?? null

  return (
    <section
      aria-label="Before and after this fix"
      // mushi-mushi-allowlist: hand-rolled surface (cn/template; not Card tile)
      className={`mb-3 rounded-lg border border-edge-subtle bg-surface-raised/30 p-3 motion-safe:animate-mushi-fade-in ${className}`}
    >
      <header className="mb-2 flex items-baseline justify-between">
        <h3 className="text-sm font-semibold text-fg">
          Before → After
        </h3>
        <span className="text-3xs text-fg-faint">as reported vs. after the fix</span>
      </header>

      {/* Two columns split by a hairline, not two boxes in the card (ADR 0081: no card-in-card).
          On a phone they stack, split by a hairline across. */}
      <div className="grid divide-edge-subtle max-sm:divide-y sm:grid-cols-2 sm:divide-x">
        {/* BEFORE — capture-time evidence */}
        <div className="min-w-0 max-sm:pb-3 sm:pr-4" data-testid="before-after-before">
          <div className="mb-1.5 flex items-baseline justify-between gap-2">
            <span className="text-2xs font-semibold text-danger">Before</span>
            <span className="text-3xs text-fg-faint">
              reported <RelativeTime value={report.created_at} />
            </span>
          </div>
          {shot.src && (
            <a
              href={shot.src}
              target="_blank"
              rel="noopener noreferrer"
              className="mb-2 block max-h-36 overflow-hidden rounded-sm border border-edge-subtle hover:border-brand/50 motion-safe:transition-opacity"
              title="Open capture-time screenshot"
            >
              <img
                src={shot.src}
                onError={shot.onError}
                alt="Screenshot captured when the bug was reported"
                loading="lazy"
                className="w-full object-cover object-top"
              />
            </a>
          )}
          <p className="line-clamp-3 wrap-break-word text-xs text-fg-secondary" title={report.summary || report.description || undefined}>
            {report.summary || report.description}
          </p>
          <div className="mt-1.5 flex items-center gap-2 flex-wrap">
            {report.severity && <Chip>severity: {report.severity}</Chip>}
            <Chip>{report.category}</Chip>
            {errorCount > 0 && (
              <Chip tone={CHIP_TONE.danger}>
                {errorCount} console error{errorCount === 1 ? '' : 's'}
              </Chip>
            )}
          </div>
        </div>

        {/* AFTER — the fix outcome */}
        <div className="min-w-0 max-sm:pt-3 sm:pl-4" data-testid="before-after-after">
          <div className="mb-1.5 flex items-baseline justify-between gap-2">
            <span className="text-2xs font-semibold text-ok">After</span>
            {closedAt && (
              <span className="text-3xs text-fg-faint">
                <RelativeTime value={closedAt} />
              </span>
            )}
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            {batch != null ? (
              <Chip tone={via ? CHIP_TONE.ok : undefined}>
                {fix.pr_number ? `PR #${fix.pr_number} ` : 'Its PR '}closed, folded into #{batch}
                {via ? ' (merged)' : ' (not merged yet)'}
              </Chip>
            ) : prState ? (
              <Chip tone={prStateChipTone(prState)}>PR {prState}</Chip>
            ) : null}
            {ci && (
              <Chip tone={ci === 'success' ? CHIP_TONE.ok : CHIP_TONE.danger}>
                CI {ci.replace(/_/g, ' ')}
              </Chip>
            )}
            {judge?.judge_score != null && (
              <Chip
                tone={
                  judge.classification_agreed === false
                    ? CHIP_TONE.danger
                    : CHIP_TONE.ok
                }
              >
                Review {(judge.judge_score * 100).toFixed(0)}%
              </Chip>
            )}
          </div>
          <div className="mt-1.5">
            <InlineProof>
              {fix.files_changed?.length
                ? `${fix.files_changed.length} file${fix.files_changed.length === 1 ? '' : 's'} changed${
                    fix.lines_changed != null ? `, ${fix.lines_changed} lines` : ''
                  }${fix.agent ? ` — via ${fix.agent}` : ''}`
                : fix.agent
                  ? `Fix drafted via ${fix.agent}`
                  : 'Fix attempt recorded'}
            </InlineProof>
          </div>
          {judge?.judge_reasoning?.trim() && (
            <p className="mt-1 text-3xs text-fg-muted line-clamp-3">{judge.judge_reasoning.trim()}</p>
          )}
          <div className="mt-1.5 flex items-center gap-2 flex-wrap">
            {via?.url && (
              <ActionPill href={via.url} tone="brand">
                Batch PR #{via.number} ↗
              </ActionPill>
            )}
            {fix.pr_url && (
              <ActionPill href={fix.pr_url} tone={via ? undefined : 'brand'}>
                {fix.pr_number ? `PR #${fix.pr_number}` : 'Review PR'} ↗
              </ActionPill>
            )}
            {fix.branch && <Chip>{fix.branch}</Chip>}
          </div>
        </div>
      </div>
    </section>
  )
}
