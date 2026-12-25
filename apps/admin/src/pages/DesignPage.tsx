/**
 * DesignPage — the design plane of the App Recipe (Plan 019 §1.2, Phase 1b).
 *
 * Shows the project's DTCG design tokens visually (colour, contrast, type,
 * spacing, radius, motion), the component inventory and token issues; scores
 * how far the code deviates from the system; and turns token or rule edits
 * into a reviewed draft PR (preview diff first, then confirm).
 *
 * Data: GET  /v1/admin/projects/:id/design[?direction=] → DesignPlaneResponse
 *       POST /v1/admin/projects/:id/design/changes       → DesignChangeResult
 *       POST /v1/admin/projects/:id/design/deviance/run  → DesignDevianceRunResult (202, scan runs in the background)
 *       GET  /v1/admin/projects/:id/design/deviance      → polled every 5 s while a scan is running
 *       GET|PUT /v1/admin/projects/:id/design/settings   → DesignActionsCard (CI gate + design auto-fix, off by default)
 *
 * The edit queue and both preview states live at the top of the page: a set
 * switch re-fetches (and briefly clears) the data, and must not drop edits.
 *
 * Views (?view=directions): "Tokens" (the active set, deviance, rules) and
 * "Directions" (every art direction side by side, DirectionsBoard).
 */

import { ReadOnlyLine } from '../components/ReadOnlyLine'
import { useEntitlements } from '../lib/useEntitlements'
import { NoAppState } from '../components/NoAppState'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { PageHeaderBar } from '../components/PageHeaderBar'
import { PagePosture, POSTURE_PRIORITY } from '../components/PagePosture'
import { Btn, DisclosurePanel, ErrorAlert, Loading, Section, SegmentedControl } from '../components/ui'
import { useActiveProjectId } from '../components/ProjectSwitcher'
import { usePageData } from '../lib/usePageData'
import { apiFetchMutate } from '../lib/supabase'
import { PAGE_CONTENT_STACK } from '../lib/pageLayout'
import type {
  DesignDevianceResponse,
  DesignDevianceRunResult,
  DesignPlaneResponse,
  DesignRuleId,
  DesignTokenSet,
  TokenEdit,
} from '../lib/recipeTypes'
import { DesignStateBanner } from '../components/design/DesignStateBanner'
import { DesignTokenSections } from '../components/design/DesignTokenSections'
import { ContrastTiles } from '../components/design/ContrastTiles'
import { DeviancePanel, type DevianceRunNotice } from '../components/design/DeviancePanel'
import { DesignRulesConfig } from '../components/design/DesignRulesConfig'
import { DesignActionsCard } from '../components/design/DesignActionsCard'
import { TokenEditQueue } from '../components/design/TokenEditQueue'
import { changeLocksInputs, useDesignChange } from '../components/design/useDesignChange'
import { editKey, type RuleChange } from '../components/design/designTokens'
import { PageStatus, toMetrics } from '../components/ui/page-status'
import { BarCell } from '../components/signal/BarCell'
import { CopyPromptButton } from '../components/gates/CopyFixPromptButton'
import { DesignFindingsByFile } from '../components/design/DesignFindingsByFile'
import { TokenIssuesPanel } from '../components/design/TokenIssuesPanel'
import { allFilesFixPrompt, designLead, groupFindingsByFile, totalFindings } from '../components/design/designFindings'
import { isFormatNote } from '../components/recipe/recipeIssueLabels'
import { ComponentInventory } from '../components/design/ComponentInventory'
import { DirectionsBoard } from '../components/design/DirectionsBoard'
import { CssScopeColumns } from '../components/design/CssScopeColumns'
import { describeDevianceSettle, useDeviancePoll, type DevianceSettle } from '../components/design/useDeviancePoll'
import { DesignAtAGlance } from '../components/design/DesignAtAGlance'
import { PageFirstStep } from '../components/ui/page-first-step'
import { docsUrl } from '../lib/docsUrl'

/**
 * Exported for tests; page modules are knip entries, so it carries no tag. No token was read: the page is one
 * first step. A set with tokens, or any set at all, is a set-up page.
 */
export function designNotSetUp(design: Pick<DesignPlaneResponse, 'tokens' | 'sets'>): boolean {
  return design.tokens.length === 0 && design.sets.length === 0
}

type DesignView = 'tokens' | 'directions'

const VIEW_OPTIONS = [
  { id: 'tokens', label: 'Tokens' },
  { id: 'directions', label: 'Directions' },
] as const

function orderSets(sets: DesignTokenSet[]): DesignTokenSet[] {
  const rank = (k: DesignTokenSet['kind']) => (k === 'direction' ? 0 : k === 'default' ? 1 : 2)
  return [...sets].sort((a, b) => rank(a.kind) - rank(b.kind) || a.name.localeCompare(b.name))
}

