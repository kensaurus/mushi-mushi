/**
 * FILE: apps/admin/src/pages/CheckTimePage.tsx
 * PURPOSE: Health > Wasted check time (ADR 0162): which checks of the open app cost time for nothing, with "Check now",
 *          and below it one line for each app of the team, with one button for all.
 */

import { NoAppState } from '../components/NoAppState'
import { useActiveOrgId } from '../components/OrgSwitcher'
import { PageHeaderBar } from '../components/PageHeaderBar'
import { useActiveProjectId } from '../components/ProjectSwitcher'
import { PageEmpty, PanelGroup } from '../components/ui/page-layout'
import { CiAllApps } from '../components/upkeep/CiAllApps'
import { CiUpkeepSection } from '../components/upkeep/CiUpkeepSection'
import { ciUpkeepPath, type CiUpkeepView } from '../lib/ciUpkeep'
import { useMayChangeApp } from '../lib/fixGate'
import { PAGE_CONTENT_STACK } from '../lib/pageLayout'
import { isOlderServer } from '../lib/upkeep'
import { usePageData } from '../lib/usePageData'

export function CheckTimePage() {
  const projectId = useActiveProjectId()
  const orgId = useActiveOrgId()
  const ci = usePageData<CiUpkeepView>(projectId ? ciUpkeepPath(projectId) : null, { deps: [projectId] })
  const mayChange = useMayChangeApp()

  return (
    <div className={PAGE_CONTENT_STACK} data-testid="mushi-page-check-time">
      <PageHeaderBar
        title="Wasted check time"
        helpTitle="About wasted check time"
        helpWhatIsIt="Your checks (CI) run on GitHub for every change. Mushi Mushi reads the jobs of the last two weeks and lists the ones that cost time and bring little: checks that run twice, are often red, stop at their time limit, or are very short. It changes nothing, and it uses no AI."
        helpHowToUse="Press Check now. Open a line to see why it is listed, copy its fix prompt and give it to your coding agent. With Look every day, the list stays fresh by itself."
        helpFlowPath="/health?view=checks"
      />

      {!projectId ? <NoAppState purpose="see where its checks waste time" /> : null}
      {projectId && !ci.data && isOlderServer(ci.error) ? <PageEmpty title="This server cannot look at your checks yet" sentence="Update Mushi Mushi on your server, then load this page again." /> : null}
      {projectId && ci.loading && !ci.data ? <p className="text-sm text-fg-secondary">Loading…</p> : null}

      <div data-first-section="">
        <PanelGroup>
          {projectId ? <CiUpkeepSection key={projectId} projectId={projectId} mayChange={mayChange(projectId)} ci={ci} filled /> : null}
          {/* After the open app's own part, or that one would push this list down when it comes. */}
          {orgId && (!projectId || !ci.loading || ci.data) ? <CiAllApps key={orgId} orgId={orgId} openApp={projectId} onStarted={ci.reload} /> : null}
        </PanelGroup>
      </div>
    </div>
  )
}
