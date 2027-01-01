/**
 * PipelinePage — /pipeline, "Pipeline".
 *
 * Every bug from report to deploy as one line (PipelineFunnel, ADR 0163),
 * right under the status; only the jam takes a colour, and with nothing stuck
 * there is none. Under what is stuck, how long the stuck work has waited (0–3 d,
 * 3–7 d, 7–30 d, 30 d+; the server's per-group `ages`). Each stuck group
 * has one primary button and a "More" menu for the rest.
 * A status line names the biggest stuck group and offers its first action
 * the server would take. Below, one list of what is stuck (ADR 0147): a
 * reason a row ("Their own CI is red") with its count, wait and button; the
 * open row holds its items, their evidence and only the fixes the server
 * would not refuse (the rest disabled, with the reason). Pressing a stage
 * lists all of its groups; then the release trains of the last 7 days per repo, who opens fixes
 * (folded), and what intake and deploys report.
 *
 * Scope follows the header switcher (lib/projectScope.ts): one app, or "All
 * apps". Every action asks first, shows its busy state and each PR's
 * result, then the page reads again.
 *
 * The Workers tab (`?tab=workers`, ADR 0048) shows the local workers
 * (`mushi work --daemon`) and their lanes, queues and runs: WorkersPanel.
 *
 * Data: GET /v1/admin/pipeline?projectId= → PipelineData (api-ext)
 *       GET /v1/admin/work/lanes (your lanes, for "Send to my local worker")
 *       POST /v1/admin/pipeline/actions, /v1/admin/fixes/:id/review,
 *       /v1/admin/fixes/:id/ci/rerun, /v1/admin/merge-queue (lib/pipeline.ts)
 */

