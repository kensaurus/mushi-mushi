/**
 * FILE: apps/admin/src/pages/InventoryPage.tsx
 * PURPOSE: /inventory, "User stories": what people do in the app, and whether each action still works. The
 *          stories, all actions and the code checks are lists beside what is being read, the worst first
 *          (ADR 0153); Discovery (drafting the map) and Map file (the map itself) have the page to
 *          themselves. The tabs are the address's `?tab=`; `?story=`, `?action=` and `?finding=` open one
 *          thing. Old addresses stay: `?tab=synthetic` opens All actions, `?tab=drift` Code checks.
 *
 * Data: GET /v1/admin/inventory/:pid, …/user-stories, …/findings, …/proposals (only without a map)
 * Writes: POST …/gates/run, POST …/reconcile, both with { story_node_id } for one story
 */

import { useCallback, useMemo, useState, type ReactNode } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { UpgradePrompt } from '../components/billing/UpgradePrompt'
import { ActionsView } from '../components/inventory/ActionsView'
import { APP_MAP_GATES, CodeChecksView, type GateRun } from '../components/inventory/CodeChecksView'
import { DiscoveryTab } from '../components/inventory/DiscoveryTab'
import { INVENTORY_HELP } from '../components/inventory/inventoryCopy'
import { gateRunState, inventoryTab, MAP_LIVE, tabSearch, type InventoryTab, type MapFinding } from '../components/inventory/inventoryView'
import { joinMap, stateCounts, type StoryNode } from '../components/inventory/mapActions'
import { MapFilePanel } from '../components/inventory/MapFilePanel'
import { StoriesView } from '../components/inventory/StoriesView'
import type { YamlIssue } from '../components/inventory/YamlIssues'
import { NoAppState } from '../components/NoAppState'
import { RunLine } from '../components/signal/RunLine'
import { StatusMark } from '../components/signal/StatusMark'
import { PageHeaderBar } from '../components/PageHeaderBar'
import { PageLoadError } from '../components/PageLoadError'
import { useActiveProjectId } from '../components/ProjectSwitcher'
import { PanelSkeleton } from '../components/skeletons/PanelSkeleton'
import { Btn, ErrorAlert, Loading, PanelGroup, SegmentedControl } from '../components/ui'
import { PageFirstStep } from '../components/ui/page-first-step'
import { PageEmpty } from '../components/ui/page-layout'
import { LINK_ACCENT } from '../lib/chipTone'
import { usePageCopy } from '../lib/copy'
import { pluralize } from '../lib/format'
import { PAGE_CONTENT_STACK, PANE_PAD, TOP_LINE_CLASS } from '../lib/pageLayout'
import { readRememberedProjectName } from '../lib/projectPresence'
import { useRealtimeReload } from '../lib/realtime'
import { apiFetch } from '../lib/supabase'
import { useUpgradeTarget } from '../lib/upgradeTarget'
import { READ_ONLY_LINE, ReadOnlyLine } from '../components/ReadOnlyLine'
import { useEntitlements } from '../lib/useEntitlements'
import { useFollowRun } from '../lib/useFollowRun'
import { usePageData } from '../lib/usePageData'
import { useScrollToHash } from '../lib/useScrollToHash'
import { useSetupStatus } from '../lib/useSetupStatus'
import { INVENTORY_TABS } from '../lib/pageTabs'

interface InventoryPayload {
  snapshot: { id: string; raw_yaml?: string; parsed?: Record<string, unknown>; validation_errors?: unknown } | null
  summary: { total?: number; verified?: number; wired?: number; mocked?: number; stub?: number; regressed?: number; unknown?: number } | null
}

interface FindingsPayload {
  /** Newest first. */
  runs: GateRun[]
  findings: MapFinding[]
}

const NO_NODES: readonly StoryNode[] = []
const MAP_GATES: ReadonlySet<string> = new Set(APP_MAP_GATES)
/** The server cuts a crawl off before this, so no answer by then means none is coming. */
const CRAWL_LIMIT_MS = 8 * 60_000
/** A check or a crawl, of one story or (no story) the whole map. */
interface Started { what: 'gates/run' | 'reconcile'; storyId?: string }

