/**
 * FILE: apps/admin/src/components/fixes/FixPane.tsx
 * PURPOSE: One fix beside the queue: its state, the bug's whole title, what happened, the one next step,
 *          then the proposed fix and its pull request. Drawn from the queue's own row, so it costs no read.
 *          The bug itself, with its evidence, is one link away.
 */

import { Link } from 'react-router-dom'
import { RelativeTime, SeverityPill } from '../ui'
import { bugTitle } from '../../lib/plainTitle'
import { queueRowLabel, wayOfFix, type FixQueueRow } from '../../lib/fixQueue'
import { TitleWithId } from '../TitleWithId'
import { BugWay } from '../signal/BugWay'
import { BugFactsBeside, Fact } from '../reports/BugFacts'
import { ProposedFix, proposedFixContent } from './ProposedFix'
import { BugStateBadge } from './BugStateBadge'
import { FixRowLine } from './FixRowLine'
import { FixRowAction } from './FixRowParts'

export function FixPane({ row, bugPath, projectId, gone, buttonAbove = null, onChanged }: {
  row: FixQueueRow
  bugPath: string
  projectId: string | null
  /** It left the queue while it was being read: what it said stays, its buttons do not. */
  gone: boolean
  /** Kenji's note over the page holds a filled button (ADR 0167): this fix's own, or another one's. */
  buttonAbove?: 'this' | 'other' | null
  onChanged: () => void
}) {
  const state = row.bug_state
  const fix = row.attempt
  const content = proposedFixContent(fix)
  const way = wayOfFix(row)
  return (
    <div className="flex min-w-0 flex-col gap-3" data-testid="fix-pane" data-fix={row.report_id}>
      <div className="flex min-w-0 flex-col gap-1">
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
          <BugStateBadge state={state.state} label={queueRowLabel(state)} className="font-semibold" />
          {row.severity ? <SeverityPill severity={row.severity} /> : null}
        </div>
        <h3 className="text-xl leading-7 font-semibold tracking-tight text-fg text-pretty wrap-break-word">
          {row.title ? <TitleWithId text={bugTitle(row.title, Number.POSITIVE_INFINITY)} /> : 'Untitled bug'}
        </h3>
      </div>

      {way ? <BugWay {...way} when={{ fixing: fix?.id ? row.at : null, live: state.live_since }} /> : null}
      <FixRowLine state={state} whole combined={row.combined} />
      {gone ? (
        <p role="status" className="text-sm text-fg-secondary" data-testid="fix-pane-gone">
          This fix is no longer in the list. Open the bug to see where it stands now.
        </p>
      ) : buttonAbove === 'this' ? null : (
        <div className="flex flex-wrap items-center gap-2 empty:hidden">
          <FixRowAction row={row} bugPath={bugPath} projectId={projectId} onChanged={onChanged} primary={buttonAbove === null} inPane />
        </div>
      )}

      <BugFactsBeside
        facts={
          <>
            <Fact label="Pull request">
              {fix?.pr_url ? (
                <a href={fix.pr_url} target="_blank" rel="noreferrer" className="underline-offset-2 hover:underline">
                  {fix.pr_number ? `#${fix.pr_number}` : 'Open it'} ↗
                </a>
              ) : null}
            </Fact>
            <Fact label="Merged">{fix?.merged_at ? <RelativeTime value={fix.merged_at} /> : null}</Fact>
            <Fact label="Changed">{fix?.files_changed?.length ? `${fix.files_changed.length} ${fix.files_changed.length === 1 ? 'file' : 'files'}${fix.lines_changed ? `, ${fix.lines_changed} lines` : ''}` : null}</Fact>
            <Fact label="Last change">{row.at ? <RelativeTime value={row.at} /> : null}</Fact>
          </>
        }
      >
        {content ? (
          <section className="border-t border-rule-subtle pt-3 @xl:border-t-0 @xl:pt-0">
            <h4 className="mb-1 text-sm font-semibold text-fg">{content === 'fix' ? 'Proposed fix' : 'Agent log'}</h4>
            <ProposedFix attempt={fix} bare />
          </section>
        ) : null}
        <Link to={bugPath} className="inline-flex min-h-8 items-center self-start text-sm font-semibold text-accent-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/60 max-sm:min-h-10" data-testid="fix-pane-open-bug">
          Open the bug<span aria-hidden="true" className="ml-1">›</span>
        </Link>
      </BugFactsBeside>
    </div>
  )
}
