/**
 * FILE: apps/admin/src/pages/SignalsPage.tsx
 * PURPOSE: Signals, a page of its own at /signals (owner's review r4, 2026-12-15, P2-11b). The
 *          sidebar's Signals row opened /reports?view=signals, headed "Bugs", and /signals was a 404.
 *          The list itself is unchanged (components/reports/SignalsList.tsx, ADR 0075 §7): guesses
 *          nobody reported, which a person promotes to Bugs or dismisses; each leaves after 14 days.
 *          /reports?view=signals redirects here (ReportsPage).
 */

import { useNavigate } from 'react-router-dom'
import { PAGE_CONTENT_STACK } from '../lib/pageLayout'
import { usePageData } from '../lib/usePageData'
import { useSetupStatus } from '../lib/useSetupStatus'
import { useActiveProjectId } from '../components/ProjectSwitcher'
import { combinedFetchScope, useProjectScopeMode } from '../lib/projectScope'
import { PageHeaderBar } from '../components/PageHeaderBar'
import { SegmentedControl } from '../components/ui'
import { SignalsList } from '../components/reports/SignalsList'
import { IconReports } from '../components/icons'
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
  const projectName = setup.activeProject?.project_name ?? null
  const stats = usePageData<ReportsStats>(allApps ? '/v1/admin/reports/stats?apps=all' : '/v1/admin/reports/stats', { deps: [fetchScope], scope: fetchScope })
  const openSignals = (stats.data ?? EMPTY_REPORTS_STATS).openSignals
  // The browser tab names the page (re-check 2026-12-01, N6).
  usePublishPageContext({
    route: '/signals',
    title: allApps ? 'Signals · All apps' : projectName ? `Signals · ${projectName}` : 'Signals',
    summary: stats.loading ? undefined : (openSignals ?? 0) > 0 ? `${openSignals} open ${openSignals === 1 ? 'signal' : 'signals'}` : 'No open signals',
  })
  return (
    <div className={PAGE_CONTENT_STACK} data-testid="mushi-page-signals">
      <PageHeaderBar
        title={copy?.title ?? 'Signals'}
        icon={<IconReports />}
        projectScope={allApps ? 'All apps' : projectName}
        purpose={copy?.description ?? 'Guesses Mushi Mushi made on its own. Keep the real bugs; the rest leave after 14 days.'}
        helpTitle="About signals"
        helpWhatIsIt="A signal is a guess nobody reported: a code-audit finding, or rage or dead clicks seen by Sentry. It has no Fix button and is not diagnosed or counted against your plan."
        helpUseCases={['Promote a real one: it moves to Bugs and is diagnosed.', 'Dismiss a wrong one.', 'Ignore the rest: each leaves after 14 days.']}
        helpHowToUse="Open a signal to read its evidence, then promote or dismiss it."
      />
      <SegmentedControl
        appearance="tabs"
        value="signals"
        onChange={(next) => {
          if (next === 'bugs') navigate('/reports')
        }}
        ariaLabel="Bugs and signals sections"
        options={[
          { id: 'bugs', label: 'Bugs' },
          { id: 'signals', label: 'Signals', count: openSignals || undefined },
        ]}
      />
      <SignalsList scope={fetchScope} enabled onChanged={stats.reload} />
    </div>
  )
}