export function InventoryPage() {
  const projectId = useActiveProjectId()
  if (projectId) return <UserStories key={projectId} projectId={projectId} />
  return (
    <Frame panes tabs={null} appName={null}>
      <div className={PANE_PAD}>
        <NoAppState purpose="see its user stories" />
      </div>
    </Frame>
  )
}

/** The page's top line, and what is under it: panes to the window's edges, or one padded panel. */
function Frame({ panes, tabs, appName, children }: { panes: boolean; tabs: ReactNode; appName: string | null; children: ReactNode }) {
  const copy = usePageCopy('/inventory')
  return (
    <div className={panes ? 'flex min-h-0 w-full min-w-0 flex-1 flex-col' : PAGE_CONTENT_STACK} data-testid="mushi-page-inventory">
      <div className={TOP_LINE_CLASS[panes ? 'panes' : 'page']}>
        <PageHeaderBar
          title={copy?.title ?? 'What people can do'}
          projectScope={appName}
          strip={tabs}
          helpTitle={INVENTORY_HELP.title}
          helpWhatIsIt={INVENTORY_HELP.whatIsIt}
          helpUseCases={INVENTORY_HELP.useCases}
          helpHowToUse={INVENTORY_HELP.howToUse}
        />
      </div>
      {children}
    </div>
  )
}

