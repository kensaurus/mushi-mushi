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
 * changed, CI conclusion, judge verdict, close time) and, when it was merged over a hold, why and what the
 * AI review still asked for. No new data — this
 * composes fields already on `ReportDetail`.
 */

import { RelativeTime, Badge } from '../ui'
import { Details } from '../ui/Details'
import { ActionPill, InlineProof } from './ReportSurface'
import type { ReportDetail, ReportFixAttempt } from './types'
import { prStateTone } from '../../lib/chipTone'
import { shippedInPr } from '../../lib/shippedIn'
import { foldForAttempt, foldTrailText } from '../../lib/foldView'
import { useFreshScreenshot } from '../../lib/useFreshScreenshot'
import { fixAgentInSentence } from '../../lib/fixAgentName'

type OpenPoint = NonNullable<NonNullable<ReportFixAttempt['merge_override']>['points']>[number]

const POINT_WORD: Record<OpenPoint['kind'], string> = { decision: 'Needed a decision', blocker: 'Blocker', major: 'Major', minor: 'Minor', removes: 'Takes away' }

/** What the AI review still asked for when somebody merged over it: one or two in the open, more behind one press. */
function OpenPoints({ points }: { points: readonly OpenPoint[] }) {
  const title = points.length === 1 ? '1 point of the AI review was still open' : `${points.length} points of the AI review were still open`
  const list = (
    <ul className="space-y-1 text-xs text-fg-secondary" aria-label={title}>
      {points.map((p, i) => (
        <li key={i} className="wrap-break-word"><span className="font-medium text-fg">{POINT_WORD[p.kind]}:</span> {p.text}</li>
      ))}
    </ul>
  )
  if (points.length > 2) return <Details summary={title} className="mt-1 text-xs" testId="merge-override-points">{list}</Details>
  return <div className="mt-1 text-xs" data-testid="merge-override-points"><p className="mb-1 text-fg-secondary">{title}</p>{list}</div>
}

interface Props {
  report: ReportDetail
  className?: string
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
  // The fold note is about one fix's PR (from_pr_number), never a later fix's (review r3 P1-1).
  const fold = foldForAttempt(report.custom_metadata, fix)
  const folded = !via && fix.pr_state === 'closed' && fold ? fold.number : null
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
      className={`layout-section motion-safe:animate-mushi-fade-in ${className}`}
    >
      <header className="mb-2 flex items-baseline justify-between">
        <h3 className="text-sm font-semibold text-fg">
          Before → After
        </h3>
        <span className="text-2xs text-fg-muted">as reported, then after the fix</span>
      </header>

      {/* Two columns split by a hairline, not two boxes in the card (ADR 0081: no card-in-card).
          On a phone they stack, split by a hairline across. */}
      <div className="grid divide-edge-subtle max-sm:divide-y sm:grid-cols-2 sm:divide-x">
        {/* BEFORE — capture-time evidence */}
        <div className="min-w-0 max-sm:pb-3 sm:pr-4" data-testid="before-after-before">
          <div className="mb-1.5 flex items-baseline justify-between gap-2">
            <span className="text-xs font-semibold text-fg">Before</span>
            <span className="text-2xs text-fg-muted">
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
            {report.severity && <Badge>severity: {report.severity}</Badge>}
            <Badge>{report.category}</Badge>
            {errorCount > 0 && (
              <Badge tone="danger">
                {errorCount} console error{errorCount === 1 ? '' : 's'}
              </Badge>
            )}
          </div>
        </div>

        {/* AFTER — the fix outcome */}
        <div className="min-w-0 max-sm:pt-3 sm:pl-4" data-testid="before-after-after">
          <div className="mb-1.5 flex items-baseline justify-between gap-2">
            <span className="text-xs font-semibold text-fg">After</span>
            {closedAt && (
              <span className="text-2xs text-fg-muted">
                <RelativeTime value={closedAt} />
              </span>
            )}
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            {batch != null ? (
              <Badge tone={via ? 'ok' : 'neutral'}>
                {foldTrailText(fix.pr_number, batch, { shipped: Boolean(via), fold })}
              </Badge>
            ) : prState ? (
              <Badge tone={prStateTone(prState)}>PR {prState}</Badge>
            ) : null}
            {ci && (
              <Badge tone={ci === 'success' ? 'ok' : 'danger'}>
                CI {ci.replace(/_/g, ' ')}
              </Badge>
            )}
            {judge?.judge_score != null && (
<Badge tone={judge.classification_agreed === false ? 'danger' : 'ok'}>
                Review {(judge.judge_score * 100).toFixed(0)}%
              </Badge>
            )}
          </div>
          {fix.merge_override ? (
            <p className="mt-1.5 wrap-break-word text-xs text-fg-secondary" data-testid="merge-override">
              <span className="font-medium text-fg">{fix.merge_override.said}</span>
              {` on ${new Date(fix.merge_override.at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}`}
              {`: ${fix.merge_override.reason ?? 'no reason was stored.'}`}
            </p>
          ) : null}
          {fix.merge_override?.points?.length ? <OpenPoints points={fix.merge_override.points} /> : null}
          <div className="mt-1.5">
            <InlineProof>
              {fix.files_changed?.length
                ? `${fix.files_changed.length} file${fix.files_changed.length === 1 ? '' : 's'} changed${
                    fix.lines_changed != null ? `, ${fix.lines_changed} lines` : ''
                  }${fixAgentInSentence(fix) ? ` — via ${fixAgentInSentence(fix)}` : ''}`
                : fixAgentInSentence(fix)
                  ? `Fix drafted via ${fixAgentInSentence(fix)}`
                  : 'Fix attempt recorded'}
            </InlineProof>
          </div>
          {judge?.judge_reasoning?.trim() && (
            <p className="mt-1 text-xs text-fg-secondary line-clamp-3">{judge.judge_reasoning.trim()}</p>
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
            {fix.branch && <Badge>{fix.branch}</Badge>}
          </div>
        </div>
      </div>
    </section>
  )
}
