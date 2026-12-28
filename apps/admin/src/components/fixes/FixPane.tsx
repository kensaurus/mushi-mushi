/**
 * FILE: apps/admin/src/components/fixes/FixPane.tsx
 * PURPOSE: One fix beside the queue, drawn as the bug it repairs (ADR 0169): how bad it is and where it stands on
 *          the ground, what is known about it, the fix that was written, and at the foot what to do now.
 *          The head and the foot are the queue's own row and stand at once; the bug itself is read when somebody
 *          stays on it, as beside the Bugs list.
 */

import { Link } from 'react-router-dom'
import { reportHeadline } from '../../lib/format'
import { queueLook, queueStatus, type FixQueueRow } from '../../lib/fixQueue'
import { bugTitle } from '../../lib/plainTitle'
import { BugAnswers, readBug } from '../bug/BugAnswers'
import { BugFold, BugLine } from '../bug/BugFold'
import { WhatNow } from '../bug/WhatNow'
import { BugGround } from '../ground/BugGround'
import { IconChevronRight } from '../icons'
import { Fact } from '../reports/BugFacts'
import type { ReportRow } from '../reports/types'
import { useReportPreview, useStayedOn } from '../reports/useReportPreview'
import { RelativeTime } from '../ui'
import { FixRowLine } from './FixRowLine'
import { FixRowAction } from './FixRowParts'
import { ProposedFix, proposedFixContent } from './ProposedFix'
import { canSayIfItWorks, TriedIt } from './TriedIt'

export function FixPane({ row, bugPath, projectId, gone, onChanged }: {
  row: FixQueueRow
  bugPath: string
  projectId: string | null
  /** It left the queue while it was being read: what it said stays, its buttons do not. */
  gone: boolean
  onChanged: () => void
}) {
  const state = row.bug_state
  const fix = row.attempt
  const content = proposedFixContent(fix)
  const title = row.title ? bugTitle(row.title, Number.POSITIVE_INFINITY) : 'Untitled bug'
  const stayed = useStayedOn(row.report_id)
  const preview = useReportPreview(stayed)
  const read = readBug(null, reportHeadline(title) || title, stayed ? preview : { ...preview, loading: true })
  const about = read.about
  const changed = fix?.files_changed?.length ? `${fix.files_changed.length} ${fix.files_changed.length === 1 ? 'file' : 'files'}${fix.lines_changed ? `, ${fix.lines_changed} lines` : ''}` : null
  return (
    <div className="flex min-w-0 grow flex-col" data-testid="fix-pane" data-fix={row.report_id}>
      <BugGround
        id="fixes"
        // The queue's row is newer than the read: where it stands and how bad it is come from there.
        bug={{ ...about, status: queueStatus(row), bug_state: state, severity: (row.severity ?? about?.severity ?? null) as ReportRow['severity'] }}
        look={queueLook(row)}
        sourceRead={about !== null}
        title={title}
        when={{ received: about?.created_at }}
      />
      <BugAnswers
        read={read}
        fix={content ? (
          <BugFold title={content === 'fix' ? 'Proposed fix' : 'Agent log'} hint={changed} open testId="fix-pane-fix">
            <ProposedFix attempt={fix} bare />
          </BugFold>
        ) : undefined}
      />
      {fix?.pr_url ? (
        <BugLine title="Pull request" testId="fix-pane-pr">
          <a href={fix.pr_url} target="_blank" rel="noreferrer" className="tap font-semibold text-fg underline underline-offset-2">
            {fix.pr_number ? `#${fix.pr_number}` : 'Open it'} ↗
          </a>
        </BugLine>
      ) : null}
      <BugFold title="Every detail" hint={row.at ? <>Changed <RelativeTime value={row.at} /></> : null} testId="fix-pane-details">
        <dl className="bug-facts">
          <Fact label="Merged">{fix?.merged_at ? <RelativeTime value={fix.merged_at} /> : null}</Fact>
          <Fact label="Changed">{changed}</Fact>
          <Fact label="Last change">{row.at ? <RelativeTime value={row.at} /> : null}</Fact>
        </dl>
      </BugFold>
      <Link to={bugPath} className="bug-fold bug-line hover:bg-ground-sage" data-testid="fix-pane-open-bug">
        <span className="bug-fold-title">Open the full report</span>
        <span className="bug-fold-hint"><IconChevronRight size={14} /></span>
      </Link>
      {gone ? (
        <WhatNow line={null}>
          <p role="status" className="text-sm text-fg" data-testid="fix-pane-gone">This fix is no longer in the list. Open the bug to see where it stands now.</p>
        </WhatNow>
      ) : (
        <WhatNow line={null}>
          <FixRowLine state={state} whole combined={row.combined} />
          {canSayIfItWorks(row) ? (
            <TriedIt key={row.report_id} reportId={row.report_id} projectId={projectId} bugPath={bugPath} stands={state.state} onChanged={onChanged} />
          ) : (
            <div className="flex flex-wrap items-center gap-2 empty:hidden">
              <FixRowAction row={row} bugPath={bugPath} projectId={projectId} onChanged={onChanged} primary inPane />
            </div>
          )}
        </WhatNow>
      )}
    </div>
  )
}