import { NoAppState } from '../components/NoAppState'
import { agentCreditsTitle, useAgentCredits } from '../lib/agentCredits'
import { useCallback, useMemo, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { PageHeaderBar } from '../components/PageHeaderBar'
import { PhoneLead } from '../components/phone/PhoneBar'
import { PagePosture, POSTURE_PRIORITY } from '../components/PagePosture'
import { PageLoadError } from '../components/PageLoadError'
import { ConfirmDialog } from '../components/ConfirmDialog'
import { Btn, Callout, PageColumns, PageStatus, Section, SegmentedControl, SelectField, type PageStatusMetrics } from '../components/ui'
import { StackedShareBar } from '../components/charts/StackedShareBar'
import { IconBolt, IconChevronRight, IconNetwork, IconReleases, IconShieldCheck } from '../components/icons'
import { deployAge } from '../lib/deployAge'
import { useActiveProjectId } from '../components/ProjectSwitcher'
import { useProjectScope, useSetProjectScopeMode } from '../lib/projectScope'
import { pausedByStops, type SafetyStop } from '../lib/safetyStops'
import { usePageData } from '../lib/usePageData'
import { useEntitlements } from '../lib/useEntitlements'
import { ReadOnlyLine } from '../components/ReadOnlyLine'
import { usePublishPageContext } from '../lib/pageContext'
import { PAGE_CONTENT_STACK } from '../lib/pageLayout'
import { useNow } from '../lib/useNow'
import { useScrollToHash } from '../lib/useScrollToHash'
import { useToast } from '../lib/toast'
import { PipelineFunnel } from '../components/pipeline/PipelineFunnel'
import { PipelineGroups, isClosingAction, sectionOf, sectionRun, type PipelineGroupsProps } from '../components/pipeline/PipelineGroups'
import { PipelineSkeleton } from '../components/pipeline/PipelineSkeleton'
import { PipelineActionDialog, type CloseListItem, type PendingAction } from '../components/pipeline/PipelineActionDialog'
import { TrainHistory } from '../components/pipeline/TrainHistory'
import { FixOpeners } from '../components/pipeline/FixOpeners'
import { WorkersPanel } from '../components/pipeline/WorkersPanel'
import { WorkerFlagsStrip } from '../components/pipeline/WorkerFlags'
import { LANES_PATH, type WorkLanesData } from '../lib/workers'
import { groupPrimary, needYouAges, needsYouCount, stuckAges } from '../lib/pipelineSignals'
import { StuckAgeBar } from '../components/signal/StuckAgeBar'
import { StuckCausesPanel } from '../components/pipeline/StuckCausesPanel'
import { DismissedMeasure } from '../components/pipeline/DismissedMeasure'
import { startGroup, stuckCauses } from '../lib/stuckCauses'
import {
  ACTION_KIND, ACTION_META,
  ageLabel,
  STAGE_PLAIN,
  openerSplit,
  openerSummary,
  openerSummaryLine,
  outcomeSummary,
  pipelinePaceFigures,
  retryTrains,
  runPipelineAction,
  type ActionOutcome,
  type PipelineData,
  type PipelineGroup,
  type PaceFigures,
  type ProveFixes,
} from '../lib/pipeline'
import { useVerifyItsYou } from '../components/security/VerifyItsYouDialog'
import { COUNT_HINTS } from '../lib/countDefinitions'
import { consoleDate } from '../lib/format'
import { usePhone } from '../lib/phone'

type Scope = 'project' | 'all'
const SCOPE_OPTIONS = [
  { id: 'project', label: 'This app' },
  { id: 'all', label: 'All apps' },
] as const

type Tab = 'pipeline' | 'workers'
const TAB_OPTIONS = [
  { id: 'pipeline', label: 'Progress' },
  { id: 'workers', label: 'Workers' },
] as const

export function PipelinePage() {
  const projectId = useActiveProjectId()
  const scopeChoice: Scope = useProjectScope().mode
  const setScopeChoice = useSetProjectScopeMode()
  const scope: Scope = projectId ? scopeChoice : 'all'
  const [searchParams, setSearchParams] = useSearchParams()
  const phone = usePhone()
  const navigate = useNavigate()
  const tab: Tab = searchParams.get('tab') === 'workers' ? 'workers' : 'pipeline'
  const setTab = useCallback(
    (next: Tab) => {
      const params = new URLSearchParams(searchParams)
      if (next === 'pipeline') params.delete('tab')
      else params.set('tab', next)
      setSearchParams(params, { replace: true })
    },
    [searchParams, setSearchParams],
  )
  const path = scope === 'project' && projectId ? `/v1/admin/pipeline?projectId=${encodeURIComponent(projectId)}` : '/v1/admin/pipeline'
  const page = usePageData<PipelineData>(tab === 'pipeline' ? path : null, { scope: scope === 'all' ? 'enumeration' : 'project' })
  const { data, reload } = page
  // "See what is stuck" (Home, All apps) opens #whats-stuck: react-router does not scroll to it (r8 #48).
  useScrollToHash(tab === 'pipeline' && !!data)
  // Your own worker lanes, for "Send to my local worker" on report groups, and the Workers tab's
  // problem count on both tabs. The same path the Workers tab body reads (This app: that app's),
  // so the tab's count and the body come from one response: the tab said "Workers (2 problems)"
  // over an empty This-app body (round-3 review, 2026-11-19).
  const lanesPath = scope === 'project' && projectId ? `${LANES_PATH}?projectId=${encodeURIComponent(projectId)}` : LANES_PATH
  const lanesPage = usePageData<WorkLanesData>(lanesPath, { scope: scope === 'project' ? 'project' : 'enumeration' })
  const workerLanes = useMemo(() => {
    const d = lanesPage.data
    if (!d || !Array.isArray(d.hosts) || !Array.isArray(d.lanes)) return []
    const mine = new Set(d.hosts.filter((h) => h.mine && !h.revoked).map((h) => h.id))
    // Only lanes that fix reports take a sent report (a conflicts, audit or skill lane would not).
    return d.lanes.filter((l) => mine.has(l.hostId) && l.config.mode === 'fix')
  }, [lanesPage.data])
  const workerFlags = useMemo(() => (Array.isArray(lanesPage.data?.flags) ? lanesPage.data.flags : []), [lanesPage.data])
  const workersHref = useMemo(() => {
    const next = new URLSearchParams(searchParams)
    next.set('tab', 'workers')
    return `/pipeline?${next.toString()}`
  }, [searchParams])
  const tabOptions = useMemo(
    () => (workerFlags.length ? TAB_OPTIONS.map((o) => (o.id === 'workers' ? { ...o, label: `Workers (${workerFlags.length} problem${workerFlags.length === 1 ? '' : 's'})` } : o)) : TAB_OPTIONS),
    [workerFlags],
  )
  const now = useNow(30_000)
  const toast = useToast()

  const [stage, setStage] = useState<string | null>(null)
  const [pending, setPending] = useState<{ action: PendingAction; key: string } | null>(null)
  // R4-2: closing fixes records who decided; "Verify it's you" lists them first (lib/pipeline.ts ProveFixes).
  const proof = useVerifyItsYou()
  const [busyKey, setBusyKey] = useState<string | null>(null)
  const [results, setResults] = useState<Map<string, ActionOutcome>>(new Map())
  // One app's queue, or every app with a train (`projectIds` holds all of them, `repo` the summary).
  const [trainAsk, setTrainAsk] = useState<{ projectIds: string[]; repo: string } | null>(null)
  const [trainBusy, setTrainBusy] = useState<string | null>(null)
  const [trainResults, setTrainResults] = useState<Map<string, ActionOutcome>>(new Map())

  const projectNames = useMemo(() => new Map((data?.projects ?? []).map((p) => [p.id, p.name])), [data])
  const stages = data?.stages ?? []
  // A bulk Close PR lists every pull request it closes (PipelineActionDialog).
  const closeList = useMemo<CloseListItem[]>(() => {
    const seen = new Map<string, CloseListItem>()
    for (const s of data?.stages ?? []) for (const g of s.groups) for (const i of g.items) {
      if (!seen.has(i.id)) seen.set(i.id, { id: i.id, app: projectNames.get(i.projectId) ?? null, title: i.title, prUrl: i.prUrl, prNumber: i.prNumber })
    }
    return [...seen.values()]
  }, [data, projectNames])
  // Every stuck group (lib/pipelineSignals.ts needsYouCount), the backlog "triaged over 3
  // days ago, no fix started" included. It counts pipeline ITEMS (PRs and reports), so it is
  // "Stuck", never "Need you": that name is the Fixes queue's bug count, and "Need you 77"
  // here beside "230 bugs need you" on Home was two numbers for one name (live walk 2026-12-01). This page said "Nothing needs you now" (0) while it listed that group
  // and Home said 2 (round-2 review, 2026-11-18). The backlog stays uncoloured on the stage bar
  // and only makes the status amber; red is for work that failed.
  const counted = useMemo(() => needsYouCount(stages), [stages])
  const needYou = counted.total
  const stuckGroups = useMemo(() => stages.flatMap((s) => s.groups.filter((g) => g.tone === 'stuck' || g.id === 'expired')).sort((a, b) => b.count - a.count), [stages])
  // Bugs the agent gave back: a run that ended with an answer is not stuck work, so the page said
  // "Nothing is stuck" while two of them waited a month for a person (console walk, 2027-01-01).
  const handedStage = stages.find((s) => s.groups.some((g) => g.id === 'agent_failed_person' && g.tone !== 'stuck'))
  const handed = handedStage?.groups.find((g) => g.id === 'agent_failed_person')?.count ?? 0
  const handedLine = handedStage && handed > 0 ? ` The agent gave ${handed} ${handed === 1 ? 'bug' : 'bugs'} back for you to decide, under ${handedStage.label}.` : ''
  const showApp = scope === 'all'
  // "What's stuck": each stuck group as one cause with its one action (lib/stuckCauses.ts).
  const causes = useMemo(() => stuckCauses(stages, projectNames, new Set(workerLanes.map((l) => l.projectId))), [stages, projectNames, workerLanes])
  // The group to start with: the first stuck group a person can act on, failed work before the backlog,
  // then the most items, then the longest wait (lib/stuckCauses.ts startGroup). A group with no step here
  // (refused reports) never takes Start here (2026-12-10: it did, on row 2, with nothing to press).
  const top = useMemo(() => {
    const group = startGroup(stages.flatMap((s) => s.groups), causes, (g) => g.stage === 'triaged')
    if (!group) return null
    const primary = groupPrimary(group)
    return primary ? { group, action: primary.action, ids: primary.ids } : { group, action: null, ids: [] as string[] }
  }, [stages, causes])
  // What the "Start here" button runs. When the top group shares its fix with other groups, the
  // button runs that whole section, so its count is the section's and the section drops its own
  // button ("Re-run CI (67)" above "Re-run CI (68)", 2026-11-22). A closing action (Not a code
  // bug, Close PR) is never this button: one click must not close dozens of reports.
  // Only for the app in view: with every app on the page the server decides per app.
  const { canEditProject } = useEntitlements()
  const readOnly = scope === 'project' && !canEditProject
  const heroRun = useMemo(() => {
    if (readOnly || !top?.action || isClosingAction(top.action)) return null
    const stuckGroups = stages.flatMap((s) => s.groups.filter((g) => g.tone === 'stuck')).sort((a, b) => b.count - a.count)
    const sec = sectionOf(stuckGroups, top.group.id)
    if (sec && sec.action === top.action) {
      const run = sectionRun(sec.groups)
      return { listed: sec.groups.reduce((n, g) => n + g.items.length, 0), action: top.action, ids: run.ids, reportIds: run.reportIds, target: `${sec.groups.length} groups: ${ACTION_META[top.action].label}`, key: `${top.action}:section`, section: true, groupIds: sec.groups.map((g) => g.id) }
    }
    return {
      listed: top.group.items.length,
      groupIds: [top.group.id],
      action: top.action,
      ids: top.ids,
      reportIds: top.ids.map((id) => top.group.items.find((i) => i.id === id)?.reportId ?? null),
      target: top.group.label,
      key: `${top.action}:${top.group.id}`,
      section: false,
    }
  }, [top, stages, readOnly])
  // All apps: which apps the group to start with is in ("in yen-yen, glot.it +2"), so the lead says where.
  const topApps = useMemo(() => {
    if (!top || !showApp) return null
    const names = [...new Set(top.group.items.map((i) => projectNames.get(i.projectId) ?? 'an app'))]
    return names.length > 3 ? `${names.slice(0, 2).join(', ')} +${names.length - 2}` : names.join(', ')
  }, [top, showApp, projectNames])
  const stuckReasons = useMemo(() => causes.filter((c) => !c.setAside).length, [causes])
  // One button and one count per group on the page: Start here's groups point up; the panel's own drop theirs from the list.
  const heroGroupIds = useMemo(() => new Set(heroRun?.groupIds ?? []), [heroRun])
  const groupHref = useCallback(
    (groupId: string) => {
      const next = new URLSearchParams(searchParams)
      next.delete('view')
      next.set('group', groupId)
      return `/pipeline?${next.toString()}#pipeline-stuck`
    },
    [searchParams],
  )
  // Home's and All apps' "Stuck N" open #whats-stuck (lib/stuckView.ts): useScrollToHash above brings it
  // into view once the data is in. A `?view=stuck` here never arrived: `view` is the Fixes hub's own
  // param, so the /pipeline redirect replaced it with `view=pipeline` (r8 #48).
  const openers = useMemo(() => (data?.dispatchers ? openerSummary(data.dispatchers) : null), [data])
  const openerParts = useMemo(() => (data?.dispatchers ? openerSplit(data.dispatchers) : null), [data])
  // How fast fixes land and how long the waiting bugs take at that pace (2026-11-16).
  const pace = useMemo(() => (data ? pipelinePaceFigures(data.stages, data.dispatchers) : null), [data])
  // How long the stuck work has waited; the age row adds up to the status line's "Stuck".
  const ages = useMemo(() => needYouAges(stuckAges(stages, now)), [stages, now])
  const stuckGroupCount = useMemo(() => stages.reduce((n, s) => n + s.groups.filter((g) => g.tone === 'stuck').length, 0), [stages])
  // "Nothing is stuck" was false while no agent could open a fix (audit
  // 2026-11-11: next to "Who opens fixes: nobody" and "credits idle").
  const agentCredits = useAgentCredits()
  // Only when bugs wait for a fix: a quiet app with no bugs opens nothing, and that is fine.
  const autofixApps = (data?.dispatchers ?? []).filter((d) => d.autofixOn)
  const waitingForFix = (data?.stages ?? []).find((s) => s.id === 'triaged')?.count ?? 0
  // Reports the API refused (400) in 7 days: lost data, so it leads the status, not the page's last card.
  const rejectedTotal = (data?.intake?.apps ?? []).reduce((n, a) => n + a.rejected, 0)
  // No app in scope: there is nothing to track, so no status line may read as healthy.
  const noApps = data != null && data.projects.length === 0
  // An open safety stop: Fixes said so while this page said only "nothing opened a fix in the last day"
  // and offered to set up who fixes (console walk, 2027-01-01). Only a stop on the whole app is by itself
  // why nothing opens fixes; one on the cloud agent or a lane is named once nothing did.
  const safety = usePageData<{ stops?: SafetyStop[] }>(tab === 'pipeline' && scope === 'project' && projectId ? `/v1/admin/projects/${projectId}/safety` : null)
  const pausedByStop = pausedByStops(safety.data?.stops ?? [])
  const stopsAll = (safety.data?.stops ?? []).some((s) => s.scope === 'project' && !s.reset_at)
  const nothingOpens =
    waitingForFix > 0 &&
    (stopsAll ||
      agentCredits.state?.out === true ||
      (autofixApps.length > 0 && autofixApps.every((d) => d.server.dispatches24h === 0 && d.local.runs24h === 0)))

  // Each number once: "Waiting for a fix" is the Triaged stage's count and "Merged, 7 days" the
  // pace row's, so the status does not repeat them. Who opens fixes and intake rejections were calm
  // cards at the bottom; they need you, so they lead, and only when they are not zero (2026-11-18).
  const nobodyApps = waitingForFix > 0 ? (openers?.nobody ?? 0) : 0
  const statusMetrics = [
    // Nothing stuck is the sentence, not also a 0.
    ...(needYou > 0 ? [{ label: 'Stuck', value: needYou, tone: counted.failing > 0 ? 'danger' : needYou > 0 ? 'warn' : 'neutral', hint: `${COUNT_HINTS.stuck} Includes bugs diagnosed over 3 days ago with no fix started. These are steps of fixes, not the bugs Home and Fixes say need you.` }] : []),
    ...(nobodyApps > 0
      ? [{ label: 'Apps no one fixes, 24 hours', value: nobodyApps, tone: 'warn', to: '#pipeline-openers', hint: 'Apps where neither the cloud agent nor the Mushi Mushi worker on your computer started a fix in the last 24 hours, while bugs wait for one. Who opens fixes, below, has each app.' }]
      : []),
    ...(rejectedTotal > 0
      ? [{ label: 'Reports refused, 7 days', value: rejectedTotal, tone: 'danger', hint: 'Reports your app sent that the API refused (HTTP 400): they never reached the queue.' }]
      : []),
  ] as unknown as PageStatusMetrics

  usePublishPageContext({
    // A view of Fixes (ADR 0075 batch 2): the route Ask Mushi and the tab title match on.
    route: '/fixes',
    title: 'Fix progress',
    // The Workers tab never loads the pipeline, so it must not say it is loading it.
    summary:
      tab === 'workers'
        ? 'Workers on your computer'
        : noApps
          ? 'No apps yet, so no fixes are tracked'
          : data
          ? `${needYou} ${needYou === 1 ? 'item is' : 'items are'} stuck; ${waitingForFix} ${waitingForFix === 1 ? 'bug waits' : 'bugs wait'} for a fix${pausedByStop ? `. ${pausedByStop} by a safety stop` : ''}${handedLine && `.${handedLine.slice(0, -1)}`}`
          : page.error
            ? "Fix progress couldn't load"
            : 'Loading fix progress',
    questions: ['Why are my fixes not merging?', 'Which PRs are stuck, and why?', 'Why do my merge batches keep failing?'],
  })

  const confirmAction = useCallback(
    async (reason: string | undefined, note?: string, opts?: { commentOnPr: boolean; foldedInto?: string }) => {
      if (!pending) return
      const { action, key } = pending
      setBusyKey(key)
      try {
        const titles = new Map(closeList.map((c) => [c.id, `${c.prNumber ? `#${c.prNumber} ` : ''}${c.title}`]))
        const prove: ProveFixes = (ids) =>
          proof.ask({
            title: ids.length === 1 ? "Verify it's you: close 1 pull request" : `Verify it's you: close ${ids.length} pull requests`,
            action: 'close fixes',
            items: ids.map((id) => titles.get(id) ?? action.target),
            gate: false,
          })
        const out = await runPipelineAction(action.action, action.fixIds, reason, action.reportIds, note, { ...opts, prove })
        setResults((prev) => {
          const next = new Map(prev)
          for (const r of out) next.set(r.id, r)
          return next
        })
        if (out.some((r) => r.ok)) {
          setPending(null)
          toast.success(outcomeSummary(out))
        } else {
          // Refused: the dialog stays with what was typed.
          toast.error(outcomeSummary(out))
        }
      } finally {
        setBusyKey(null)
        reload()
      }
    },
    [pending, reload, toast, closeList, proof.ask],
  )

  const confirmTrain = useCallback(async () => {
    if (!trainAsk) return
    const all = trainAsk.projectIds.length > 1
    setTrainBusy(all ? 'all' : trainAsk.projectIds[0]!)
    try {
      const out: ActionOutcome[] = []
      for (const pid of trainAsk.projectIds) out.push(...(await retryTrains(pid)))
      setTrainResults((prev) => {
        const next = new Map(prev)
        for (const r of out) next.set(r.id, r)
        return next
      })
      if (all) {
        const left = out.filter((r) => r.ok).length
        ;(left > 0 ? toast.success : toast.info)(`${left} of ${out.length} queues sent a batch; each row says why the others did not.`)
      } else {
        const mine = out.find((r) => r.id === trainAsk.repo) ?? out[0]
        if (mine) (mine.ok ? toast.success : toast.info)(mine.message)
      }
    } finally {
      setTrainBusy(null)
      setTrainAsk(null)
      reload()
    }
  }, [trainAsk, reload, toast])

  const rejectedOf = (projectId: string) => data?.intake?.apps.find((a) => a.projectId === projectId)?.rejected ?? 0
  const sinceLabel = (since: string) => consoleDate(`${since}T00:00:00Z`, { timeZone: 'UTC' })
  const intakeRow = (p: PipelineData['projects'][number]) => {
    if (!data) return null
    const rej = data.intake?.apps.find((a) => a.projectId === p.id)
    return (
      <li key={p.id} className="flex flex-wrap items-baseline gap-x-2 text-fg-muted" data-testid={`pipeline-intake-${p.id}`}>
        <span className="text-fg-secondary">{p.name}:</span>
        {data.intake &&
          (rej && rej.rejected > 0 ? (
            <span className="font-medium text-danger-foreground" data-testid={`pipeline-intake-${p.id}-rejected`}>
              {rej.rejected} refused ({rej.byReason.slice(0, 3).map((r) => `${r.reason} ×${r.count}`).join(', ')}
              {rej.sdkPackages.length > 0 && `; sent by ${rej.sdkPackages.join(', ')}`}) ·
            </span>
          ) : (
            <span className="text-ok-foreground" data-testid={`pipeline-intake-${p.id}-rejected`}>
              0 refused since {sinceLabel(data.intake.since)} ·
            </span>
          ))}
        {p.lastDeploy ? (
          <span>
            last deploy seen {deployAge(p.lastDeploy.at, now)?.words ?? 'at an unknown time'}{p.lastDeploy.version ? ` (${p.lastDeploy.version})` : ''}
            {!p.lastDeploy.ok && ' and it failed'}
          </span>
        ) : (
          <span>no deploy recorded in 14 days</span>
        )}
      </li>
    )
  }

  /** What a list of groups needs to draw its items and run their actions. */
  const groupList = (groups: PipelineGroup[]): PipelineGroupsProps => ({
    groups,
    projectNames,
    showApp,
    now,
    busyKey,
    results,
    onAction: (action, key) => setPending({ action, key }),
    workerLanes: readOnly ? [] : workerLanes,
    readOnly,
    focusGroupId: searchParams.get('group'),
    topGroupId: top?.group.id ?? null,
  })

  // How fresh the page's numbers are. On the page, not in the bar: it came with the data and pushed the views to a second line.
  const updated = tab === 'workers' ? null : page.isValidating && !page.loading ? (
    <span className="text-2xs text-fg-muted">Updating…</span>
  ) : data ? (
    <span className="text-2xs tabular-nums text-fg-muted" data-testid="pipeline-updated">
      {/* Under a minute reads "just now", never "0 min ago" (2026-11-18). */}
      {now - Date.parse(data.generatedAt) < 60_000 ? 'Updated just now' : `Updated ${ageLabel(data.generatedAt, now)} ago`}
    </span>
  ) : null

  return (
    <div className={PAGE_CONTENT_STACK} data-testid="mushi-page-pipeline">
      <PageHeaderBar
        title="Fix progress"
        helpTitle="About fix progress"
        helpWhatIsIt="Every bug from report to deploy, where it is stuck, and the one button that moves it. Each bug moves from a report to a fix PR, an AI review, CI, a release batch, a merge and a deploy. This page shows how many are in each step now, which are stuck, and why."
        helpHowToUse="Start with the red stop on the line (▲): most of the stopped work waits there. What's stuck lists every reason once, the first to do on top, each with its count, its longest wait and its button. Open a reason to see its PRs with the failing checks or review findings, and the other things you can do. When one fix clears several reasons, the open row has one button for all of them. The age bar shows how long stuck work has waited. Press a stop on the line to list everything in it. Every action asks first."
      >
        {phone ? updated : null}
        {tab === 'pipeline' && (
          <Btn kind="bring" glyph="refresh" size="sm" variant="ghost" onClick={reload} disabled={page.isValidating} data-testid="pipeline-refresh">
            Refresh
          </Btn>
        )}
        {/* On a phone both switches share one line: one above the other they took a fifth of the screen. */}
        {phone ? (
          <PhoneLead>
            {projectId && (
              <SelectField aria-label="Which apps" value={scope} onChange={(e) => setScopeChoice(e.currentTarget.value as Scope)} className="w-28">
                {SCOPE_OPTIONS.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
              </SelectField>
            )}
            <SegmentedControl<Tab> value={tab} options={tabOptions} onChange={setTab} ariaLabel="Fix progress or workers" size="sm" />
          </PhoneLead>
        ) : projectId ? <SegmentedControl<Scope> value={scope} options={SCOPE_OPTIONS} onChange={setScopeChoice} ariaLabel="Which apps" size="sm" /> : null}
      </PageHeaderBar>

      {/* A local worker that stopped doing useful work is loud here too: the Workers tab is not the default. */}
      {tab === 'pipeline' && <WorkerFlagsStrip flags={workerFlags} workersHref={workersHref} />}

      {phone ? null : (
        <div className="relative">
          <SegmentedControl<Tab> appearance="tabs" value={tab} options={tabOptions} onChange={setTab} ariaLabel="Fix progress or workers" size="sm" />
          <span className="absolute right-0 top-2">{updated}</span>
        </div>
      )}

      {tab === 'workers' && readOnly && <ReadOnlyLine />}
      {tab === 'workers' && <WorkersPanel projectId={scope === 'project' ? projectId : null} now={now} />}

      {tab === 'pipeline' && page.error && <PageLoadError error={page.error} resource="fix progress" endpoint={path} onRetry={reload} />}
      {tab === 'pipeline' && page.loading && !data && !page.error && <PipelineSkeleton />}

      {/* No apps, nothing to track: say so and lead with the setup step, never "Every fix is moving"
          over an empty workspace (Screens 2026-12-10, review r4). */}
      {tab === 'pipeline' && data && noApps && <NoAppState fallback="none" purpose="track its fixes from report to deploy" />}

      {tab === 'pipeline' && data && !noApps && (
        <>
          {/* The status line is this page's posture: one sentence, its metrics and one action. */}
          <PagePosture
            slots={[
              {
                id: 'pipeline-status',
                priority: POSTURE_PRIORITY.status,
                children: (
                  <PageStatus
                    ariaLabel="Fix progress status"
                    // Red only for work that failed (or nothing can open a fix, or reports are lost at
                    // intake); stuck backlog alone is a warning (2026-11-18).
                    // With nothing stuck there is no colour at all (ADR 0163).
                    tone={counted.failing > 0 || nothingOpens || rejectedTotal > 0 ? 'danger' : needYou > 0 || handedLine ? 'warn' : 'neutral'}
                    sentence={
                      top && !heroRun
                        ? // No one button runs the top group (its choices are per report, or it closes reports):
                          // name it once, in What's stuck, instead of here, there and in the groups (live walk
                          // 2026-12-05: one reason said four times).
                          `Stuck for ${stuckReasons} ${stuckReasons === 1 ? 'reason' : 'reasons'}, under What's stuck.`
                        : top
                        ? // "Start here", not "the biggest": failed work leads, so a 42-report group led a 773-report backlog (round-3 review, 2026-11-19).
                          <>
                            Start here: <span className="font-medium">{top.group.label}</span>
                            {topApps && <span className="text-fg-secondary"> in {topApps}</span>}.
                            {/* The button runs the whole section: say so, so "10 PRs" beside "(12)" adds up (2026-12-04). */}
                            {heroRun?.section && heroRun.groupIds.length > 1 ? (
                              <span className="text-fg-secondary" data-testid="pipeline-top-scope">
                                {' '}
                                {ACTION_META[heroRun.action].label} covers {heroRun.groupIds.length - 1} more{' '}
                                {heroRun.groupIds.length === 2 ? 'group' : 'groups'} with it ({heroRun.ids.length} in all).
                              </span>
                            ) : null}
                          </>
                        : needYou > 0 && stuckReasons > 0
                          ? // Stuck, but no group has a step on this page (lead, 2026-12-10): say so plainly.
                            `Stuck for ${stuckReasons} ${stuckReasons === 1 ? 'reason' : 'reasons'}, and none has a step to take here. Each row under What's stuck says where it is fixed.`
                        : nothingOpens
                          ? pausedByStop
                            ? `${pausedByStop} by a safety stop, and nothing opened a fix in the last day.${handedLine}`
                            : agentCredits.state?.out
                            ? `${agentCreditsTitle(agentCredits.state)}, so nothing opens fixes. Nothing already open is stuck.${handedLine}`
                            : `Nothing already open is stuck, but nothing opened a fix in the last day.${handedLine}`
                          : `Nothing is stuck.${handedLine}`
                    }
                    // Each number once: "Waiting for a fix" is the Triaged stage's count and "Merged, 7 days"
                    // the pace row's, so they are not repeated here. Who opens fixes and intake rejections
                    // were calm cards at the bottom; they need you, so they lead (2026-11-18).
                    metrics={statusMetrics}
                    action={
                      heroRun ? (
                        <Btn kind={ACTION_KIND[heroRun.action]}
                          size="sm"
                          variant={ACTION_META[heroRun.action].variant === 'danger' ? 'ghost' : 'primary'}
                          loading={busyKey === heroRun.key}
                          disabled={busyKey != null && busyKey !== heroRun.key}
                          title={heroRun.ids.length < heroRun.listed ? `${heroRun.ids.length} of ${heroRun.listed} can take it; the others are listed with the reason.` : undefined}
                          onClick={() =>
                            setPending({
                              action: { action: heroRun.action, fixIds: heroRun.ids, reportIds: heroRun.reportIds, target: heroRun.target },
                              key: heroRun.key,
                            })
                          }
                          data-testid="pipeline-top-action"
                        >
                          {ACTION_META[heroRun.action].label}
                          {heroRun.ids.length > 1 ? ` (${heroRun.ids.length})` : ''}
                        </Btn>
                      ) : top ? (
                        <a href="#pipeline-stuck" className="text-xs font-medium text-accent-foreground hover:text-accent underline underline-offset-2" data-testid="pipeline-top-why">
                          See why →
                        </a>
                      ) : nothingOpens && pausedByStop ? (
                        // Fixes has the reason and its Reset.
                        <Btn kind="open" size="sm" variant="primary" onClick={() => navigate('/fixes')} data-testid="pipeline-top-paused">
                          See why and reset
                        </Btn>
                      ) : nothingOpens ? (
                        // Nothing opens fixes: the one thing to do is give the bugs someone who fixes them.
                        // /credits#who-fixes shows, per app, who fixes, who pays and the one step that is missing.
                        <Btn kind="open" size="sm" variant="primary" onClick={() => navigate('/credits#who-fixes')} data-testid="pipeline-top-workers">
                          Set up who fixes
                        </Btn>
                      ) : handedStage && handedLine && needYou === 0 ? (
                        <Btn kind="open" size="sm" variant="primary" onClick={() => setStage(handedStage.id)} data-testid="pipeline-top-handed">
                          See what to decide
                        </Btn>
                      ) : undefined
                    }
                    data-testid="pipeline-status"
                  />
                ),
              },
            ]}
          />
          <section className="layout-section" aria-label="Where the bugs are now">
            <PipelineFunnel stages={stages} selected={stage} onSelect={setStage} now={now} />
          </section>

          {/* One stage's groups, moving ones too, right under the line that chooses it. */}
          {stage ? (
            <Section
              title={`${stages.find((s) => s.id === stage)?.label ?? 'Stage'}: every group`}
              icon={<IconNetwork />}
              action={
                <Btn kind="quiet" size="sm" variant="ghost" onClick={() => setStage(null)} data-testid="pipeline-show-all-stuck">
                  Close
                </Btn>
              }
            >
              <p className="mb-2 text-sm text-fg-secondary" data-testid="pipeline-stage-plain">{STAGE_PLAIN[stage as keyof typeof STAGE_PLAIN]}.</p>
              <PipelineGroups {...groupList(stages.find((s) => s.id === stage)?.groups ?? [])} focusGroupId={null} />
            </Section>
          ) : null}

          {/* Every stuck group as one cause with one button (Home's and All apps' "Stuck N" open here). */}
          {readOnly && <ReadOnlyLine />}
          {causes.length > 0 && <div id="pipeline-stuck" className="scroll-mt-20">
            <StuckCausesPanel causes={causes} now={now} workerLanes={workerLanes} showApps={showApp} onChanged={reload} groupHref={groupHref} heroGroupIds={heroGroupIds} leadInStatus={Boolean(top && !heroRun) || (!top && needYou > 0 && stuckReasons > 0)} startGroupId={top && !heroRun ? top.group.id : null} list={groupList(stuckGroups)} />
          </div>}

          {/* How long the stuck work has waited, and the pace. One stuck group already shows its count and
              oldest age: the bar would say the same number again. */}
          {(stuckGroupCount > 1 || pace) && (
            <section className="layout-section space-y-3" aria-label="How long it takes">
              {stuckGroupCount > 1 && <StuckAgeBar ages={ages} />}
              {/* Who opens fixes is said once: while the "Apps no one fixes" tile shows, the pace row
                  and the card below don't repeat it (round-3 review, 2026-11-19). */}
              {pace && <PaceRow pace={pace} openersInTile={nobodyApps > 0} />}
            </section>
          )}

          {!data.ciReadable && (
            <Callout tone="warn" label="CI jobs">
              Mushi Mushi could not read the CI jobs just now, so PRs are judged by their check summary only. Refresh in a minute.
            </Callout>
          )}

          {/* Desktop (2026-12-10): the merge batches in the main column; who opens
              fixes, dismissed bugs and incoming reports beside them, instead of three more panels down
              the left. On a phone they follow, as before. */}
          <PageColumns
            asideLabel="Who opens fixes, dismissed bugs and incoming reports"
            aside={
              <>
                {data.dispatchers && data.dispatchers.length > 0 && (
                  <details className="group layout-section" id="pipeline-openers" data-testid="pipeline-openers">
                    <summary className="flex cursor-pointer list-none flex-wrap items-center gap-x-2 text-sm font-semibold text-fg max-sm:min-h-10 [&::-webkit-details-marker]:hidden">
                      <span className="text-fg-muted"><IconBolt size={16} /></span>
                      Who opens fixes
                      <span className="ml-auto text-fg-muted motion-safe:transition-transform group-open:rotate-90 max-sm:hidden"><IconChevronRight size={16} /></span>
                      {openers && (
                        <span className="basis-full text-xs font-normal text-fg-secondary">
                          {openerSummaryLine(openers, nobodyApps === 0)}
                          {data.dispatchers.some((d) => d.problem) ? ' · auto-fix cannot start on some apps' : ''}
                        </span>
                      )}
                    </summary>
                    <div className="mt-3 border-t border-rule-subtle pt-3">
                      {openerParts && (
                        <StackedShareBar
                          className="mb-2 max-w-md"
                          ariaLabel="Apps by who opened a fix in the last 24 hours"
                          segments={[
                            { key: 'server', label: 'Server', value: openerParts.serverOnly, barClass: 'bg-brand', textClass: 'text-brand', glyph: '●' },
                            { key: 'local', label: 'Local', value: openerParts.localOnly, barClass: 'bg-info', textClass: 'text-info', glyph: '■' },
                            { key: 'both', label: 'Both', value: openerParts.both, barClass: 'bg-ok', textClass: 'text-ok', glyph: '◆' },
                            { key: 'nobody', label: 'Nobody', value: openerParts.nobody, barClass: 'bg-danger', textClass: 'text-danger', glyph: '▲' },
                          ]}
                        />
                      )}
                      <p className="mb-2 text-xs text-fg-muted">
                        The server opens fixes on its own only with an active Cursor key that has spend-down on. Local lanes are your own <code>mushi work</code> runs; set them up on the{' '}
                        <Link to="/pipeline?tab=workers" className="text-accent-foreground hover:text-accent underline underline-offset-2 max-sm:py-3">
                          Workers
                        </Link>{' '}
                        tab.
                      </p>
                      <FixOpeners dispatchers={data.dispatchers} now={now} />
                    </div>
                  </details>
                )}

                {/* Dismissed bugs as three figures; the goal counts only a person's one-at-a-time dismissals (R7). */}
                <DismissedMeasure projectId={scope === 'project' ? projectId : null} />
                <Section title="Incoming reports and deploys" id="pipeline-intake" icon={<IconShieldCheck />}>
                  <ul className="space-y-1.5 text-xs" data-testid="pipeline-intake">
                    <li className="flex flex-wrap items-baseline gap-x-2">
                      <span className="font-medium text-fg">Reports the server refused, last 7 days</span>
                      {!data.intake && (
                        <span className="text-fg-muted" data-testid="pipeline-intake-not-recorded">not recorded yet</span>
                      )}
                      <Link to="/connect#connect-sdk-health" className="text-2xs font-medium text-accent-foreground hover:text-accent underline underline-offset-2 max-sm:inline-flex max-sm:min-h-10 max-sm:items-center">
                        SDK health →
                      </Link>
                    </li>
                    {(() => {
                      // Only apps with something to say get their own line (2026-11-18): a rejection or a
                      // failed deploy. The quiet rest fold into one "N apps: 0 rejected" line.
                      const loud = data.intake ? data.projects.filter((p) => rejectedOf(p.id) > 0 || (p.lastDeploy != null && !p.lastDeploy.ok)) : data.projects
                      const quiet = data.intake ? data.projects.filter((p) => !loud.includes(p)) : []
                      if (quiet.length < 2) return data.projects.map(intakeRow)
                      const seen = quiet.filter((p) => p.lastDeploy).length
                      return (
                        <>
                          {loud.map(intakeRow)}
                          <li>
                            <details className="group" data-testid="pipeline-intake-quiet">
                              <summary className="cursor-pointer list-none text-fg-secondary hover:text-fg">
                                <span className="inline-block transition-transform group-open:rotate-90" aria-hidden="true">▸</span>{' '}
                                {quiet.length} apps: 0 refused since {sinceLabel(data.intake!.since)}
                                <span className="text-fg-muted"> · {seen === 0 ? 'no deploy recorded in 14 days' : `${seen} with a deploy seen`}</span>
                              </summary>
                              <ul className="mt-1 space-y-1.5 pl-4">{quiet.map(intakeRow)}</ul>
                            </details>
                          </li>
                        </>
                      )
                    })()}
                  </ul>
                </Section>
              </>
            }
          >
          <Section
            title="Merge batches, last 7 days"
            id="pipeline-trains"
            icon={<IconReleases />}
            action={
              data.trains.length > 1 && !readOnly ? (
                <Btn kind="send" glyph="merge"
                  size="sm"
                  variant="ghost"
                  loading={trainBusy === 'all'}
                  disabled={trainBusy != null}
                  onClick={() => setTrainAsk({ projectIds: [...new Set(data.trains.map((t) => t.projectId))], repo: `${data.trains.length} repos` })}
                  data-testid="pipeline-trains-retry-all"
                >
                  Run every merge queue now
                </Btn>
              ) : undefined
            }
          >
            <TrainHistory
              trains={data.trains}
              projectNames={projectNames}
              showApp={showApp}
              now={now}
              busyProjectId={trainBusy}
              results={trainResults}
              onRetry={readOnly ? undefined : (pid, repo) => setTrainAsk({ projectIds: [pid], repo })}
            />
          </Section>
          </PageColumns>
        </>
      )}

      {proof.dialog}
      {pending && (
        <PipelineActionDialog pending={pending.action} busy={busyKey != null} closeList={closeList} onConfirm={(r, n, o) => void confirmAction(r, n, o)} onCancel={() => setPending(null)} />
      )}
      {trainAsk && (
        <ConfirmDialog confirmKind="send"
          title={trainAsk.projectIds.length > 1 ? 'Run every merge queue now' : 'Run the merge queue now'}
          body={`Mushi Mushi checks ${trainAsk.projectIds.length > 1 ? 'each app’s queue' : 'this app’s queue'} now: a merge batch leaves if its interval is up and approved, green PRs are ready. Otherwise it says when the next one may leave.`}
          details={<span>{trainAsk.repo}</span>}
          confirmLabel="Run now"
          loading={trainBusy != null}
          onConfirm={() => void confirmTrain()}
          onCancel={() => setTrainAsk(null)}
        />
      )}
    </div>
  )
}

/**
 * One labelled figure in the pace row: a muted label, the number in mono, a short note. The label
 * and its number never part; the note wraps. At 390 the whole figure on one line ("Fixes started,
 * 24 h 26 (23 by your worker, 3 by cloud agents)") pushed the page 22 px sideways (2026-12-05).
 */
function PaceFigure({ label, value, note, testId }: { label: string; value: string | number; note?: string | null; testId: string }) {
  return (
    <span className="min-w-0" data-testid={testId}>
      <span className="whitespace-nowrap">
        <span className="text-fg-muted">{label}</span> <span className="font-bold tabular-nums text-fg">{value}</span>
      </span>
      {note && <span className="text-fg-muted"> ({note})</span>}
    </span>
  )
}

/**
 * The pace as a short row of labelled figures, not a paragraph (2026-11-18). `openersInTile`: the
 * status's "Apps no one fixes" tile counts the apps with no fix, so the row drops its "none for …"
 * list and a "Fixes started 0" that only restates it (round-3 review, 2026-11-19).
 */
/** @internal Exported for tests. */
export function PaceRow({ pace, openersInTile = false }: { pace: PaceFigures; openersInTile?: boolean }) {
  const quiet = openersInTile ? [] : pace.quietApps
  const started = pace.started24h != null && !(openersInTile && pace.started24h === 0)
  return (
    <p className="flex flex-wrap items-baseline gap-x-4 gap-y-1 border-t border-rule-subtle pt-2 text-sm" data-testid="pipeline-pace">
      <span className="font-medium text-fg-secondary">Pace</span>
      <PaceFigure label="Merged, 7 days" value={pace.merged7} note={pace.rate} testId="pipeline-pace-merged" />
      {pace.clears && <PaceFigure label="Backlog clears in" value={`~${pace.clears}`} testId="pipeline-pace-clears" />}
      {started && <PaceFigure label="Fixes started, 24 hours" value={pace.started24h!} note={pace.startedBy} testId="pipeline-pace-started" />}
      {quiet.length > 0 && (
        <span className="text-fg-muted" title={quiet.join(', ')} data-testid="pipeline-pace-quiet">
          none for {quiet.length > 3 ? `${quiet.slice(0, 3).join(', ')} +${quiet.length - 3}` : quiet.join(', ')}
        </span>
      )}
    </p>
  )
}
