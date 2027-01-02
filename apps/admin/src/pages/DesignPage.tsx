/**
 * FILE: apps/admin/src/pages/DesignPage.tsx
 * PURPOSE: /design — the app's design system (Plan 019 §1.2). Tokens: the files that use a hard-coded style,
 *          worst first, then the checks (drift, token files, contrast) and the tokens themselves, beside the
 *          one in hand. Directions: every art direction side by side. A token or rule edit becomes a draft
 *          pull request: preview the diff, then confirm. Nothing is written to the repo from here.
 *
 * Data: GET  /v1/admin/projects/:id/design[?direction=]  → DesignPlaneResponse
 *       GET  /v1/admin/projects/:id/design/deviance      → up to 200 stored findings; polled while a scan runs
 *       GET  /v1/admin/projects/:id/design/settings      → DriftPane (what a high score does)
 *       POST /v1/admin/projects/:id/design/changes       → DesignChangeResult
 *       POST /v1/admin/projects/:id/design/deviance/run  → DesignDevianceRunResult (202, the scan runs on)
 * Address: ?view=directions; ?item= the row in hand ("file:<path>", "drift", "token-files", "contrast",
 *          "tokens-<kind>", "css" or "components").
 *
 * The edit queue, the rule drafts and both previews live at the top of the page: another row or another
 * token set must not drop them.
 */

import { useCallback, useMemo, useRef, useState, type ReactNode } from 'react'
import { useSearchParams } from 'react-router-dom'
import { ComponentInventory } from '../components/design/ComponentInventory'
import { ContrastPane } from '../components/design/ContrastPane'
import { CssScopeColumns } from '../components/design/CssScopeColumns'
import { DesignFilePane, fileMark } from '../components/design/DesignFilePane'
import { allFilesFixPrompt, designLead, groupFindingsByFile, type FileGroup } from '../components/design/designFindings'
import { contrastState, driftState, readProblem, tokenFilesState, totalFindings, type CheckState } from '../components/design/designStates'
import { editKey, ruleLabel, sectionTokens, swatchTokens, TOKEN_SECTION_LABEL, type RuleChange, type TokenSection } from '../components/design/designTokens'
import { DirectionsBoard } from '../components/design/DirectionsBoard'
import { DriftPane } from '../components/design/DriftPane'
import { DriftTrend } from '../components/design/DriftTrend'
import { DriftRulesDrawer, type RuleDrafts } from '../components/design/DriftRulesDrawer'
import { TokenFilesPane } from '../components/design/TokenFilesPane'
import { TokenQueueDrawer } from '../components/design/TokenQueueDrawer'
import { TokensPane } from '../components/design/TokensPane'
import { changeLocksInputs, useDesignChange } from '../components/design/useDesignChange'
import { describeDevianceSettle, useDeviancePoll, type DevianceRunNotice, type DevianceSettle } from '../components/design/useDeviancePoll'
import { CopyPromptButton } from '../components/gates/CopyFixPromptButton'
import { NoAppState } from '../components/NoAppState'
import { PageHeaderBar } from '../components/PageHeaderBar'
import { useActiveProjectId } from '../components/ProjectSwitcher'
import { ReadOnlyLine } from '../components/ReadOnlyLine'
import { isFormatNote } from '../components/recipe/recipeIssueLabels'
import { RecipeIssueList } from '../components/recipe/RecipeIssueList'
import { StatusMark, StatusPill } from '../components/signal/StatusMark'
import { PanelSkeleton } from '../components/skeletons/PanelSkeleton'
import { PaneBody } from '../components/split/PaneBody'
import { PaneItem } from '../components/split/PaneItem'
import { PaneGroup } from '../components/split/PaneList'
import { Btn, ErrorAlert, RelativeTime, SegmentedControl } from '../components/ui'
import { PageFirstStep } from '../components/ui/page-first-step'
import { docsUrl } from '../lib/docsUrl'
import { pluralizeWithCount } from '../lib/format'
import { PAGE_CONTENT_STACK, PANE_FROM_REM, PANE_PAD, TOP_LINE_CLASS } from '../lib/pageLayout'
import type { DesignActionSettingsView, DesignDevianceResponse, DesignDevianceRunResult, DesignEditability, DesignPlaneResponse, DesignRuleId, DesignTokenSet, TokenEdit } from '../lib/recipeTypes'
import { STATUS_WORD_MARK, STATUS_WORD_TEXT } from '../lib/statusWords'
import { apiFetchMutate } from '../lib/supabase'
import { useEntitlements } from '../lib/useEntitlements'
import { usePageData } from '../lib/usePageData'
import { usePaneList, withParam } from '../lib/usePaneList'
import { useWideBody } from '../lib/useWideBody'