function UserStories({ projectId }: { projectId: string }) {
  const { has, loading: planLoading, planName, canEditProject } = useEntitlements()
  // The plan that unlocks User stories, named on the lock (Screens check f27bd011).
  const upgradeTo = useUpgradeTarget('inventory_v2')
  const [params, setParams] = useSearchParams()
  // "Map my live site" links to #map-live on Discovery, Home's site map to #site-watch.
  useScrollToHash(true)
  const tab = inventoryTab(params)
  const panes = tab !== 'discovery' && tab !== 'yaml'
  const setup = useSetupStatus(projectId)
  // One app's stories, also while All apps is selected: the header names that app.
  const appName = setup.data ? (setup.activeProject?.project_name?.trim() || null) : readRememberedProjectName(projectId)
  const locked = canEditProject ? null : READ_ONLY_LINE

  const base = `/v1/admin/inventory/${projectId}`
  const main = usePageData<InventoryPayload>(base, { deps: [projectId] })
  const nodes = usePageData<{ tree: StoryNode[] }>(`${base}/user-stories`, { deps: [projectId] })
  const checks = usePageData<FindingsPayload>(`${base}/findings`, { deps: [projectId] })
  const snapshot = main.data?.snapshot ?? null
  const hasMap = snapshot !== null
  // With no map yet, a draft may already wait on Discovery: the first step then points at it.
  const drafts = usePageData<{ proposals: Array<{ id: string; status: string }> }>(panes && main.data && !hasMap ? `${base}/proposals` : null, { deps: [projectId, panes ? 'lists' : 'page', hasMap ? 'some' : 'none'] })
  const waiting = (drafts.data?.proposals ?? []).filter((p) => p.status === 'draft').length

  const { reload: reloadMain } = main
  const { reload: reloadNodes } = nodes
  const { reload: reloadChecks } = checks
  const reloadAll = useCallback(() => {
    reloadMain()
    reloadNodes()
    reloadChecks()
  }, [reloadMain, reloadNodes, reloadChecks])
  useRealtimeReload(['inventories', 'gate_runs', 'gate_findings', 'status_history', 'synthetic_runs'], reloadAll, { projectId, debounceMs: 1200, enabled: has('inventory_v2') })

  // Only once both are read: from the file alone every action looks unchecked, and the list would hold on to
  // the one it opened then.
  const map = useMemo(() => (main.data && nodes.data ? joinMap(main.data.snapshot?.parsed, nodes.data.tree) : joinMap(null, NO_NODES)), [main.data, nodes.data])
  const runs = checks.data?.runs
  const { open, others, byNode } = useMemo(() => {
    const gateOf = new Map((runs ?? []).map((r) => [r.id, r.gate]))
    // Dismissed findings come back too; they are never listed or counted.
    const all = (checks.data?.findings ?? []).filter((f) => !f.allowlisted).map((f) => ({ ...f, gate: gateOf.get(f.gate_run_id ?? '') }))
    // Only the map's own checks belong here. The risk and setup checks are on Full-stack audit (round 3).
    const mine = all.filter((f) => f.gate !== undefined && MAP_GATES.has(f.gate))
    const nodesWith = new Map<string, MapFinding[]>()
    for (const f of mine) if (f.node_id) nodesWith.set(f.node_id, [...(nodesWith.get(f.node_id) ?? []), f])
    return { open: mine, others: all.length - mine.length, byNode: nodesWith }
  }, [checks.data, runs])

  // The checks answer when they are done; the crawl only starts, and ends as a newer run on the list.
  const [busy, setBusy] = useState<Started | null>(null)
  const [checked, setChecked] = useState<string | null>(null)
  const [refused, setRefused] = useState<{ what: Started['what']; why: string } | null>(null)
  const lastCrawl = runs?.find((r) => r.gate === 'crawl' && r.status !== 'running' && r.status !== 'queued') ?? null
  const crawl = useFollowRun({ mark: runs ? (lastCrawl?.id ?? null) : undefined, read: reloadAll, limitMs: CRAWL_LIMIT_MS })

  /** Starts the checks or the crawl, for the whole map or one story. */
  const start = async (what: 'gates/run' | 'reconcile', storyId?: string) => {
    if (busy) return
    const before = runs ? (lastCrawl?.id ?? null) : undefined
    setBusy({ what, storyId })
    setRefused(null)
    if (what === 'gates/run') setChecked(null)
    else crawl.clear()
    const body = JSON.stringify(storyId ? { story_node_id: storyId } : {})
    const res = what === 'reconcile' ? await apiFetch(`${base}/reconcile`, { method: 'POST', body }) : await apiFetch(`${base}/gates/run`, { method: 'POST', body })
    setBusy(null)
    if (!res.ok) {
      setRefused({ what, why: res.error?.message ?? 'Try again in a moment.' })
      return
    }
    if (what === 'reconcile') crawl.start(before)
    else {
      setChecked((res.data as { overall?: string } | null)?.overall ?? 'done')
      reloadAll()
    }
  }

  if (!planLoading && !has('inventory_v2')) {
    return (
      <Frame panes={panes} tabs={null} appName={appName}>
        <div className={panes ? PANE_PAD : undefined}><UpgradePrompt flag="inventory_v2" currentPlan={planName} upgradeTo={upgradeTo} /></div>
      </Frame>
    )
  }

  const failed = main.error && !main.data ? <PageLoadError error={main.error} onRetry={main.reload} resource="the inventory" endpoint={base} /> : null
  // From the first paint, with a map or without: a line that came with the data pushed the page down 40 px.
  const tabs = (
    <SegmentedControl<InventoryTab>
      appearance="tabs"
      size="sm"
      scrollable
      ariaLabel="Inventory sections"
      value={tab}
      onChange={(next) => setParams((now) => new URLSearchParams(tabSearch(now, next)), { replace: true })}
      options={INVENTORY_TABS.map((t) => (t.id === 'gates' && open.length > 0 ? { ...t, count: open.length } : t))}
    />
  )

  if (!panes) {
    return (
      <Frame panes={false} tabs={tabs} appName={appName}>
        <ReadOnlyLine />
        {failed ?? (!main.data ? (
          <PanelGroup><Loading text="Loading your user stories…" /></PanelGroup>
        ) : tab === 'discovery' ? (
          <DiscoveryTab projectId={projectId} onAccepted={reloadAll} locked={locked} />
        ) : (
          <MapFilePanel projectId={projectId} saved={snapshot?.raw_yaml ?? null} issues={Array.isArray(snapshot?.validation_errors) ? (snapshot.validation_errors as YamlIssue[]) : []} locked={locked} onSaved={reloadAll} />
        ))}
      </Frame>
    )
  }

  const loading = <PanelSkeleton rows={4} label="Loading your user stories" inCard={false} />
  const summary = main.data?.summary ?? {}
  const total = Number(summary.total ?? 0)
  const verified = Number(summary.verified ?? 0)
  const regressed = Number(summary.regressed ?? 0)
  const stub = Number(summary.stub ?? 0)
  const states = stateCounts(summary)
  const toChecks = <Link to={{ search: tabSearch(params, 'gates') }} className={LINK_ACCENT}>See Code checks</Link>
  const headWith = ({ first, quiet }: { first: ReactNode; quiet: boolean }) => hasMap ? (
    <div className="layout-nested flex shrink-0 flex-col bg-surface-raised">
      <div className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-rule-subtle px-4 py-1.5 text-sm" data-testid="inventory-status">
        <p className="min-w-0 flex-1 basis-64 text-fg">
          {inventorySentence({ total, verified, regressed, stub })}
        </p>
        <span className="flex flex-wrap items-center gap-2" data-dav-anchor="inventory:act">
          {first}
          {locked ? null : <><Btn kind="run" size="sm" variant={quiet ? 'ghost' : 'primary'} loading={busy?.what === 'gates/run' && !busy.storyId} disabled={busy !== null} onClick={() => void start('gates/run')}>
            Check every action
          </Btn>
          <Btn kind="run" size="sm" variant="ghost" loading={busy?.what === 'reconcile' && !busy.storyId} disabled={busy !== null || crawl.state === 'running'} onClick={() => void start('reconcile')}>
            Crawl the app
          </Btn></>}
        </span>
        {/* What each shape in the list means, with how many there are. */}
        {states.length > 1 || regressed + stub > 0 ? (
          <p className="flex w-full flex-wrap items-center gap-x-4 gap-y-0.5 text-fg-secondary" data-testid="inventory-states">
            {states.map((s) => (
              <span key={s.state} className="inline-flex items-center gap-1 whitespace-nowrap">
                <StatusMark status={s.mark} />
                <span className="font-semibold text-fg tabular-nums">{s.count}</span> {s.words}
              </span>
            ))}
          </p>
        ) : null}
        {locked ? null : <>
          <RunLine
            testId="inventory-check-run"
            className="w-full"
            state={busy?.what === 'gates/run' ? 'running' : checked || refused?.what === 'gates/run' ? 'ended' : 'idle'}
            running="Checking the code now. This can take a minute."
            ended={refused?.what === 'gates/run' ? { status: 'failed', text: `The checks did not run. ${refused.why}` } : checked ? { status: gateRunState(checked).mark, text: <>{checksEnded(checked)} {toChecks}</> } : null}
            late={null}
          />
          <RunLine
            testId="inventory-crawl-run"
            className="w-full"
            state={refused?.what === 'reconcile' ? 'ended' : crawl.state}
            running="Opening the pages one by one. This takes a few minutes."
            ended={refused?.what === 'reconcile' ? { status: 'failed', text: `The crawl did not start. ${refused.why}` } : lastCrawl ? { status: gateRunState(lastCrawl.status).mark, text: <>{crawlEnded(lastCrawl)} {toChecks}</> } : null}
            late={<>The crawl has not answered. {toChecks}, or crawl again.</>}
          />
        </>}
      </div>
      {locked ? <div className="border-b border-rule-subtle px-4 py-2"><ReadOnlyLine /></div> : null}
      {main.error ? <div className="border-b border-rule-subtle px-4 py-3"><ErrorAlert message={main.error} onRetry={main.reload} /></div> : null}
      {/* Without them, "no open findings" on an action would be a guess. */}
      {checks.error && !checks.data && tab !== 'gates' ? <div className="border-b border-rule-subtle px-4 py-3"><ErrorAlert message={`The open findings could not be read: ${checks.error}`} onRetry={checks.reload} /></div> : null}
    </div>
  ) : null
  const head = headWith({ first: null, quiet: false })

  // With no map, every list says what is missing and leads to the same step.
  const missing = tab === 'tree' ? { title: 'No actions yet', them: 'their actions' } : tab === 'gates' ? { title: 'No code checks yet', them: 'their checks' } : { title: 'No user stories yet', them: 'them' }
  const firstStep = locked ? (
    <PageEmpty
      title={missing.title}
      sentence="They show here once somebody who can change this app maps its live site and accepts the draft."
      action={<ReadOnlyLine />}
      data-testid="inventory-first-step"
    />
  ) : waiting > 0 ? (
    <PageFirstStep
      title={waiting === 1 ? 'Your user stories are drafted' : `${waiting} drafts of your user stories are waiting`}
      sentence={`Mushi Mushi drafted your user stories. Review the draft in Discovery and accept it to see ${missing.them} here.`}
      action={{ label: 'Review the draft', to: '/inventory?tab=discovery' }}
      placement="page"
      data-testid="inventory-first-step"
    />
  ) : (
    <PageFirstStep
      title={missing.title}
      sentence="Mushi Mushi crawls your live site and drafts your user stories for you to accept. Nothing to write by hand, and no SDK change."
      action={{ label: 'Map my live site', to: MAP_LIVE }}
      learnMore={{ label: 'Or write the map file yourself', to: '/inventory?tab=yaml' }}
      placement="page"
      data-testid="inventory-first-step"
    />
  )

  if (tab === 'gates') {
    return (
      <Frame panes tabs={tabs} appName={appName}>
        <CodeChecksView
          projectId={projectId}
          head={head}
          instead={failed ?? (!main.data ? loading : checks.data ? null : checks.error ? <ErrorAlert message={checks.error} onRetry={checks.reload} /> : loading)}
          firstStep={hasMap ? null : firstStep}
          findings={open}
          others={others}
          runs={runs ?? []}
          actions={map.actions}
          onDismissed={reloadChecks}
        />
      </Frame>
    )
  }

  const instead = failed ?? (!main.data || (hasMap && !nodes.data && !nodes.error) ? loading : hasMap && !nodes.data ? (
    <ErrorAlert message={nodes.error ?? ''} onRetry={nodes.reload} />
  ) : hasMap ? null : firstStep)

  return (
    <Frame panes tabs={tabs} appName={appName}>
      {tab === 'tree' ? (
        <ActionsView projectId={projectId} head={head} instead={instead} actions={map.actions} counted={total} findingsOf={byNode} />
      ) : (
        <StoriesView projectId={projectId} head={headWith} instead={instead} stories={map.stories} findingsOf={byNode} locked={locked} starting={busy} crawling={crawl.state === 'running'} onCheck={(id) => void start('gates/run', id)} onCrawl={(id) => void start('reconcile', id)} />
      )}
    </Frame>
  )
}

