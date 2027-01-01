/**
 * FILE: apps/admin/src/components/home/AllAppsHome.tsx
 * PURPOSE: Home on a phone with "All apps" chosen: what you just decided, what needs you in every app, what
 *          is being worked on, what shipped today (docs/execplans/console-on-the-phone.md item 4). The
 *          numbers and health of one app are on that app's Home (DashboardPage).
 */

import { Link } from 'react-router-dom'
import { shippedToday, useAllAppsNeedYou } from '../../lib/allAppsNeedYou'
import { useAuth } from '../../lib/auth'
import { isReadOnlyRole } from '../../lib/orgPermissions'
import { usePublishPageContext } from '../../lib/pageContext'
import { PAGE_CONTENT_STACK } from '../../lib/pageLayout'
import { useActiveOrgRole } from '../../lib/useActiveOrgRole'
import { CONNECTIONS_VIEW_HREF, useConnectionsAttention } from '../connections/ConnectionsView'
import { AllAppsIncomplete, AllAppsRows, LOOK_ONLY, LOOK_ONLY_WORDS, nothingWaits } from '../fixes/AllAppsRows'
import { beingWritten, needYou } from '../fixes/FixGroup'
import { IconChevronRight } from '../icons'
import { PageHeaderBar } from '../PageHeaderBar'
import { PageLoadError } from '../PageLoadError'
import { StatusMark } from '../signal/StatusMark'
import { TableSkeleton } from '../skeletons/TableSkeleton'
import { FreshnessPill, RefreshIconButton } from '../ui'
import { AllowanceRow } from './AllowanceRow'
import { NoticeOffer } from './NoticeOffer'
import { RunDone } from './RunDone'

/** Enough to start; the whole list is one tap away on Fixes. */
const FIRST = 5

export function AllAppsHome() {
  const { data, error, reload, lastFetchedAt, isValidating } = useAllAppsNeedYou()
  const attention = useConnectionsAttention()
  const { user } = useAuth()
  // The team's role: the app opened last says nothing about the others in this list.
  const { role } = useActiveOrgRole()
  usePublishPageContext({ route: '/dashboard', title: 'Home · All apps', summary: data ? `${data.counts.needs_you} bugs need your decision in all apps` : 'Loading Home…', questions: ['What needs me first?'] })
  const today = data ? shippedToday(data) : null
  return (
    <div className={PAGE_CONTENT_STACK} data-testid="mushi-page-home-all-apps">
      <PageHeaderBar
        title="Home"
        helpTitle="About Home"
        helpWhatIsIt="What needs you in all your apps, in one list, then what is being worked on and what shipped today."
        helpHowToUse="Tap a bug to open it. After you decide, the next one comes. Choose one app in the app list to see how that app is doing."
      >
        <FreshnessPill at={lastFetchedAt} isValidating={isValidating} />
        <RefreshIconButton onClick={() => void reload()} loading={isValidating} label="Refresh Home" showWord />
      </PageHeaderBar>
      <RunDone />
      {attention ? (
        <Link to={CONNECTIONS_VIEW_HREF} className="notice flex min-h-11 items-center gap-2 text-sm font-medium text-fg" data-testid="home-connections-attention">
          <StatusMark status="failed" size={12} />
          <span className="min-w-0 flex-1">{attention}</span>
          <IconChevronRight size={14} className="shrink-0 text-fg-muted" />
        </Link>
      ) : null}
      <AllowanceRow />
      {data ? (
        <>
          <AllAppsIncomplete data={data} onRetry={reload} />
          <div className="layout-section"><div className="panel-bleed -my-3">
            <AllAppsRows tone="you" title="Needs you" words={needYou(data.counts.needs_you)} rows={data.needs_you} count={data.counts.needs_you} first={FIRST} moreAt="/fixes" inRun empty={nothingWaits(data)} testId="home-all-needs-you" />
          </div></div>
          {user?.id && role && !isReadOnlyRole(role) ? <NoticeOffer userId={user.id} newDevice={data.counts.done > 0} /> : null}
          {data.counts.look_only > 0 ? (
            <div className="layout-section"><div className="panel-bleed -my-3">
              <AllAppsRows title={LOOK_ONLY} words={LOOK_ONLY_WORDS} rows={data.look_only} count={data.counts.look_only} first={FIRST} moreAt="/fixes" testId="home-all-look-only" />
            </div></div>
          ) : null}
          {data.counts.working > 0 ? (
            <div className="layout-section"><div className="panel-bleed -my-3">
              <AllAppsRows tone="fixing" title="Working on it" words={beingWritten(data.counts.working)} rows={data.working} count={data.counts.working} first={FIRST} moreAt="/fixes" testId="home-all-working" />
            </div></div>
          ) : null}
          {today && today.rows.length > 0 ? (
            <div className="layout-section"><div className="panel-bleed -my-3">
              <AllAppsRows tone="shipped" title="Shipped today" words="shipped today" rows={today.rows} count={today.rows.length} orMore={today.more} testId="home-all-shipped" />
            </div></div>
          ) : null}
        </>
      ) : error ? (
        <PageLoadError error={error} onRetry={reload} resource="Home" endpoint="/v1/admin/needs-you" />
      ) : (
        <TableSkeleton rows={5} columns={3} label="Loading Home" />
      )}
    </div>
  )
}
