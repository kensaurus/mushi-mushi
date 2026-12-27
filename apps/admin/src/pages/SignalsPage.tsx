// mushi-mushi-allowlist: a page of panes (pageFrameForPath): Layout adds no padding here, so there is no stack root; each pane pads itself with PANE_PAD
/**
 * FILE: apps/admin/src/pages/SignalsPage.tsx
 * PURPOSE: Signals, a page of its own at /signals (owner's review r4, 2026-12-15, P2-11b). The
 *          sidebar's Signals row opened /reports?view=signals, headed "Bugs", and /signals was a 404.
 *          The list itself is unchanged (components/reports/SignalsList.tsx, ADR 0075 §7): guesses
 *          nobody reported, which a person promotes to Bugs or dismisses; each leaves after 14 days.
 *          /reports?view=signals redirects here (ReportsPage).
 */

import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { PANE_PAD, TOP_LINE_CLASS } from '../lib/pageLayout'
import { NoAppState, useAppPresence } from '../components/NoAppState'
import { usePageData } from '../lib/usePageData'
import { useSetupStatus } from '../lib/useSetupStatus'
import { useActiveProjectId } from '../components/ProjectSwitcher'
import { combinedFetchScope, useProjectScopeMode } from '../lib/projectScope'
import { PageHeaderBar } from '../components/PageHeaderBar'
import { SegmentedControl } from '../components/ui'
import { SignalsList } from '../components/reports/SignalsList'
import { EMPTY_REPORTS_STATS, type ReportsStats } from '../components/reports/ReportsStatsTypes'
import { usePublishPageContext } from '../lib/pageContext'
import { usePageCopy } from '../lib/copy'

export function SignalsPage() {
  const navigate = useNavigate()
  const copy = usePageCopy('/signals')
  const activeProjectId = useActiveProjectId()
  const allApps = useProjectScopeMode() === 'all'
  const fetchScope = combinedFetchScope(allApps ? 'all' : 'project')
  const setup = useSetupStatus(activeProjectId)
  const apps = useAppPresence()
  // All apps reads every team's signals; the app list is only this team's.
  const noApps = !allApps && apps === 'none'
  const projectName = setup.activeProject?.project_name ?? null
  const stats = usePageData<ReportsStats>(allApps ? '/v1/admin/reports/stats?apps=all' : '/v1/admin/reports/stats', { deps: [fetchScope], scope: fetchScope })
  // No app, no number: a kept or wider count beside "No apps yet" would be another workspace's.
  // The list groups guesses by cause; once it is read, the tab counts the same rows.
  const [listed, setListed] = useState<number | null>(null)
  const openSignals = noApps ? undefined : (listed ?? (stats.data ?? EMPTY_REPORTS_STATS).openSignals)
  // The browser tab names the page (re-check 2026-12-01, N6).
  usePublishPageContext({
    route: '/signals',
    title: allApps ? 'Trouble nobody reported · All apps' : projectName ? `Trouble nobody reported · ${projectName}` : 'Trouble nobody reported',
    summary: stats.loading || (listed == null && !stats.data) ? undefined : (openSignals ?? 0) > 0 ? `${openSignals} on the list now` : 'Nothing on the list now',
  })
  return (
    <div className="flex min-h-0 w-full min-w-0 flex-1 flex-col" data-testid="mushi-page-signals">
      <div className={TOP_LINE_CLASS.panes}>
      <PageHeaderBar
        title={copy?.title ?? 'Trouble nobody reported'}
        strip={
          <SegmentedControl
            appearance="tabs"
            value="signals"
            onChange={(next) => {
              if (next === 'bugs') navigate('/reports')
            }}
            ariaLabel="Bugs, and trouble nobody reported"
            options={[
              { id: 'bugs', label: 'Bugs' },
              { id: 'signals', label: 'Guesses', count: openSignals || undefined },
            ]}
          />
        }
        projectScope={allApps ? 'All apps' : projectName}
        purpose={copy?.description ?? 'Guesses Mushi Mushi made on its own. Keep the real bugs; the rest leave after 14 days.'}
        helpTitle="About trouble nobody reported"
        helpWhatIsIt="Mushi Mushi guesses that something is wrong here, but nobody reported it. It may have seen a person click the same spot again and again (rage clicks), a click that did nothing (dead clicks), a slow page, or a problem in the code. A guess has no Fix button. It is not diagnosed and does not count against your plan."
        helpUseCases={['Promote a real one: it moves to Bugs and is diagnosed.', 'Dismiss a wrong one.', 'Ignore the rest: each leaves after 14 days.']}
        helpHowToUse="Work down the list; j and k move. The guess you pick opens beside it: promote or dismiss it there. The line at the foot of the list shows what is collected and what keeps coming back."
      />
      </div>
      {noApps ? <div className={PANE_PAD}><NoAppState purpose="see the trouble nobody reported" /></div> : <SignalsList scope={fetchScope} enabled onChanged={stats.reload} onListed={setListed} />}
    </div>
  )
}