/** How the checks ended, in the server's own verdict for the whole run. */
function checksEnded(overall: string): string {
  if (overall === 'pass') return 'The checks passed.'
  if (overall === 'fail') return 'The checks found problems.'
  if (overall === 'warn') return 'The checks ended with warnings.'
  return 'The checks ended.'
}

function crawlEnded(run: GateRun): string {
  if (run.status === 'pass') return 'The crawl ended: every page matches the map.'
  if (run.status === 'fail') return 'The crawl ended and found problems.'
  if (run.status === 'warn') return 'The crawl ended with warnings.'
  if (run.status === 'skipped') return 'The crawl was skipped: it has no page or address to open.'
  return 'The crawl could not run.'
}

/** Exported for tests; page modules are knip entries, so it carries no tag. The status line: what is broken, else how much is proven. The counts under it say how. */
export function inventorySentence({
  total,
  verified,
  regressed,
  stub,
}: {
  total: number
  verified: number
  regressed: number
  stub: number
}): string {
  if (total === 0) return 'The map file has no actions yet. Accept a discovery draft to fill it.'
  const broken = regressed + stub
  if (broken > 0) {
    return `${broken} of ${total} ${pluralize(total, 'action')} ${broken === 1 ? 'is' : 'are'} broken.`
  }
  if (verified === total) return `All ${total} ${pluralize(total, 'action')} work and a test proves each one.`
  if (verified === 0) return `Nothing is proven yet: no test shows that ${total === 1 ? 'the 1 action works' : `any of the ${total} actions works`}.`
  return `Nothing is broken. ${verified} of ${total} ${pluralize(total, 'action')} ${verified === 1 ? 'has' : 'have'} a test that proves ${verified === 1 ? 'it works' : 'they work'}.`
}
