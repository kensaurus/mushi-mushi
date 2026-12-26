// mushi-mushi-allowlist: no banner and no numbers over the content; what runs now is the page's first part
/**
 * FILE: apps/admin/src/pages/SkillPipelinesPage.tsx
 * PURPOSE: Agent skills page: its head, its three tabs and what they share. Each tab is a part
 *          of its own in components/skills/.
 *
 * TABS:
 *   Catalog   — SkillCatalogTab: every skill by category; one opens SkillDetailPanel.
 *   Pipelines — PipelineRunsTab: this app's runs; one opens PipelineRunDetail (React Flow).
 *   Sources   — SkillSourcesTab: the GitHub repos skills come from, own and shared.
 *
 * LOADING:
 *   Stats that have not arrived are not "no project". Catalog and Sources
 *   do not show a project or setup prompt from that placeholder.
 */

import { NoAppState } from '../components/NoAppState'
import { Link, useSearchParams } from 'react-router-dom'
import { usePublishPageContext } from '../lib/pageContext'
import { tabbedPageTitle } from '../lib/pageTitle'
import { DEFAULT_SKILL_SOURCE } from '../lib/skillSource'
import { IconSkills, IconQueue, IconGithub } from '../components/icons'
import { useActiveProjectId } from '../components/ProjectSwitcher'
import { useEntitlements } from '../lib/useEntitlements'
import { usePageData } from '../lib/usePageData'
import { useToast } from '../lib/toast'
import { PanelGroup } from '../components/ui'
import { PageHeaderBar } from '../components/PageHeaderBar'
import { TabbedSubNav } from '../components/TabbedSubNav'
import { PAGE_CONTENT_STACK, TOP_LINE_CLASS } from '../lib/pageLayout'
import { SkillsPipelineGuide } from '../components/skills/SkillsPipelineGuide'
import { SkillsRunningNow } from '../components/skills/SkillsRunningNow'
import { ReadOnlyLine } from '../components/ReadOnlyLine'
import { EMPTY_SKILLS_STATS, type SkillsStats } from '../components/skills/SkillsStatsTypes'
import { resolveSkillsTab, type SkillsTab } from '../lib/skillPipelines'
import { SkillCatalogTab } from '../components/skills/SkillCatalogTab'
import { PipelineRunsTab } from '../components/skills/PipelineRunsTab'
import { SkillSourcesTab } from '../components/skills/SkillSourcesTab'

type Tab = SkillsTab

const TAB_META: Record<Tab, { label: string; Icon: typeof IconSkills }> = {
  catalog: { label: 'Skill Catalog', Icon: IconSkills },
  pipelines: { label: 'Pipeline Runs', Icon: IconQueue },
  sources: { label: 'Sources', Icon: IconGithub },
}

/**
 * @internal Exported for tests. The query for a tab: the tab, and the other params a tab keeps
 * (a skill only on Catalog, a run only on Runs). One rule for the tab links and setTab.
 */
export function skillsTabSearch(prev: URLSearchParams, t: Tab): string {
  const next = new URLSearchParams(prev)
  next.set('tab', t)
  if (t !== 'catalog') next.delete('skill')
  if (t !== 'pipelines') next.delete('run')
  return next.toString()
}

// ── Page ─────────────────────────────────────────────────────────────────────