/**
 * Exported for tests; page modules are knip entries, so it carries no tag. No token was read: the page is one
 * first step. A set with tokens, or any set at all, is a set-up page.
 */
export function designNotSetUp(design: Pick<DesignPlaneResponse, 'tokens' | 'sets'>): boolean {
  return design.tokens.length === 0 && design.sets.length === 0
}

type DesignView = 'tokens' | 'directions'

/** A viewer, or no design read yet. */
const NOT_EDITABLE: DesignEditability = { enabled: false, reason: 'You can look at this app, not change it.', tokenFiles: [], manifestWritable: false }

const VIEW_OPTIONS = [
  { id: 'tokens', label: 'Tokens' },
  { id: 'directions', label: 'Directions' },
] as const

type GroupId = 'files' | 'checks' | 'tokens'

interface Row {
  id: string
  group: GroupId
  name: string
  at?: string | null
  file?: FileGroup
  check?: CheckState
  section?: TokenSection
  words?: string
}

/** Files listed before "Show more files": the checks and the tokens under them stay in reach. */
const FIRST_FILES = 12

function orderSets(sets: readonly DesignTokenSet[]): DesignTokenSet[] {
  const rank = (k: DesignTokenSet['kind']) => (k === 'direction' ? 0 : k === 'default' ? 1 : 2)
  return [...sets].sort((a, b) => rank(a.kind) - rank(b.kind) || a.name.localeCompare(b.name))
}

export function DesignPage() {
  const projectId = useActiveProjectId()
  // Keyed by project: queued edits, the chosen set and any held preview can never carry over to another
  // project's repo.
  if (projectId) return <ProjectDesign key={projectId} projectId={projectId} />
  return (
    <Frame view="tokens">
      <div className={PANE_PAD}>
        <NoAppState purpose="see its design system" />
      </div>
    </Frame>
  )
}

/** The page's top line, and what is under it: panes to the window's edges, or one padded panel. */
function Frame({ view, onView, children }: { view: DesignView; onView?: (next: DesignView) => void; children: ReactNode }) {
  const panes = view === 'tokens'
  return (
    <div className={panes ? 'flex min-h-0 w-full min-w-0 flex-1 flex-col' : PAGE_CONTENT_STACK} data-testid="mushi-page-design">
      <div className={TOP_LINE_CLASS[panes ? 'panes' : 'page']}>
        <PageHeaderBar
          title="Matching colors and sizes"
          strip={onView ? <SegmentedControl<DesignView> appearance="tabs" size="sm" value={view} options={VIEW_OPTIONS} onChange={onView} ariaLabel="Design sections" /> : null}
          helpTitle="What is the design system page?"
          helpWhatIsIt="Your app's design: its colours, contrast, type, spacing, radius and motion, read from your token files, plus how far the code has drifted from it. Diagnoses use these so a fix stays in your design."
          helpHowToUse="Start with the files at the top of the list: each has a fix prompt for your editor. To change a token or a rule, make the edit, preview the diff and confirm: Mushi Mushi opens a draft PR and never writes to your repo directly."
          helpFlowPath="/design"
        />
      </div>
      {children}
    </div>
  )
}

