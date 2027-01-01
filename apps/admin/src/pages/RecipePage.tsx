// mushi-mushi-allowlist: a page of panes (pageFrameForPath): Layout adds no padding here, so there is no stack root; each pane pads itself with PANE_PAD
/**
 * FILE: apps/admin/src/pages/RecipePage.tsx
 * PURPOSE: /recipe — the App blueprint (ADR 0016): the eight parts the app is made of as a small
 *          plan, then the risk checks that are not met and the parts to look at, worst first, beside the
 *          one in hand. What is fine is folded. A second view draws the parts as a large diagram. The blueprint is what every diagnosis reads to respect the app's own
 *          tokens and schema. Not checked is never shown as a pass.
 *
 * Data: GET /v1/admin/projects/:id/recipe, …/recipe/elements/:element (the part in hand), …/radar,
 *       …/vulnerabilities; POST …/recipe/refresh (1 per 5 min), POST …/radar/run (1 per 10 min)
 * Address: ?item= the one in hand (a part's key, a check's rule id, or "file"), ?view=diagram
 */

import { lazy, Suspense, useCallback, useMemo, useRef, useState, type ReactNode } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import type { KnownHolesView } from '../components/code-health/KnownHolesPane'
import { CopyPromptButton } from '../components/gates/CopyFixPromptButton'
import { NoAppState } from '../components/NoAppState'
import { PageHeaderBar } from '../components/PageHeaderBar'
import { groupRadarDetectors } from '../components/portfolio/portfolioView'
import { useActiveProjectId } from '../components/ProjectSwitcher'
import { fixAllHolesPrompt, holeRowsFromFindings, holeRowsFromGroups, holesSplit, type HoleRow } from '../components/recipe/dependencyHoles'
import { PartPane } from '../components/recipe/PartPane'
import { PartPlan } from '../components/recipe/PartPlan'
import { RecipeFilePane, recipeFileState } from '../components/recipe/RecipeFilePane'
import { elementsBehindWorst, elementStateMeta, orderedRecipeElements, partStatus, reasonAfterState, worstFirst } from '../components/recipe/recipeState'
import { DEPENDENCY_RULE, findingsInAll, rankProblems, recipeVerdict, riskSplit } from '../components/recipe/recipeVerdict'
import { RiskCheckPane, shipWords } from '../components/recipe/RiskCheckPane'
import { checkFixPrompt, riskCheckMark, type RiskCheck } from '../components/recipe/riskChecks'
import { RunLine } from '../components/signal/RunLine'
import { StatusPill, type RunStatus } from '../components/signal/StatusMark'
import { PanelSkeleton } from '../components/skeletons/PanelSkeleton'
import { PaneBody } from '../components/split/PaneBody'
import { PaneItem } from '../components/split/PaneItem'
import { PaneGroup } from '../components/split/PaneList'
import { Btn, ErrorAlert, SegmentedControl } from '../components/ui'
import { apiErrorText } from '../lib/apiErrorText'
import { blueprintFindings } from '../lib/checkCardStatus'
import { LINK_ACCENT } from '../lib/chipTone'
import { PANE_FROM_REM, PANE_PAD, TOP_LINE_CLASS } from '../lib/pageLayout'
import type { RadarView } from '../lib/radarTypes'
import type { RecipeElementSummary, RecipeRefreshResult, RecipeResponse } from '../lib/recipeTypes'
import { apiFetchMutate } from '../lib/supabase'
import { useToast } from '../lib/toast'
import { ReadOnlyLine } from '../components/ReadOnlyLine'
import { useEntitlements } from '../lib/useEntitlements'
import { useFollowRun } from '../lib/useFollowRun'
import { usePageData } from '../lib/usePageData'
import { usePaneList, withParam } from '../lib/usePaneList'
import { useWideBody } from '../lib/useWideBody'
import { RECIPE_VIEWS as VIEWS } from '../lib/pageTabs'

const RecipeFlow = lazy(() => import('../components/recipe/RecipeFlow').then((m) => ({ default: m.RecipeFlow })))

type View = 'list' | 'diagram'

type GroupId = 'risk' | 'parts' | 'unchecked' | 'fine' | 'passing'
const GROUPS: ReadonlyArray<{ id: GroupId; title: string; folds: boolean }> = [
  { id: 'risk', title: 'Risk checks to look at', folds: false },
  { id: 'parts', title: 'Parts of your app to look at', folds: false },
  { id: 'unchecked', title: 'Risk checks not checked yet', folds: true },
  { id: 'fine', title: 'Parts that are OK', folds: true },
  { id: 'passing', title: 'Risk checks passing', folds: true },
]