export function SkillPipelinesPage() {
  const [searchParams, setSearchParams] = useSearchParams()
  // Unknown `?tab=` values fall back to the catalog instead of indexing
  // TAB_META with `undefined` and crashing the page.
  const tab = resolveSkillsTab(searchParams.get('tab'))
  const projectId = useActiveProjectId()
  // Each change here is refused to a viewer (skills.ts).
  const { canEditProject } = useEntitlements()
  const { push } = useToast()
  const addToast = (t: { type: string; message: string }) =>
    push({ tone: t.type as 'success' | 'error' | 'info' | 'warn', message: t.message })

  const setTab = (t: Tab, extra?: Record<string, string | undefined>) =>
    setSearchParams((prev) => {
      const next = new URLSearchParams(skillsTabSearch(prev, t))
      if (extra) {
        for (const [k, v] of Object.entries(extra)) {
          if (v) next.set(k, v)
          else next.delete(k)
        }
      }
      return next
    }, { replace: true })

  const pipelineRunId = searchParams.get('run')

  const skillSlug = searchParams.get('skill')

  const statsPath = projectId ? `/v1/admin/skills/stats?project_id=${projectId}` : null
  const { data: skillsStatsData } = usePageData<SkillsStats>(statsPath, { deps: [projectId] })
  const skillsStats = skillsStatsData ?? EMPTY_SKILLS_STATS
  usePublishPageContext({
    route: '/skills',
    title: tabbedPageTitle('Agent skills', TAB_META[tab].label, tab === 'catalog'),
    questions: [
      'Which skill should I run for a UI audit?',
      'How do I attach a skill to a bug report?',
      'What is the difference between handoff and cloud mode?',
    ],
    actions: [
      {
        id: 'open-catalog',
        label: 'Open Skill Catalog',
        hint: 'Browse all agent skills — try Ctrl+K and type "catalog"',
        run: () => setTab('catalog'),
      },
      {
        id: 'open-pipelines',
        label: 'View pipeline runs',
        hint: 'See active and completed runs',
        run: () => setTab('pipelines'),
      },
      {
        id: 'try-uiux-audit',
        label: 'Try audit-uiux-design-system',
        hint: 'Popular design-system audit workflow',
        run: () => setTab('catalog', { skill: 'audit-uiux-design-system' }),
      },
      {
        id: 'open-sources',
        label: 'Manage skill sources',
        hint: `Add or sync GitHub repos like ${DEFAULT_SKILL_SOURCE}`,
        run: () => setTab('sources'),
      },
    ],
  })

  return (
    <div className={PAGE_CONTENT_STACK} data-testid="mushi-page-skills">
      <div className={TOP_LINE_CLASS.page}>
      <PageHeaderBar
        strip={(
          <TabbedSubNav
            flush
            ariaLabel="Skill pipelines sections"
            tabs={(['catalog', 'pipelines', 'sources'] as Tab[]).map((t) => ({
              to: `/skills?${skillsTabSearch(searchParams, t)}`,
              label: TAB_META[t].label,
              match: (l) => resolveSkillsTab(new URLSearchParams(l.search).get('tab')) === t,
            }))}
          />
        )}
        title="Agent skills"

        helpTitle="About agent skills"
        helpWhatIsIt="Skills are step-by-step workflows (SKILL.md files) a coding agent follows on one bug. Catalog lists them, Pipeline Runs shows each run, Sources syncs them from GitHub."
        // The "How" is the guide below; no "When to use it" list (it repeated the tabs).
        helpExtra={<SkillsPipelineGuide />}
      />
      </div>

      <div data-first-section="">
      <PanelGroup>
      {/* What runs on this app and the one way to start more: on Catalog, where skills are picked;
          Runs has its own list and button, so only the skill runs from Spend credits stand there. */}
      {projectId && tab !== 'sources' ? (
        <SkillsRunningNow
          projectId={projectId}
          skillRunsOnly={tab === 'pipelines'}
          quiet={Boolean(skillSlug) || skillsStatsData?.catalogTotal === 0}
          onRunOnBug={canEditProject && tab === 'catalog' ? () => setTab('catalog', { skill: 'workflow-fix-and-ship' }) : undefined}
        />
      ) : null}

      {!projectId ? (
        <div className="space-y-2">
          <NoAppState purpose="run skill workflows on its bugs" />
          <p className="text-xs text-fg-muted">
            <Link to="/skills?tab=sources" className="underline">Manage skill sources</Link> works without an app.
          </p>
        </div>
      ) : (
        <>
          <ReadOnlyLine />
          {tab === 'catalog' && (
            <SkillCatalogTab
              projectId={projectId}
              addToast={addToast}
              initialSkillSlug={skillSlug}
              initialReport={searchParams.get('report')}
              onPipelineStarted={(runId) => setTab('pipelines', { run: runId })}
              onSkillChange={(slug) => setTab('catalog', { skill: slug ?? undefined })}
              onGoToSources={() => setTab('sources')}
            />
          )}
          {tab === 'pipelines' && (
            <PipelineRunsTab
              projectId={projectId}
              addToast={addToast}
              initialRunId={pipelineRunId}
              onOpenSkill={(slug) => setTab('catalog', { skill: slug })}
              onRunOnBug={() => setTab('catalog', { skill: 'workflow-fix-and-ship' })}
            />
          )}
          {tab === 'sources' && (
            <SkillSourcesTab
              projectId={projectId}
              addToast={addToast}
              stats={skillsStats}
              statsKnown={skillsStatsData != null}
            />
          )}
        </>
      )}
      </PanelGroup>
      </div>
    </div>
  )
}