function ProjectDesign({ projectId }: { projectId: string }) {
  const { canEditProject } = useEntitlements()
  const [params, setParams] = useSearchParams()
  const [bodyRef, wide] = useWideBody<HTMLDivElement>(PANE_FROM_REM)
  const view: DesignView = params.get('view') === 'directions' ? 'directions' : 'tokens'
  const setView = (next: DesignView) => setParams((now) => withParam(withParam(now, 'item', null), 'view', next === 'directions' ? next : null), { replace: true })

  const [direction, setDirection] = useState<string | null>(null)
  const base = `/v1/admin/projects/${projectId}/design`
  const path = `${base}${direction ? `?direction=${encodeURIComponent(direction)}` : ''}`
  const { data, error, reload } = usePageData<DesignPlaneResponse>(path)
  // Up to 200 stored findings of the newest scan, grouped by file below (the plane sends 50).
  const stored = usePageData<DesignDevianceResponse>(`${base}/deviance?limit=200`)
  const settings = usePageData<DesignActionSettingsView>(`${base}/settings`)
  const reloadStored = stored.reload

  // The list stays while another token set is read; only what depends on the set waits for it.
  const last = useRef<DesignPlaneResponse | null>(null)
  if (data) last.current = data
  const design = data ?? last.current
  const switching = data === null

  // ── Token edit queue (survives set switches) ──
  const [edits, setEdits] = useState<TokenEdit[]>([])
  const [open, setOpen] = useState<'queue' | 'rules' | null>(null)
  const [ruleDrafts, setRuleDrafts] = useState<RuleDrafts | null>(null)
  const [filter, setFilter] = useState('')
  const [allFiles, setAllFiles] = useState(false)
  const tokenChange = useDesignChange(projectId)
  const rulesChange = useDesignChange(projectId)
  const { reset: resetTokenChange, preview: previewTokenChange } = tokenChange
  const queued = useMemo(() => new Map(edits.map((e) => [editKey(e), e])), [edits])
  const opened = tokenChange.state.phase === 'submitted' ? tokenChange.state.result?.pr ?? null : null
  // Any change of the queue makes its preview stale.
  const requeue = (change: (now: TokenEdit[]) => TokenEdit[]) => {
    setEdits(change)
    resetTokenChange()
  }
  const discardTokenPreview = () => {
    // A pull request was opened for exactly these edits: the queue is done.
    if (opened) {
      setEdits([])
      setOpen(null)
    }
    resetTokenChange()
  }
  const previewRules = (rules: Partial<Record<DesignRuleId, RuleChange>>) => {
    if (Object.keys(rules).length > 0) void rulesChange.preview({ kind: 'rules', rules })
  }

  // ── Drift check: POST answers 202 with a `running` run; useDeviancePoll follows it to the end. ──
  const [starting, setStarting] = useState(false)
  const [notice, setNotice] = useState<DevianceRunNotice | null>(null)
  const onScanSettled = useCallback(
    (outcome: DevianceSettle) => {
      setNotice(describeDevianceSettle(outcome))
      reload()
      reloadStored()
    },
    [reload, reloadStored],
  )
  const { running: followed, follow } = useDeviancePoll({ projectId, onSettled: onScanSettled })
  const running = starting || followed !== null
  const runCheck = async () => {
    if (running) return
    setStarting(true)
    setNotice(null)
    try {
      const res = await apiFetchMutate<DesignDevianceRunResult>(`${base}/deviance/run`, { method: 'POST', body: '{}' })
      if (!res.ok || !res.data) {
        const limited = res.error?.code === 'RATE_LIMITED'
        setNotice({ tone: limited ? 'warn' : 'danger', text: res.error?.message || (limited ? 'Too many drift checks. Wait a moment and try again.' : 'The drift check failed.') })
        return
      }
      const { refresh, run } = res.data
      if (!run) setNotice({ tone: 'danger', text: `The scan did not run: ${refresh.reason || 'no reason given.'}` })
      else if (run.status === 'running') {
        // 202: the scan goes on in the background; the poll reports how it ends.
        follow(run)
        if (!refresh.ok) setNotice({ tone: 'warn', text: `Scanning, but the token refresh failed: ${refresh.reason}` })
      } else setNotice(describeDevianceSettle({ kind: 'finished', run })) // an older server that still scans inline
    } finally {
      setStarting(false)
      reload()
    }
  }

  // ── The list ──
  const latest = design?.deviance.latest ?? null
  const topFindings = design?.deviance.topFindings
  const newest = stored.data?.latest?.runId && stored.data.latest.runId === latest?.runId ? stored.data.findings : null
  const files = useMemo(() => groupFindingsByFile(newest ?? topFindings ?? []), [newest, topFindings])
  const sections = useMemo(() => sectionTokens(design?.tokens ?? []).map((s) => ({ section: s.section, count: s.groups.reduce((n, g) => n + g.tokens.length, 0) })), [design?.tokens])
  const all = useMemo<Row[]>(() => {
    if (!design) return []
    const scopes = design.cssScopes ?? [] // an older api sends none
    return [
      ...files.map((g): Row => ({ id: `file:${g.file}`, group: 'files', name: g.file, file: g })),
      { id: 'drift', group: 'checks', name: 'Drift check', at: latest?.completedAt, check: driftState(latest, running) },
      { id: 'token-files', group: 'checks', name: 'Token files', at: design.snapshot?.capturedAt, check: tokenFilesState(design) },
      { id: 'contrast', group: 'checks', name: 'Contrast', check: contrastState(design.contrast) },
      ...sections.map((s): Row => ({ id: `tokens-${s.section}`, group: 'tokens', name: TOKEN_SECTION_LABEL[s.section], section: s.section, words: pluralizeWithCount(s.count, 'token') })),
      ...(scopes.length > 0 ? [{ id: 'css', group: 'tokens', name: 'CSS variables', words: `In ${pluralizeWithCount(scopes.length, 'scope')}` } satisfies Row] : []),
      { id: 'components', group: 'tokens', name: 'Components', words: design.components.length > 0 ? `${design.components.length} listed` : 'None declared' },
    ]
  }, [design, files, sections, latest, running])
  const picked = params.get('item')
  const everyFile = allFiles || files.slice(FIRST_FILES).some((g) => `file:${g.file}` === picked)
  const rows = everyFile ? all : all.filter((r, i) => r.group !== 'files' || i < FIRST_FILES)

  // Both reads first: otherwise the first row, and what the pane shows, changes under the person's eyes.
  const read = useRef(false)
  if (design && (stored.data || stored.error)) read.current = true

  // On a phone the pane has the page, so the browser's Back returns to the list.
  const show = (id: string | null) => setParams((now) => withParam(now, 'item', id), { replace: wide !== false || id === null || picked !== null, preventScrollReset: true })
  const inHand = usePaneList<Row>({ rows: read.current ? rows : [], idOf: (r) => r.id, picked, scopeKey: projectId, onPick: show, wide, noun: 'row' })
  const row = wide === false && (picked === null || inHand.missing) ? null : inHand.row

  if (view === 'directions') {
    return (
      <Frame view={view} onView={setView}>
        <DirectionsBoard projectId={projectId} />
      </Frame>
    )
  }

  const empty = design !== null && designNotSetUp(design)
  // What stands in the way is the first step itself; a failed read is said under it.
  const problem = empty && design ? readProblem(design) : null
  const failed = empty && design && !problem ? design.lastError?.message ?? null : null
  const instead = !read.current || !design ? (
    error && !design ? <ErrorAlert title="The design system could not be read" message={error} onRetry={reload} /> : <PanelSkeleton rows={5} label="Loading your design system" inCard={false} />
  ) : empty ? (
    <>
      <PageFirstStep
        title="No design files yet"
        sentence={`${problem ?? 'List your token files (such as tokens.json) in mushi.recipe.json.'} The colours, spacing and fonts in your token files then show here. A CSS file alone is not enough.`}
        action={{ label: 'Show me how', href: docsUrl('/concepts/app-recipe#mushirecipejson') }}
        learnMore={{ label: 'What the design page shows', href: docsUrl('/concepts/app-recipe#the-design-system-page') }}
        placement="page"
        data-testid="design-first-step"
      />
      {/* Why nothing was read: "no files yet" alone would hide a repo or a file that could not be read. */}
      {failed || design.issues.length > 0 ? (
        <div className="mx-auto flex w-full max-w-reading flex-col gap-2 text-sm text-fg" data-testid="design-not-read">
          {failed ? <p className="text-center">Nothing was read: {failed}</p> : null}
          {design.issues.length > 0 ? <RecipeIssueList issues={design.issues} /> : null}
        </div>
      ) : null}
    </>
  ) : null

  const lead = design ? designLead({
    latest,
    lastError: design.lastError,
    files: files.length,
    tokenProblems: design.issues.filter((i) => !isFormatNote(i)).length,
    formatNotes: design.issues.filter(isFormatNote).length,
  }) : null
  const total = totalFindings(latest)
  const listed = files.reduce((n, g) => n + g.findings.length, 0)

  const strip = 'border-b border-rule-subtle px-4 py-3'
  const head = (
    <div className="layout-nested flex shrink-0 flex-col bg-surface-raised">
      {lead ? (
        <div className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-rule-subtle px-4 py-1.5 text-sm" data-testid="design-status">
          <p className="min-w-0 flex-1 basis-64 text-fg">{lead.sentence}</p>
          {lead.next === 'fix-all' ? (
            <CopyPromptButton variant={row?.file ? 'tonal' : 'primary'} text={allFilesFixPrompt(files)} label="Copy fix prompt for all files" testId="design-lead-fix-all" />
          ) : lead.next === 'run' && canEditProject && row?.id !== 'drift' ? (
            // The check's own pane has this button.
            <Btn kind="run" size="sm" variant="primary" onClick={() => void runCheck()} loading={running} disabled={running}>Check for drift</Btn>
          ) : null}
        </div>
      ) : null}
      {canEditProject ? null : <div className="border-b border-rule-subtle px-4 py-2"><ReadOnlyLine /></div>}
      {error ? <div className={strip}><ErrorAlert title={switching && direction ? `The token set ${direction} could not be read` : 'The design system could not be read again'} message={error} onRetry={reload} /></div> : null}
      {running ? (
        <p role="status" className="flex items-center gap-2 border-b border-rule-subtle px-4 py-2 text-sm text-fg-secondary" data-testid="design-running">
          <StatusMark status="running" />
          <span>{followed ? <>Scanning your code, started <RelativeTime value={followed.startedAt} />. The results show here by themselves.</> : 'Reading your token files, then the scan starts.'}</span>
        </p>
      ) : null}
      {notice ? (
        notice.tone === 'danger' ? <div className={strip}><ErrorAlert title="The drift check did not work" message={notice.text} onRetry={() => void runCheck()} /></div> : <p role="status" className={`${strip} text-sm text-fg`} data-testid="design-notice">{notice.text}</p>
      ) : null}
      {edits.length > 0 ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-rule-subtle px-4 py-1.5 text-sm" data-testid="design-queue">
          <p className="min-w-0 flex-1 basis-48 text-fg">
            {opened ? `Draft PR #${opened.number} is open for your token edits.` : `${pluralizeWithCount(edits.length, 'token edit')} queued. Your repo has not changed.`}
          </p>
          <Btn kind="open" size="sm" variant="ghost" onClick={() => setOpen('queue')}>{opened ? 'See it' : 'Review and open PR'}</Btn>
        </div>
      ) : null}
      {total !== null && total > listed && listed > 0 ? (
        <p className={`${strip} text-sm text-fg-secondary`}>{listed.toLocaleString()} of the {total.toLocaleString()} places are listed. Fix these and run the check again for the rest.</p>
      ) : null}
      {inHand.missing ? <p className={`${strip} text-sm text-fg-secondary`} data-testid="design-item-missing">{picked?.startsWith('file:') ? 'The file in this link has no hard-coded style now.' : 'This app has nothing under the name in this link.'}</p> : null}
    </div>
  )

  const sets = orderSets(design?.sets ?? [])
  const titles: ReadonlyArray<{ id: GroupId; title: string }> = [
    { id: 'files', title: 'Files to fix' },
    { id: 'checks', title: 'Checks' },
    { id: 'tokens', title: 'Your design' },
  ]
  const list = titles.map((g) => {
    const inGroup = rows.filter((r) => r.group === g.id)
    if (inGroup.length === 0) return null
    const more = g.id === 'files' && !everyFile ? files.length - FIRST_FILES : 0
    return (
      <PaneGroup key={g.id} title={g.title} count={g.id === 'files' ? files.length : inGroup.length} data-testid={`design-group-${g.id}`}>
        {g.id === 'tokens' && sets.length > 1 ? (
          <div className="border-b border-rule-subtle px-4 py-2">
            <SegmentedControl<string>
              wrap
              size="sm"
              value={direction ?? design?.shownSet ?? ''}
              options={sets.map((s) => ({ id: s.name, label: s.name === design?.activeSet ? `${s.name} (active)` : s.name, count: s.tokenCount }))}
              onChange={setDirection}
              ariaLabel="Token set"
            />
          </div>
        ) : null}
        <ul aria-label={g.title}>
          {inGroup.map((r) => (
            <PaneItem key={r.id} id={r.id} name={r.name} at={r.at} current={wide === true && inHand.rowId === r.id} to={{ search: withParam(params, 'item', r.id).toString() }} onPick={() => inHand.pick(r.id)} data-testid="design-row">
              <RowWords row={r} design={design} />
            </PaneItem>
          ))}
        </ul>
        {more > 0 ? (
          <div className="border-b border-rule-subtle px-4 py-2">
            <Btn kind="open" glyph="down" size="sm" variant="ghost" onClick={() => setAllFiles(true)}>Show {pluralizeWithCount(more, 'more file')}</Btn>
          </div>
        ) : null}
      </PaneGroup>
    )
  })

  // The server refuses a viewer's edits, so the panes offer none.
  const editable = design && canEditProject ? design.editable : NOT_EDITABLE
  const ofSet = row !== null && (row.group === 'tokens' || row.id === 'contrast' || row.id === 'token-files')
  const pane = !row || !design ? null : switching && ofSet ? (
    error ? <p className="text-sm text-fg-secondary">This set could not be read.</p> : <PanelSkeleton rows={5} label="Reading the token set" inCard={false} />
  ) : row.file ? (
    <DesignFilePane key={row.id} group={row.file} />
  ) : row.id === 'drift' ? (
    <DriftPane
      projectId={projectId}
      deviance={design.deviance}
      rules={design.rules}
      files={files.length}
      running={running}
      onRun={canEditProject ? () => void runCheck() : undefined}
      runFirst={lead?.next === 'run'}
      settings={settings}
      onRules={() => setOpen('rules')}
      notice={wide === false && !running ? notice?.text ?? null : null}
    />
  ) : row.id === 'token-files' ? (
    <TokenFilesPane design={design} />
  ) : row.id === 'contrast' ? (
    <ContrastPane pairs={design.contrast} />
  ) : row.section ? (
    <div className="flex min-w-0 flex-col gap-4">
      {/* On a phone the page's own line is behind the pane. */}
      {wide === false && edits.length > 0 ? <Btn kind="open" size="sm" variant="ghost" className="self-start" onClick={() => setOpen('queue')}>Review {pluralizeWithCount(edits.length, 'queued edit')}</Btn> : null}
      <TokensPane
        key={`${design.shownSet}:${row.section}`}
        section={row.section}
        tokens={design.tokens}
        editable={editable}
        set={design.shownSet}
        queued={queued}
        onQueue={(edit) => requeue((now) => [...now.filter((e) => editKey(e) !== editKey(edit)), edit])}
        locked={changeLocksInputs(tokenChange.state)}
        filter={filter}
        onFilter={setFilter}
        onSection={(section) => inHand.pick(`tokens-${section}`)}
      />
    </div>
  ) : row.id === 'css' ? (
    <CssScopeColumns scopes={design.cssScopes ?? []} />
  ) : (
    <ComponentInventory components={design.components} />
  )

  return (
    <Frame view={view} onView={empty ? undefined : setView}>
      <PaneBody
        bodyRef={bodyRef}
        wide={wide}
        instead={instead}
        id="design"
        listName="design list"
        listRef={inHand.listRef}
        listTestId="design-list"
        head={head}
        list={list}
        label="The selected part of the design"
        itemId={row?.id ?? null}
        pane={pane}
        back={picked && !inHand.missing ? { label: 'Back to the list', noun: 'row', onBack: () => show(null), onPrevious: inHand.onPrevious, onNext: inHand.onNext } : null}
      />
      {open === 'queue' ? (
        <TokenQueueDrawer
          edits={edits}
          change={tokenChange.state}
          onRemove={(edit) => requeue((now) => now.filter((e) => editKey(e) !== editKey(edit)))}
          onClear={() => {
            requeue(() => [])
            setOpen(null)
          }}
          onPreview={() => {
            if (edits.length > 0) void previewTokenChange({ kind: 'tokens', edits })
          }}
          onConfirm={() => void tokenChange.confirm()}
          onDiscard={discardTokenPreview}
          onClose={() => setOpen(null)}
        />
      ) : null}
      {open === 'rules' && design ? (
        <DriftRulesDrawer
          rules={design.rules}
          editable={editable}
          drafts={ruleDrafts}
          onDrafts={setRuleDrafts}
          change={rulesChange.state}
          onPreview={previewRules}
          onConfirm={() => void rulesChange.confirm()}
          onDiscard={rulesChange.reset}
          onClose={() => setOpen(null)}
        />
      ) : null}
    </Frame>
  )
}