/** The recipe file's id in the address, beside the parts' keys and the checks' rule ids. */
const FILE = 'file'

interface Row {
  id: string
  group: GroupId
  name: string
  at: string | null
  status: RunStatus
  label: string
  words: string
  check?: RiskCheck
  part?: RecipeElementSummary
}

/** With no result after this long, the page says so. */
const FOLLOW_MS = 5 * 60_000

export function RecipePage() {
  const projectId = useActiveProjectId()
  if (projectId) return <Blueprint key={projectId} projectId={projectId} />
  return (
    <Frame tabs={null}>
      <div className={PANE_PAD}>
        <NoAppState purpose="see what it is built from" />
      </div>
    </Frame>
  )
}

/** The page's top line, and what fills the window under it. */
function Frame({ tabs, actions, children }: { tabs: ReactNode; actions?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex min-h-0 w-full min-w-0 flex-1 flex-col" data-testid="mushi-page-content">
      <div className={TOP_LINE_CLASS.panes}>
        <PageHeaderBar
          title="What it is built from"
          strip={tabs}
          helpTitle="What is this page?"
          helpWhatIsIt="What this app is made of (database, design system, pages, automated checks, CI builds, what is live, environment variables and connected tools) and whether each part works. Mushi Mushi hands this to every diagnosis, so a fix respects your own design and database. The risk checks look for problems that never throw an error: store rules, an expiring domain, a broken privacy link, a known hole in a dependency."
          helpHowToUse="Start at the top of the list: the worst comes first, and picking a row shows what is wrong and how to fix it. Not checked is never a pass. A part that is not set up is optional. To declare design tokens, deploy targets and budgets, add a file named mushi.recipe.json at your repo root."
          helpFlowPath="/recipe"
        >
          {actions}
        </PageHeaderBar>
      </div>
      {children}
    </div>
  )
}