export function DesignPage() {
  const projectId = useActiveProjectId()

  if (!projectId) {
    return (
      <div className="flex flex-1 flex-col">
        <PageHeaderBar title="Design system" />
        <div className="flex flex-1 items-center justify-center">
          <NoAppState purpose="see its design system" />
        </div>
      </div>
    )
  }

  // Keyed by project: queued edits, the chosen set and any held preview can
  // never carry over to another project's repo.
  return <ProjectDesign key={projectId} projectId={projectId} />
}

function ProjectDesign({ projectId }: { projectId: string }) {
  const { canEditProject } = useEntitlements()
  const [params, setParams] = useSearchParams()
  const view: DesignView = params.get('view') === 'directions' ? 'directions' : 'tokens'
  const setView = useCallback(
    (next: DesignView) =>
      setParams(
        (prev) => {
          const out = new URLSearchParams(prev)
          if (next === 'directions') out.set('view', 'directions')
          else out.delete('view')
          return out
        },
        { replace: true },
      ),
    [setParams],
  )
  const [direction, setDirection] = useState<string | null>(null)
  const path = `/v1/admin/projects/${projectId}/design${direction ? `?direction=${encodeURIComponent(direction)}` : ''}`
  const { data, loading, error, reload } = usePageData<DesignPlaneResponse>(path)
  // Up to 200 stored findings of the newest scan, grouped by file below (the plane sends 50).
  const deviancePath = `/v1/admin/projects/${projectId}/design/deviance?limit=200`
  const devianceRead = usePageData<DesignDevianceResponse>(deviancePath)
  const reloadDeviance = devianceRead.reload

  // Keep the set picker on screen while a set switch re-fetches.
  const [stickySets, setStickySets] = useState<{ sets: DesignTokenSet[]; activeSet: string | null; shownSet: string | null } | null>(null)
  useEffect(() => {
    if (data) setStickySets({ sets: data.sets, activeSet: data.activeSet, shownSet: data.shownSet })
  }, [data])

  // ── Token edit queue (survives set switches) ──────────────────────────────
  const [edits, setEdits] = useState<TokenEdit[]>([])
  const tokenChange = useDesignChange(projectId)
  const rulesChange = useDesignChange(projectId)
  const { reset: resetTokenChange, preview: previewTokenChange } = tokenChange
  const { preview: previewRulesChange } = rulesChange
  const queuedMap = useMemo(() => new Map(edits.map((e) => [editKey(e), e])), [edits])

  const queueEdit = useCallback(
    (edit: TokenEdit) => {
      setEdits((cur) => [...cur.filter((e) => editKey(e) !== editKey(edit)), edit])
      resetTokenChange()
    },
    [resetTokenChange],
  )
  const removeEdit = useCallback(
    (edit: TokenEdit) => {
      setEdits((cur) => cur.filter((e) => editKey(e) !== editKey(edit)))
      resetTokenChange()
    },
    [resetTokenChange],
  )
  const clearEdits = useCallback(() => {
    setEdits([])
    resetTokenChange()
  }, [resetTokenChange])
  const previewTokens = useCallback(() => {
    if (edits.length === 0) return
    void previewTokenChange({ kind: 'tokens', edits })
  }, [edits, previewTokenChange])
  const discardTokenPreview = useCallback(() => {
    // A PR was opened for exactly these edits: the queue is done.
    if (tokenChange.state.phase === 'submitted' && tokenChange.state.result?.pr) setEdits([])
    resetTokenChange()
  }, [tokenChange.state, resetTokenChange])

  const previewRules = useCallback(
    (rules: Partial<Record<DesignRuleId, RuleChange>>) => {
      if (Object.keys(rules).length === 0) return
      void previewRulesChange({ kind: 'rules', rules })
    },
    [previewRulesChange],
  )

  // ── Deviance run ──────────────────────────────────────────────────────────
  // POST answers 202 with a `running` run; useDeviancePoll follows it to the end.
  const [starting, setStarting] = useState(false)
  const [runNotice, setRunNotice] = useState<DevianceRunNotice>(null)
  const onScanSettled = useCallback(
    (outcome: DevianceSettle) => {
      setRunNotice(describeDevianceSettle(outcome))
      reload()
      reloadDeviance()
    },
    [reload, reloadDeviance],
  )
  const { running: backgroundRun, follow: followScan } = useDeviancePoll({ projectId, onSettled: onScanSettled })
  const running = starting || backgroundRun !== null
  const runDeviance = useCallback(async () => {
    if (running) return
    setStarting(true)
    setRunNotice(null)
    try {
      const res = await apiFetchMutate<DesignDevianceRunResult>(
        `/v1/admin/projects/${projectId}/design/deviance/run`,
        { method: 'POST', body: '{}' },
      )
      if (!res.ok || !res.data) {
        const rateLimited = res.error?.code === 'RATE_LIMITED'
        setRunNotice({
          tone: rateLimited ? 'warn' : 'danger',
          text: rateLimited
            ? res.error?.message || 'Too many drift checks. Wait a moment and try again.'
            : res.error?.message || 'The drift check failed.',
        })
        return
      }
      const { refresh, run } = res.data
      if (!run) {
        setRunNotice({ tone: 'danger', text: `The scan did not run: ${refresh.reason || 'no reason given.'}` })
      } else if (run.status === 'running') {
        // 202: the scan continues in the background; the poll reports how it ends.
        followScan(run)
        if (!refresh.ok) setRunNotice({ tone: 'warn', text: `Scanning, but the token refresh failed: ${refresh.reason}` })
      } else {
        // An older server that still scans inline.
        setRunNotice(describeDevianceSettle({ kind: 'finished', run }))
      }
    } finally {
      setStarting(false)
      reload()
    }
  }, [projectId, running, reload, followScan])

  const sets = orderSets(data?.sets ?? stickySets?.sets ?? [])
  const empty = data != null && designNotSetUp(data)
  const activeSet = data?.activeSet ?? stickySets?.activeSet ?? null
  const shownSet = direction ?? data?.shownSet ?? stickySets?.shownSet ?? null

  // The work list and the lead: hard-coded styles by file first, token-file format notes folded.
  const findings = devianceRead.data?.latest?.runId && devianceRead.data.latest.runId === data?.deviance.latest?.runId
    ? devianceRead.data.findings
    : data?.deviance.topFindings ?? []
  const fileGroups = useMemo(() => groupFindingsByFile(findings), [findings])
  const lead = data
    ? designLead({
        latest: data.deviance.latest,
        lastError: data.lastError,
        files: fileGroups.length,
        tokenProblems: data.issues.filter((i) => !isFormatNote(i)).length,
        formatNotes: data.issues.filter(isFormatNote).length,
        // Under "Hard-coded styles": how many of the scanned files hold one, as a bar (2026-11-19).
        stylesVisual:
          fileGroups.length > 0 && (data.deviance.latest?.scannedFiles ?? 0) > 0 ? (
            <BarCell
              value={fileGroups.length}
              max={data.deviance.latest!.scannedFiles}
              tone="warn"
              label={`In ${fileGroups.length} of ${data.deviance.latest!.scannedFiles} scanned files`}
            />
          ) : undefined,
      })
    : null

  return (
    <div className={PAGE_CONTENT_STACK}>
      <PageHeaderBar
        title="Design system"
        helpTitle="What is the design system page?"
        helpWhatIsIt="Your app's design: its colours, contrast, type, spacing, radius and motion, read from your token files, plus how far the code has drifted from it. Diagnoses use these so a fix stays in your design."
        helpHowToUse="Check your colours and the drift line at the top, then run a drift check. To change a token or a rule, queue the edit, preview the diff and confirm: Mushi Mushi opens a draft PR and never writes to your repo directly."
        helpFlowPath="/design"
      >
        {/* No "App blueprint" button here: the Related links at the foot already open it (2026-11-18). */}
      </PageHeaderBar>

      <ReadOnlyLine />

      <PagePosture
        slots={[
          {
            priority: POSTURE_PRIORITY.status,
            show: data != null && !empty,
            children: lead ? (
              <PageStatus
                ariaLabel="Design status"
                tone={lead.tone}
                sentence={lead.sentence}
                metrics={toMetrics(lead.metrics)}
                action={
                  lead.next === 'fix-all' ? (
                    <CopyPromptButton variant="primary" text={allFilesFixPrompt(fileGroups)} label="Copy fix prompt for all files" testId="design-lead-fix-all" />
                  ) : lead.next === 'run' && canEditProject ? (
                    <Btn kind="run" size="sm" variant="primary" onClick={() => void runDeviance()} loading={running} disabled={running}>
                      Check for drift
                    </Btn>
                  ) : undefined
                }
                data-testid="design-status"
              />
            ) : null,
          },
        ]}
      />

      {empty ? (
        <PageFirstStep
          title="No design files yet"
          sentence="Point Mushi Mushi at the files where your colours, spacing and fonts live (a tokens.json, your Tailwind theme or a CSS file). It then shows them here and tells you when code drifts from them."
          action={{ label: 'Show me how', href: docsUrl('/concepts/app-recipe#mushirecipejson') }}
          learnMore={{ label: 'What the design page shows', href: docsUrl('/concepts/app-recipe#the-design-system-page') }}
          data-testid="design-first-step"
        />
      ) : null}

      <div className={empty ? 'hidden' : 'flex w-full min-w-0 flex-col gap-[var(--page-gap,1rem)]'}>
        <SegmentedControl<DesignView> appearance="tabs" value={view} options={VIEW_OPTIONS} onChange={setView} ariaLabel="Design sections" />

        {view === 'directions' && <DirectionsBoard projectId={projectId} />}

        {view === 'tokens' && sets.length > 0 && (
          <div className="flex flex-col gap-1">
            {/* One set needs no chooser; the line below still names it. */}
            {sets.length > 1 && (
              <SegmentedControl<string>
                value={shownSet ?? ''}
                options={sets.map((s) => ({
                  id: s.name,
                  label: s.name === activeSet ? `${s.name} (active)` : s.name,
                  count: s.tokenCount,
                }))}
                onChange={(name) => setDirection(name)}
                ariaLabel="Token set"
                scrollable
              />
            )}
            {activeSet && (
              <p className="text-xs text-fg-muted">
                Active (from mushi.recipe.json): <code>{activeSet}</code>
              </p>
            )}
          </div>
        )}

        {view === 'tokens' && error && <ErrorAlert message={error} endpoint={path} onRetry={reload} />}
        {view === 'tokens' && loading && !data && <Loading text="Loading design tokens…" />}

        {view === 'tokens' && data && !data.editable.enabled && (
          <p className="text-xs text-fg-muted">
            <span className="font-medium text-fg-secondary">Changing tokens from here is off.</span>{' '}
            <span title={data.editable.reason ?? undefined}>Mushi Mushi can show your tokens but not open a PR that edits them for this app.</span>
          </p>
        )}

        {view === 'tokens' && (
          <TokenEditQueue
            edits={edits}
            change={tokenChange.state}
            onRemove={removeEdit}
            onClear={clearEdits}
            onPreview={previewTokens}
            onConfirm={() => void tokenChange.confirm()}
            onDiscard={discardTokenPreview}
          />
        )}

        {/* Your colours and the drift line first, then the work (issues, drift,
            contrast, actions); the catalogue last, closed. */}
        {view === 'tokens' && data && (
          <>
            {/* The real work first: hard-coded styles by file (owner, 2026-11-19). */}
            <DesignFindingsByFile
              findings={findings}
              total={totalFindings(data.deviance.latest)}
              emptyText={data.deviance.latest ? 'The newest drift check found no hard-coded styles.' : 'No drift check has run yet.'}
            />

            {/* Token-file problems listed; format notes (still read correctly) folded into one row. */}
            <TokenIssuesPanel issues={data.issues} />

            <DeviancePanel
              deviance={data.deviance}
              running={running}
              runningSince={backgroundRun?.startedAt ?? null}
              notice={runNotice}
              onRun={canEditProject ? () => void runDeviance() : undefined}
              compact
            />

            {/* Your colours and the drift trend: context, below the work. */}
            <DesignAtAGlance design={data} />

            {/* Where the tokens were read from, and any failed refresh. */}
            <DesignStateBanner design={data} tokenIssueCount={data.issues.filter((i) => !isFormatNote(i)).length} />

            <Section title="Contrast" action={<span className="text-2xs text-fg-faint">WCAG ratio per declared pair</span>}>
              <ContrastTiles pairs={data.contrast} />
            </Section>

            <DesignActionsCard projectId={projectId} score={data.deviance.latest?.score ?? null} />

            <DisclosurePanel
              title="Token catalogue"
              trailing={<span className="text-2xs font-normal text-fg-faint">{data.tokens.length.toLocaleString()} tokens</span>}
              defaultOpen={edits.length > 0}
            >
              <DesignTokenSections
                tokens={data.tokens}
                editable={data.editable}
                set={data.shownSet}
                queued={queuedMap}
                onQueue={queueEdit}
                locked={changeLocksInputs(tokenChange.state)}
              />
            </DisclosurePanel>

            {/* An older api without scoped CSS sends no cssScopes. */}
            <CssScopeColumns scopes={data.cssScopes ?? []} />

            <Section title="Components" action={<span className="text-2xs text-fg-faint">{data.components.length} listed</span>}>
              <ComponentInventory components={data.components} />
            </Section>

            <DesignRulesConfig
              rules={data.rules}
              editable={data.editable}
              change={rulesChange.state}
              onPreview={previewRules}
              onConfirm={() => void rulesChange.confirm()}
              onDiscard={rulesChange.reset}
            />
          </>
        )}
      </div>
    </div>
  )
}