/** A row's second line: its state and what goes with it. */
function RowWords({ row, design }: { row: Row; design: DesignPlaneResponse | null }) {
  if (row.file) {
    const mark = fileMark(row.file)
    const rules = row.file.rules.map((r) => `${ruleLabel(r.rule)} ${r.count}`).join(', ')
    return (
      <>
        <StatusPill status={mark.status} label={mark.word} />
        <span className="min-w-0 flex-1 basis-40 truncate" title={rules}>{rules}</span>
      </>
    )
  }
  if (row.check) {
    return (
      <>
        <StatusPill status={STATUS_WORD_MARK[row.check.state]} label={STATUS_WORD_TEXT[row.check.state]} />
        <span className="min-w-0 flex-1 basis-40 truncate" title={row.check.words}>{row.check.words}</span>
        {row.id === 'drift' && design ? <DriftTrend checks={design.deviance.trend} small /> : null}
      </>
    )
  }
  return (
    <>
      {row.section === 'color' && design ? (
        <span aria-hidden="true" className="flex shrink-0 gap-0.5">
          {swatchTokens(design.tokens, 8).map((s) => <span key={s.path} className="size-4 rounded-xs border border-edge-subtle" style={{ background: s.color }} />)}
        </span>
      ) : null}
      <span>{row.words}</span>
    </>
  )
}