function Blueprint({ projectId }: { projectId: string }) {
  const toast = useToast()
  const { canEditProject } = useEntitlements()
  const locked = !canEditProject
  const [params, setParams] = useSearchParams()
  const [bodyRef, wide] = useWideBody<HTMLDivElement>(PANE_FROM_REM)
  const [toggled, setToggled] = useState<Partial<Record<GroupId, boolean>>>({})
  const [refreshing, setRefreshing] = useState(false)
  const [starting, setStarting] = useState(false)

  const base = `/v1/admin/projects/${projectId}`
  const recipe = usePageData<RecipeResponse>(`${base}/recipe`)
  const radar = usePageData<RadarView>(`${base}/radar`)
  const vulns = usePageData<KnownHolesView>(`${base}/vulnerabilities`)

  const view: View = params.get('view') === 'diagram' ? 'diagram' : 'list'
  const picked = params.get('item')
  const elements = useMemo(() => orderedRecipeElements(recipe.data?.elements), [recipe.data])
  const holes = useMemo(() => dependencyRows(vulns.data, radar.data), [vulns.data, radar.data])
  const verdict = useMemo(
    () =>
      recipeVerdict({
        detectors: radar.data?.detectors ?? null,
        holes: holesSplit(holes ?? []).shipped,
        behind: recipe.data ? elementsBehindWorst(elements).map((e) => ({ key: e.key, label: e.label, unchecked: elementStateMeta(e.state).state === 'unknown' })) : [],
      }),
    [radar.data, holes, recipe.data, elements],
  )

  const all = useMemo(() => {
    const checks = radar.data ? groupRadarDetectors(radar.data.detectors) : null
    const checkRow = (group: GroupId) => (d: RiskCheck): Row => {
      const mark = riskCheckMark(d)
      const words = d.state === 'error' ? 'Run it again' : d.ruleId === DEPENDENCY_RULE && holes?.length ? [d.reason, shipWords(holes)].filter(Boolean).join(' ') : d.reason
      return { id: d.ruleId, group, name: d.title, at: d.checkedAt, status: mark.status, label: mark.label, words, check: d }
    }
    const rows: Row[] = checks ? rankProblems(checks.problems).map(checkRow('risk')) : []
    if (recipe.data) {
      const file = recipeFileState(recipe.data.manifest)
      const fileRow: Row = { id: FILE, group: file.status === 'passed' ? 'fine' : 'parts', name: 'Recipe file', at: recipe.data.manifest.capturedAt, status: file.status, label: file.label, words: file.words }
      const parts = worstFirst(elements).map((e): Row => {
        const meta = elementStateMeta(e.state, e.lastCheckedAt)
        return { id: e.key, group: meta.state === 'ok' ? 'fine' : 'parts', name: e.label, at: e.lastCheckedAt, status: partStatus(meta.state), label: meta.label, words: reasonAfterState(e.reason, meta.label), part: e }
      })
      // A broken file stands with the parts that need the person; one that is fine, or not there, comes last.
      const at = file.problems.length > 0 ? parts.filter((r) => r.status === 'failed' || r.status === 'waiting').length : parts.length
      rows.push(...parts.slice(0, at), fileRow, ...parts.slice(at))
    }
    if (checks) rows.push(...checks.notChecked.map(checkRow('unchecked')), ...checks.passing.map(checkRow('passing')))
    // In the order the groups stand on the page, so the next row is the one below.
    return GROUPS.flatMap((g) => rows.filter((r) => r.group === g.id))
  }, [radar.data, recipe.data, elements, holes])

  // A folded group opens for the row a link names, until the person folds it again.
  const isOpen = (g: GroupId) => toggled[g] ?? (!GROUPS.find((x) => x.id === g)!.folds || all.some((r) => r.group === g && r.id === picked))
  const rows = all.filter((r) => isOpen(r.group))

  // Both reads first: otherwise the first row, and what the pane shows, changes under the person's eyes.
  const read = useRef(false)
  if ((recipe.data || recipe.error) && (radar.data || radar.error)) read.current = true

  // On a phone the pane has the page, so the browser's Back returns to the list.
  const show = (id: string | null) => setParams((now) => withParam(now, 'item', id), { replace: wide !== false || id === null || picked !== null, preventScrollReset: true })
  const inHand = usePaneList<Row>({ rows: read.current ? rows : [], idOf: (r) => r.id, picked, scopeKey: projectId, onPick: show, wide, noun: 'row' })
  const row = wide === false && (picked === null || inHand.missing) ? null : inHand.row

  // ── Run checks: started here, followed until the result changes ──
  const checkedAt = radar.data ? (radar.data.checkedAt ?? null) : undefined
  const checks = useFollowRun({
    mark: checkedAt,
    read: () => {
      radar.reload()
      vulns.reload()
    },
    limitMs: FOLLOW_MS,
  })
  const following = checks.state === 'running'
  const run = async () => {
    setStarting(true)
    try {
      const res = await apiFetchMutate<{ started: boolean }>(`${base}/radar/run`, { method: 'POST', body: '{}' })
      if (res.ok) checks.start(checkedAt)
      else toast.error('The checks could not start', apiErrorText(res.error, 'Try again in a moment.'))
    } catch {
      toast.error('The checks could not start', 'Check your connection and try again.')
    } finally {
      setStarting(false)
    }
  }
  const refresh = async () => {
    setRefreshing(true)
    try {
      const res = await apiFetchMutate<RecipeRefreshResult>(`${base}/recipe/refresh`, { method: 'POST', body: '{}' })
      if (!res.ok || !res.data) toast.error('Not refreshed', apiErrorText(res.error, 'Try again in a moment.'))
      // A 200 can still carry a failed refresh: say why.
      else if (!res.data.ok) toast.error('Not refreshed', res.data.reason || 'The repo could not be read.')
      else toast.success('Refreshed', res.data.reason || undefined)
    } catch {
      toast.error('Not refreshed', 'Check your connection and try again.')
    } finally {
      setRefreshing(false)
      recipe.reload()
    }
  }

  const running = starting || following
  const lead = leadAction({ next: verdict.next, holes, radar: radar.data, inHand: row?.id ?? null, locked, running, onRun: () => void run(), onShow: (id) => inHand.pick(id) })
  const leadRuns = verdict.next?.kind === 'run' || verdict.next?.kind === 'rerun'
  const actions = locked ? null : (
    <>
      {leadRuns && lead ? null : (
        <Btn kind="run" size="sm" variant="ghost" onClick={() => void run()} loading={starting} disabled={running} title="Run every risk check for this app now">
          Run checks
        </Btn>
      )}
      <Btn
        kind="bring"
        glyph="refresh"
        size="sm"
        variant="ghost"
        onClick={() => void refresh()}
        loading={refreshing}
        disabled={refreshing}
        title="Read your repo again (recipe file, design tokens, CI builds and environment variables) and rebuild this page"
      >
        Refresh
      </Btn>
    </>
  )

  // From the diagram a card opens in the list, and Back returns to the diagram.
  const openPart = useCallback((key: string) => setParams((now) => withParam(withParam(now, 'view', null), 'item', key)), [setParams])
  const instead = !read.current ? (
    <PanelSkeleton rows={5} label="Loading the parts of your app" inCard={false} />
  ) : !recipe.data && !radar.data ? (
    <ErrorAlert title="Your app’s parts and risk checks could not be read" message={recipe.error ?? undefined} onRetry={() => { recipe.reload(); radar.reload() }} />
  ) : view === 'diagram' ? (
    <Suspense fallback={<PanelSkeleton rows={5} label="Loading the diagram" inCard={false} />}>
      <RecipeFlow elements={elements} selectedKey={null} onSelect={openPart} />
    </Suspense>
  ) : null

  // The answer is the first sentence; where to start reads under it.
  const cut = verdict.sentence.indexOf('. ') + 1
  const [answer, then] = cut > 0 ? [verdict.sentence.slice(0, cut), verdict.sentence.slice(cut)] : [verdict.sentence, null]
  const found = findingsInAll(blueprintFindings(elements))
  const split = riskSplit(all.flatMap((r) => (r.group === 'risk' && r.check ? [r.check] : [])))
  const head = (
    <div className="layout-nested flex shrink-0 flex-col bg-surface-raised">
      <div className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-rule-subtle px-4 py-1.5 text-sm" data-testid="recipe-status" data-tone={verdict.tone}>
        <p className="min-w-0 flex-1 basis-64 text-fg">
          <span className="ground-word block">{answer}</span>
          {then}
        </p>
        {lead}
      </div>
      {recipe.data ? <PartPlan elements={elements} inHand={row?.id ?? null} onOpen={(key) => inHand.pick(key)} /> : null}
      {locked ? <div className="border-b border-rule-subtle px-4 py-2"><ReadOnlyLine /></div> : null}
      <RunLine
        testId="recipe-running"
        className="border-b border-rule-subtle px-4 py-2"
        state={checks.state}
        running="The checks are running. The results show here by themselves."
        ended={{ status: 'idle', text: 'The checks have ended. Their results are below.' }}
        late="No new results after 5 minutes. The checks also run by themselves every day."
      />
      {recipe.error ? <div className="border-b border-rule-subtle px-4 py-3"><ErrorAlert title="The parts of your app could not be read" message={recipe.error} onRetry={recipe.reload} /></div> : null}
      {radar.error ? <div className="border-b border-rule-subtle px-4 py-3"><ErrorAlert title="The risk checks could not be read" message={radar.error} onRetry={radar.reload} /></div> : null}
      {inHand.missing ? <p className="border-b border-rule-subtle px-4 py-3 text-sm text-fg-secondary" data-testid="recipe-item-missing">The row in this link is not in this app’s list.</p> : null}
    </div>
  )

  const list = (
    <>
      {GROUPS.map((g) => {
        const inGroup = all.filter((r) => r.group === g.id)
        if (inGroup.length === 0) return null
        const open = isOpen(g.id)
        return (
          <PaneGroup
            key={g.id}
            strong
            title={g.title}
            count={inGroup.length}
            after={g.id === 'parts' && found ? <span className="ml-auto font-normal text-fg-secondary" title="Every finding on a part that needs you, the number Checks shows for What it is built from">{found}</span> : g.id === 'risk' && split ? <span className="ml-auto font-normal text-fg-secondary" data-testid="recipe-risk-split">{split}</span> : null}
            open={open}
            onToggle={g.folds ? () => setToggled((now) => ({ ...now, [g.id]: !open })) : undefined}
            data-testid={`recipe-${g.id}`}
          >
            <ul aria-label={g.title}>
              {inGroup.map((r) => (
                <PaneItem
                  key={r.id}
                  id={r.id}
                  name={r.name}
                  at={r.at}
                  current={wide === true && inHand.rowId === r.id}
                  to={{ search: withParam(params, 'item', r.id).toString() }}
                  onPick={() => inHand.pick(r.id)}
                  data-testid="recipe-row"
                >
                  <StatusPill status={r.status} label={r.label} className="text-sm! text-fg!" />
                  <span className="min-w-0 flex-1 basis-40 truncate" title={r.words}>{r.words}</span>
                </PaneItem>
              ))}
            </ul>
          </PaneGroup>
        )
      })}
      <p className="px-4 py-3 text-sm text-fg-secondary">
        Mushi Mushi's own setup checks are on the <Link to="/fullstack-audit" className={LINK_ACCENT}>Front to back check</Link> page.
      </p>
    </>
  )

  const pane = !row ? null : row.check ? (
    <RiskCheckPane check={row.check} holes={holes} locked={locked} running={running} onRun={() => void run()} />
  ) : row.part ? (
    // A refresh builds the page anew, and the part's details with it.
    <PartPane key={`${row.id}:${recipe.data?.generatedAt ?? ''}`} projectId={projectId} element={row.part} mayChange={canEditProject} />
  ) : recipe.data ? (
    <RecipeFilePane manifest={recipe.data.manifest} builtAt={recipe.data.generatedAt} />
  ) : null

  return (
    <Frame
      tabs={
        <SegmentedControl<View>
          appearance="tabs"
          size="sm"
          scrollable
          ariaLabel="How to show the parts"
          value={view}
          options={VIEWS}
          onChange={(next) => setParams((now) => withParam(withParam(now, 'item', null), 'view', next === 'diagram' ? next : null), { replace: true })}
        />
      }
      actions={actions}
    >
      <PaneBody
        bodyRef={bodyRef}
        wide={wide}
        instead={instead}
        id="recipe"
        listName="list of parts"
        listRef={inHand.listRef}
        listTestId="recipe-list"
        head={head}
        list={list}
        label="The selected check or part"
        itemId={row?.id ?? null}
        pane={pane}
        back={picked && !inHand.missing && view === 'list' ? { label: 'Back to the list', noun: 'row', onBack: () => show(null), onPrevious: inHand.onPrevious, onNext: inHand.onNext } : null}
      />
    </Frame>
  )
}

