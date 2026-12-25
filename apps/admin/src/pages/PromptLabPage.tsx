/**
 * FILE: apps/admin/src/pages/PromptLabPage.tsx
 * PURPOSE: Replace the old "Fine-Tuning" page with a Kaggle / HF-flavoured
 *          Prompt Lab. Operators can:
 *            - browse prompt versions ranked by judge score
 *            - clone a global default into a project-specific candidate
 *            - edit (saves a new version), A/B (traffic %), switch, or archive candidates
 *            - giving a version reports or switching to it needs an owner or
 *              admin approval backed by a golden-set check (ADR 0089)
 *            - inspect the eval dataset (recent classified reports)
 *            - run vendor-side fine-tuning (export → validate → promote)
 *            - generate synthetic reports to validate prompt changes
 */

import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { PAGE_CONTENT_STACK, TOP_LINE_CLASS } from '../lib/pageLayout'
import { DisclosurePanel, PanelGroup } from '../components/ui'
import { PageLoadError } from '../components/PageLoadError'
import { describeApiError } from '../lib/humanizeApiError'
import { PageHeaderBar } from '../components/PageHeaderBar'
import { PageState } from '../components/PageState'
import { PagePosture, POSTURE_PRIORITY } from '../components/PagePosture'
import { shouldHideGuideWhenBannerActive, COMMON_HEALTHY_PRIORITIES } from '../lib/pagePostureHelpers'
import { TableSkeleton } from '../components/skeletons/TableSkeleton'
import { useToast } from '../lib/toast'
import { apiFetch } from '../lib/supabase'
import { usePageData } from '../lib/usePageData'
import { usePublishPageContext } from '../lib/pageContext'
import type { PromptLabData, PromptVersion } from '../components/prompt-lab/types'
import { PromptStageTable } from '../components/prompt-lab/PromptStageTable'
import { PromptEditorModal } from '../components/prompt-lab/PromptEditorModal'
import { PromptDiffModal } from '../components/prompt-lab/PromptDiffModal'
import { ConfirmDialog, PromptDialog } from '../components/ConfirmDialog'
import { EvalDatasetCard } from '../components/prompt-lab/EvalDatasetCard'
import { FineTuningJobsCard } from '../components/prompt-lab/FineTuningJobsCard'
import { SyntheticReportsCard } from '../components/prompt-lab/SyntheticReportsCard'
import { ConfigHelp } from '../components/ConfigHelp'
import { PromptLabStatusBanner } from '../components/prompt-lab/PromptLabStatusBanner'
import { PromptLabGuide } from '../components/prompt-lab/PromptLabGuide'
import { PromptLabSnapshotStrip } from '../components/prompt-lab/PromptLabSnapshotStrip'
import { PromptLabReadout } from '../components/prompt-lab/PromptLabReadout'
import { PromptScoreboard } from '../components/prompt-lab/PromptScoreboard'
import { EMPTY_PROMPT_LAB_STATS, type PromptLabStats } from '../components/prompt-lab/PromptLabStatsTypes'
import { promptRecommendation, type PromptRecommendationAction } from '../components/prompt-lab/promptRecommendation'
import { STAGE_LABELS } from '../components/prompt-lab/types'
import { trafficWords } from '../components/prompt-lab/VersionStateMark'
import { promptTestSummary, reconcilePromptLabStats } from '../components/prompt-lab/promptLabCounts'
import { opensFineTuning } from '../components/prompt-lab/fineTuneActions'
import { RolloutApprovalDialog, type RolloutApproval } from '../components/prompt-lab/RolloutApprovalDialog'
import { PromptProposalsCard } from '../components/prompt-lab/PromptProposalsCard'
import { PromptDriftCard } from '../components/prompt-lab/PromptDriftCard'
import { latestRunByVersion, trafficNeedsApproval, type PromptGovernanceData, type PromptProposal } from '../components/prompt-lab/rolloutApproval'

interface PendingApproval {
  prompt: PromptVersion
  action: 'traffic' | 'activate'
  pct?: number
  proposalId?: string
}

