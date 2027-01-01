/**
 * FILE: apps/admin/src/components/fixes/AllAppsFixes.tsx
 * PURPOSE: Fixes on a phone with "All apps" chosen: what needs you in every app, what is being worked on and
 *          what shipped, in one list (docs/execplans/console-on-the-phone.md item 4). One app is FixesQueuePage.
 */

import { useRef } from 'react'
import { useAllAppsNeedYou } from '../../lib/allAppsNeedYou'
import { FIXED_NAMES } from '../../lib/numberNames'
import { usePublishPageContext } from '../../lib/pageContext'
import { TOP_LINE_CLASS } from '../../lib/pageLayout'
import { PageHeaderBar } from '../PageHeaderBar'
import { PageLoadError } from '../PageLoadError'
import { TableSkeleton } from '../skeletons/TableSkeleton'
import { PaneBody } from '../split/PaneBody'
import { FreshnessPill } from '../ui'
import { AllAppsIncomplete, AllAppsRows, LOOK_ONLY, LOOK_ONLY_WORDS, nothingWaits } from './AllAppsRows'
import { beingWritten, needYou } from './FixGroup'

export function AllAppsFixes() {
  const { data, loading, error, reload, lastFetchedAt, isValidating } = useAllAppsNeedYou()
  const bodyRef = useRef<HTMLDivElement | null>(null)
  const listRef = useRef<HTMLDivElement | null>(null)
  usePublishPageContext({ route: '/fixes', title: 'Fixes · All apps', summary: data ? `${data.counts.needs_you} bugs need your decision in all apps` : 'Loading fixes…', questions: ['Which bug should I decide first?'] })
  return (
    <div className="flex min-h-0 w-full min-w-0 flex-1 flex-col" data-testid="mushi-page-fixes-all-apps">
      <div className={TOP_LINE_CLASS.panes}>
        <PageHeaderBar
          title="Fixes"
          strip="hub"
          helpTitle="About fixes"
          helpWhatIsIt="Every bug with a fix on the way in all your apps, in one list: what needs you first, then what a coding agent is writing, then what shipped."
          helpHowToUse="Tap a bug to open it. After you decide, the next one comes, whichever app it is in. Choose one app in the app list to see only its fixes."
        >
          <FreshnessPill at={lastFetchedAt} isValidating={isValidating} />
        </PageHeaderBar>
      </div>
      <PaneBody
        bodyRef={bodyRef}
        listRef={listRef}
        wide={false}
        instead={
          data ? null
            : error ? <PageLoadError error={error} resource="the fixes" onRetry={reload} />
              : loading ? <TableSkeleton rows={5} columns={3} label="Loading fixes" /> : null
        }
        id="fixes"
        listName="fix list"
        listTestId="fixes-queue-list"
        list={data ? (
          <>
            <div className="px-4"><AllAppsIncomplete data={data} onRetry={reload} /></div>
            <AllAppsRows tone="you" title="Needs you" words={needYou(data.counts.needs_you)} rows={data.needs_you} count={data.counts.needs_you} inRun empty={nothingWaits(data)} testId="fixes-queue-needs_you" />
            <AllAppsRows title={LOOK_ONLY} words={LOOK_ONLY_WORDS} rows={data.look_only} count={data.counts.look_only} testId="fixes-queue-look-only" />
            <AllAppsRows tone="fixing" title="Working on it" words={beingWritten(data.counts.working)} rows={data.working} count={data.counts.working} testId="fixes-queue-working" />
            <AllAppsRows tone="shipped" title={FIXED_NAMES.mushiFix30d} words={FIXED_NAMES.mushiFix30dWords} rows={data.done} count={data.counts.done} first={3} testId="fixes-queue-done" />
          </>
        ) : null}
        label="The selected fix"
        itemId={null}
        pane={null}
        paneTestId="fixes-side-pane"
      />
    </div>
  )
}