/**
 * Dependency holes as table rows: the structured /vulnerabilities groups when that read has
 * them, otherwise the radar's own finding sentences; null while neither has answered.
 */
function dependencyRows(vulns: KnownHolesView | null, radar: RadarView | null): HoleRow[] | null {
  const fromGroups = vulns?.available && vulns.groups.length > 0 ? holeRowsFromGroups(vulns.groups) : []
  if (fromGroups.length > 0) return fromGroups
  const check = radar?.detectors.find((d) => d.ruleId === DEPENDENCY_RULE)
  if (check?.state === 'finding') return holeRowsFromFindings(check.findings).rows
  return vulns || radar ? [] : null
}

/** The lead's one button: whatever fixes the worst thing on the page. None when the pane already shows it. */
function leadAction({ next, holes, radar, inHand, locked, running, onRun, onShow }: {
  next: ReturnType<typeof recipeVerdict>['next']
  holes: HoleRow[] | null
  radar: RadarView | null
  inHand: string | null
  locked: boolean
  running: boolean
  onRun: () => void
  onShow: (id: string) => void
}): ReactNode {
  if (!next) return null
  // The part in the pane has the page's filled button; the line over the list then stands beside it, outlined.
  const second = inHand !== null
  if (next.kind === 'fix-holes' && holes && holes.length > 0) {
    return inHand === DEPENDENCY_RULE ? null : <CopyPromptButton variant={second ? 'tonal' : 'primary'} text={fixAllHolesPrompt(holes)} label="Fix all holes: copy prompt" title="One prompt for your editor that makes every upgrade" testId="recipe-lead-fix-holes" />
  }
  if (next.kind === 'fix-check') {
    const d = radar?.detectors.find((x) => x.ruleId === next.ruleId)
    if (d && d.findings.length > 0) return inHand === d.ruleId ? null : <CopyPromptButton variant={second ? 'tonal' : 'primary'} text={checkFixPrompt(d)} label="Copy fix prompt" testId="recipe-lead-fix-check" />
  }
  if (next.kind === 'element') {
    return inHand === next.key ? null : <Btn kind="open" glyph="none" size="sm" variant={second ? 'ghost' : 'primary'} onClick={() => onShow(next.key)}>Show how to fix {next.label}</Btn>
  }
  return locked ? null : <Btn kind="run" size="sm" variant="primary" onClick={onRun} loading={running} disabled={running}>Run checks</Btn>
}