export function PromptLabPage() {
  const { data, loading, error, errorCode, reload } = usePageData<PromptLabData>('/v1/admin/prompt-lab')
  const {
    data: statsData,
    lastFetchedAt: statsFetchedAt,
    isValidating: statsValidating,
    reload: reloadStats,
  } = usePageData<PromptLabStats>('/v1/admin/prompt-lab/stats')
  const [searchParams] = useSearchParams()
  const navigate = useNavigate()
  // One source: once the prompt list loads, the banner and status line count the same
  // steps the scoreboard draws (the stats endpoint counted every candidate row).
  const promptLabStats = useMemo(
    () => reconcilePromptLabStats(statsData ?? EMPTY_PROMPT_LAB_STATS, data?.prompts),
    [statsData, data?.prompts],
  )
  const [editing, setEditing] = useState<PromptVersion | null>(null)
  const [diffing, setDiffing] = useState<PromptVersion | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [trafficTarget, setTrafficTarget] = useState<PromptVersion | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<PromptVersion | null>(null)
  const [activateTarget, setActivateTarget] = useState<PromptVersion | null>(null)
  const [approval, setApproval] = useState<PendingApproval | null>(null)
  const [checking, setChecking] = useState(false)
  const governance = usePageData<PromptGovernanceData>('/v1/admin/prompt-lab/governance')
  const latestRuns = useMemo(() => latestRunByVersion(governance.data?.evalRuns), [governance.data])
  const toast = useToast()

  const grouped = useMemo(() => {
    // Wave R (2026-04-22): migration 20260422110000 added six new stages
    // (judge, intelligence, fix, prompt_tune, nl_plan, nl_summary, synthetic,
    // modernizer) to prompt_versions. The table is keyed by whatever stages
    // actually have rows — we no longer hardcode ['stage1', 'stage2'] so a
    // newly-introduced stage shows up without a frontend change.
    const out: Record<string, PromptVersion[]> = {}
    for (const p of data?.prompts ?? []) {
      ;(out[p.stage] ??= []).push(p)
    }
    for (const k of Object.keys(out)) {
      out[k].sort((a, b) => {
        if (a.is_active !== b.is_active) return a.is_active ? -1 : 1
        const sa = a.avg_judge_score ?? -1
        const sb = b.avg_judge_score ?? -1
        if (sa !== sb) return sb - sa
        return b.total_evaluations - a.total_evaluations
      })
    }
    return out
  }, [data])

  // Stable stage ordering: pipeline stages first in PDCA flow order, anything
  // unknown falls to the end alphabetically. Keeps the tab bar predictable
  // across deploys.
  const STAGE_ORDER = [
    'stage1', 'stage2', 'judge', 'fix', 'intelligence',
    'nl_plan', 'nl_summary', 'synthetic', 'modernizer', 'prompt_tune',
  ] as const
  const orderedStages = Object.keys(grouped).sort((a, b) => {
    const ia = STAGE_ORDER.indexOf(a as typeof STAGE_ORDER[number])
    const ib = STAGE_ORDER.indexOf(b as typeof STAGE_ORDER[number])
    if (ia !== -1 && ib !== -1) return ia - ib
    if (ia !== -1) return -1
    if (ib !== -1) return 1
    return a.localeCompare(b)
  })
  const [activeStage, setActiveStage] = useState<string | null>(null)
  // The step the top line speaks of is the one that is open, until a person picks another.
  const recommendation = useMemo(() => (data ? promptRecommendation(data.prompts) : null), [data])
  const advised = recommendation?.stage && grouped[recommendation.stage] ? recommendation.stage : null
  const visibleStage = activeStage ?? advised ?? orderedStages[0] ?? null

  // Banner and deep links send ?tab=prompts&stage=<stage>: open that stage's
  // table and bring it into view (the param used to be ignored, so the
  // banner's only action re-rendered the same page). ?tab=dataset (the Eval
  // dataset tile) scrolls to the dataset card.
  const tabParam = searchParams.get('tab')
  const stageParam = searchParams.get('stage')
  const fineTuningLink = opensFineTuning(tabParam)
  const [advancedOpen, setAdvancedOpen] = useState(fineTuningLink)
  // Applied once per link, so a background reload does not scroll again.
  const appliedLinkRef = useRef<string | null>(null)
  useEffect(() => {
    if (!data) return
    const key = `${tabParam ?? ''}|${stageParam ?? ''}`
    if (appliedLinkRef.current === key) return
    appliedLinkRef.current = key
    if (stageParam && grouped[stageParam]) setActiveStage(stageParam)
    if (tabParam === 'prompts' || stageParam) {
      document.getElementById('prompt-lab-stages')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    } else if (tabParam === 'dataset') {
      document.getElementById('prompt-lab-dataset')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    } else if (opensFineTuning(tabParam)) {
      setAdvancedOpen(true)
      document.getElementById('prompt-lab-fine-tuning')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    }
  }, [data, grouped, tabParam, stageParam])

  async function clonePrompt(p: PromptVersion) {
    setBusy(p.id)
    const newVersion = `${p.version}-fork-${new Date().toISOString().slice(5, 10).replace('-', '')}`
    const res = await apiFetch<{ id: string }>('/v1/admin/prompt-lab/prompts', {
      method: 'POST',
      body: JSON.stringify({
        stage: p.stage,
        version: newVersion,
        promptTemplate: p.prompt_template,
        trafficPercentage: 0,
      }),
    })
    setBusy(null)
    if (res.ok) {
      toast.push({ tone: 'success', message: `Cloned to ${newVersion}` })
      reload()
      reloadStats()
    } else {
      const e = describeApiError(res.error, 'Could not clone the prompt')
      toast.error(e.title, e.hint)
    }
  }

  function activatePrompt(p: PromptVersion) {
    setActivateTarget(p)
  }

  function commitActivatePrompt() {
    if (!activateTarget) return
    setApproval({ prompt: activateTarget, action: 'activate' })
    setActivateTarget(null)
  }

  /** The lead's "Start on half of reports": opens the approval with that share. */
  function startTest(p: PromptVersion, pct: number) {
    setApproval({ prompt: p, action: 'traffic', pct })
  }

  function reviewProposal(proposal: PromptProposal) {
    const p = data?.prompts.find((x) => x.id === proposal.candidate_version_id)
    if (!p) {
      toast.error('That version is no longer in the list', 'It may have been archived. Reload the page.')
      return
    }
    setApproval({ prompt: p, action: 'activate', proposalId: proposal.id })
  }

  async function dismissProposal(proposal: PromptProposal) {
    const res = await apiFetch(`/v1/admin/prompt-lab/proposals/${proposal.id}/dismiss`, { method: 'POST' })
    if (res.ok) {
      toast.push({ tone: 'success', message: 'Suggestion dismissed' })
      governance.reload()
      reloadStats()
    } else {
      const e = describeApiError(res.error, 'Could not dismiss the suggestion')
      toast.error(e.title, e.hint)
    }
  }

  async function runCheck(p: PromptVersion) {
    setChecking(true)
    const res = await apiFetch<{ score: number; passed: boolean; baselineScore: number | null }>(
      `/v1/admin/prompt-lab/prompts/${p.id}/eval`,
      { method: 'POST' },
    )
    setChecking(false)
    if (res.ok) {
      governance.reload()
    } else {
      const e = describeApiError(res.error, 'Could not run the golden-set check')
      toast.error(e.title, e.hint)
    }
  }

  async function commitApproval(a: RolloutApproval) {
    if (!approval) return
    const { prompt: p, action, proposalId } = approval
    setBusy(p.id)
    const res = await apiFetch(`/v1/admin/prompt-lab/prompts/${p.id}/approve`, {
      method: 'POST',
      body: JSON.stringify({
        action,
        trafficPercentage: a.trafficPct,
        evalRunId: a.evalRunId,
        overrideReason: a.overrideReason,
        proposalId: proposalId ?? null,
      }),
    })
    setBusy(null)
    if (res.ok) {
      setApproval(null)
      toast.push({
        tone: 'success',
        message: action === 'activate'
          ? `${STAGE_LABELS[p.stage] ?? p.stage} now uses ${p.version} for every report`
          : `Testing ${p.version} on ${trafficWords(a.trafficPct ?? 0)}`,
      })
      reload()
      reloadStats()
      governance.reload()
    } else {
      const e = describeApiError(res.error, action === 'activate' ? 'Could not switch the prompt' : 'Could not start the test')
      toast.error(e.title, e.hint)
    }
  }

  function openStage(stage: string) {
    setActiveStage(stage)
    document.getElementById('prompt-lab-stages')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }

  function runRecommendation(action: PromptRecommendationAction) {
    // The same review as "Ready to switch" below, with its proposal, so approving it closes that line too.
    if (action.kind === 'switch') {
      const proposal = governance.data?.proposals.find((p) => p.candidate_version_id === action.version.id)
      setApproval({ prompt: action.version, action: 'activate', proposalId: proposal?.id })
    }
    else if (action.kind === 'start') void startTest(action.version, action.pct)
    // Points at the Run button on Triage grading; the paid run still asks first there.
    else if (action.kind === 'grade') navigate('/judge?action=run')
    else openStage(action.stage)
  }

  function setTraffic(p: PromptVersion) {
    setTrafficTarget(p)
  }

  async function commitTraffic(raw: string) {
    if (!trafficTarget) return
    const p = trafficTarget
    const n = Number(raw)
    const pct = Math.max(0, Math.min(100, Math.round(n)))
    if (trafficNeedsApproval(p.traffic_percentage, pct)) {
      setTrafficTarget(null)
      setApproval({ prompt: p, action: 'traffic', pct })
      return
    }
    setBusy(p.id)
    const res = await apiFetch(`/v1/admin/prompt-lab/prompts/${p.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ trafficPercentage: pct }),
    })
    setBusy(null)
    setTrafficTarget(null)
    if (res.ok) {
      toast.push({ tone: 'success', message: `Traffic set to ${pct}%` })
      reload()
    } else {
      const e = describeApiError(res.error, 'Could not change the traffic split')
      toast.error(e.title, e.hint)
    }
  }

  function deletePrompt(p: PromptVersion) {
    setDeleteTarget(p)
  }

  async function commitDelete() {
    if (!deleteTarget) return
    const p = deleteTarget
    setBusy(p.id)
    const res = await apiFetch(`/v1/admin/prompt-lab/prompts/${p.id}`, { method: 'DELETE' })
    setBusy(null)
    setDeleteTarget(null)
    if (res.ok) {
      toast.push({ tone: 'success', message: 'Prompt archived' })
      reload()
    } else {
      const e = describeApiError(res.error, 'Could not archive the prompt')
      toast.error(e.title, e.hint)
    }
  }

  async function saveEdit() {
    if (!editing) return
    setBusy(editing.id)
    const res = await apiFetch<{ id: string; version: string; newVersion: boolean }>(`/v1/admin/prompt-lab/prompts/${editing.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ promptTemplate: editing.prompt_template }),
    })
    setBusy(null)
    if (res.ok) {
      // Versions never change in place: an edit is saved as a new version with no reports.
      toast.push({ tone: 'success', message: res.data?.version ? `Saved as new version ${res.data.version}` : 'Prompt saved' })
      setEditing(null)
      reload()
    } else {
      const e = describeApiError(res.error, 'Could not save the prompt')
      toast.error(e.title, e.hint)
    }
  }

  // Publish context: "Prompt Lab · 4 active · 2 candidates — Mushi Mushi"
  const promptList = data?.prompts ?? []
  const activePrompts = promptList.filter((p) => p.is_active).length
  const candidatePrompts = promptList.length - activePrompts
  usePublishPageContext({
    route: '/prompt-lab',
    title: 'AI prompts',
    summary: loading
      ? 'Loading prompts…'
      : promptList.length === 0
        ? 'No prompt versions yet'
        : `${activePrompts} active · ${candidatePrompts} candidate${candidatePrompts === 1 ? '' : 's'}`,
  })

  if (loading) return <PageState><TableSkeleton rows={6} columns={5} showFilters showKpiStrip label="Loading AI prompts" /></PageState>
  if (error) return <PageState><PageLoadError error={error} code={errorCode} onRetry={reload} /></PageState>
  if (!data || !recommendation) return null

  const parentForDiff = diffing
    ? data.prompts.find((p) => p.id === diffing.parent_version_id)
    : undefined
  const testSummary = promptTestSummary(data.prompts)

  // Rare-use tools. Opened from a fine-tuning link they render first, under the status, instead
  // of at the foot of the page under the eval dataset (2026-11-19: y about 3,300 at 390).
  const advanced = (
    <div id="prompt-lab-fine-tuning" className="scroll-mt-4">
      <DisclosurePanel title="Advanced: fine-tuning & synthetic" open={advancedOpen} onOpenChange={setAdvancedOpen}>
        <div className="space-y-4">
          <FineTuningJobsCard jobs={data.fineTuningJobs ?? []} webhookConfigured={data.fineTuningWebhookConfigured} onChange={reload} />
          <SyntheticReportsCard />
        </div>
      </DisclosurePanel>
    </div>
  )

  return (
    <div className={PAGE_CONTENT_STACK} data-testid="mushi-page-prompt-lab">
      <div className={TOP_LINE_CLASS.page}>
      <PageHeaderBar
        strip={null}
        title="AI prompts"

        helpTitle="About AI prompts"
        helpWhatIsIt="An advanced page (a Lab) for the instructions Mushi Mushi gives the AI at each step: the fast filter, the diagnosis, grading, the fix writer and more. Each step shows the version in use and the version being tested, with their grades from Triage grading."
        helpUseCases={[
          'Test a sharper diagnosis prompt on a share of reports before it replaces the one in use',
          'Change category rules without redeploying: prompts are read from the database',
          'See who changed what, when, and how it graded',
          'Try a prompt change on test reports before real users see it',
        ]}
        helpHowToUse="Open a step from the list at the top. Clone a version and edit it (each save is a new version). Run its golden-set check, then approve a small share of reports (for example 10%). When it grades higher than the one in use, Mushi Mushi suggests switching; an owner or admin approves the switch. Built-in versions are read-only; clone first."
      />
      </div>

      <PanelGroup>
      <PagePosture
        slots={[
          {
            priority: POSTURE_PRIORITY.status,
            // Setup gaps only: the status line below leads with the one recommendation.
            show: promptLabStats.topPriority === 'no_project' || promptLabStats.topPriority === 'no_dataset',
            children: (
              <PromptLabStatusBanner
                stats={promptLabStats}
                onRefresh={() => {
                  reload()
                  reloadStats()
                }}
                refreshing={statsValidating}
              />
            ),
          },
          {
            priority: POSTURE_PRIORITY.heroOrSnapshot,
            children: (
              <PromptLabSnapshotStrip
                stats={promptLabStats}
                statsFetchedAt={statsFetchedAt}
                statsValidating={statsValidating}
                testSummary={testSummary}
                recommendation={recommendation}
                onAction={runRecommendation}
              />
            ),
          },
          {
            priority: POSTURE_PRIORITY.guide,
            show: !shouldHideGuideWhenBannerActive(
              true,
              [...COMMON_HEALTHY_PRIORITIES, 'no_project'],
              promptLabStats.topPriority,
            ),
            children: <PromptLabGuide topPriority={promptLabStats.topPriority} stats={promptLabStats} />,
          },
        ]}
      />

      {fineTuningLink && advanced}

      <PromptScoreboard
        stages={orderedStages}
        grouped={grouped}
        selected={visibleStage}
        headingExtra={<ConfigHelp helpId="prompt-lab.stage" />}
        onOpen={openStage}
      />

      {/* The scoreboard rows above pick the step; a second strip of twelve stage tabs
          repeated them (2026-11-18). The anchor stays for ?tab=prompts&stage= links. */}
      {visibleStage && (
        <div id="prompt-lab-stages" className="min-w-0 scroll-mt-4">
        <PromptStageTable
          key={visibleStage}
          stage={visibleStage}
          prompts={grouped[visibleStage] ?? []}
          busy={busy}
          onClone={clonePrompt}
          onEdit={setEditing}
          onDiff={setDiffing}
          onActivate={activatePrompt}
          onTraffic={setTraffic}
          onDelete={deletePrompt}
        />
        </div>
      )}

      <PromptProposalsCard
        proposals={governance.data?.proposals ?? []}
        prompts={data.prompts}
        onReview={reviewProposal}
        onDismiss={(p) => void dismissProposal(p)}
      />

      <PromptDriftCard />

      <EvalDatasetCard
        total={data.dataset.total}
        labelled={data.dataset.labelled}
        recentSamples={data.dataset.recentSamples}
      />

      {/* Rare-use tools: vendor fine-tuning jobs and synthetic test reports. */}
      {!fineTuningLink && advanced}
      </PanelGroup>

      {/* Endpoints and raw counts: developer detail, at the foot of the page. */}
      <PromptLabReadout
        stats={promptLabStats}
        fetchedAt={statsFetchedAt}
        isValidating={statsValidating}
      />

      {diffing && (
        <PromptDiffModal prompt={diffing} parent={parentForDiff} onClose={() => setDiffing(null)} />
      )}

      {editing && (
        <PromptEditorModal
          prompt={editing}
          onChange={setEditing}
          onClose={() => setEditing(null)}
          onSave={saveEdit}
          saving={busy === editing.id}
        />
      )}

      {trafficTarget && (
        <PromptDialog confirmKind="save"
          title={`How many reports should ${trafficTarget.version} test on?`}
          body="The share of new reports this version diagnoses. The version in use keeps the rest. 0 stops the test."
          label="Share of reports, % (0–100)"
          inputType="number"
          defaultValue={String(trafficTarget.traffic_percentage)}
          confirmLabel="Save share"
          loading={busy === trafficTarget.id}
          validate={(v) => {
            const n = Number(v)
            if (!Number.isFinite(n)) return 'Enter a number between 0 and 100.'
            if (n < 0 || n > 100) return 'Enter a number between 0 and 100.'
            return null
          }}
          onConfirm={commitTraffic}
          onCancel={() => setTrafficTarget(null)}
        />
      )}

      {activateTarget && (
        <ConfirmDialog confirmKind="save"
          title={`Switch ${STAGE_LABELS[activateTarget.stage] ?? activateTarget.stage} to ${activateTarget.version}?`}
          body={`Every new ${STAGE_LABELS[activateTarget.stage] ?? activateTarget.stage} report uses this version from now on, and the tests in this step stop. Next you check it against the golden set and approve. To undo, switch back to the previous version in this table.`}
          confirmLabel="Continue"
          onConfirm={commitActivatePrompt}
          onCancel={() => setActivateTarget(null)}
        />
      )}

      {approval && (
        <RolloutApprovalDialog
          prompt={approval.prompt}
          action={approval.action}
          initialPct={approval.pct}
          run={latestRuns.get(approval.prompt.id)}
          checking={checking}
          approving={busy === approval.prompt.id}
          onRunCheck={() => void runCheck(approval.prompt)}
          onApprove={(a) => void commitApproval(a)}
          onCancel={() => setApproval(null)}
        />
      )}

      {deleteTarget && (
        <ConfirmDialog confirmKind="destructive"
          title={`Archive prompt ${deleteTarget.version}?`}
          body={`"${deleteTarget.version}" leaves this list and stops getting reports. The version, its grades and its audit history are kept.`}
          confirmLabel="Archive prompt"
          tone="danger"
          loading={busy === deleteTarget.id}
          onConfirm={commitDelete}
          onCancel={() => setDeleteTarget(null)}
        />
      )}
    </div>
  )
}
