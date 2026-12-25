/**
 * FILE: apps/admin/src/pages/LessonsPage.tsx
 * PURPOSE: Mistake clusters + learning rules (lessons) management.
 *   Phase 1d of the closed-loop evolution plan.
 *
 *   Tabs (ids in brackets, unchanged for links):
 *     Recurring patterns [clusters] — bugs that keep coming back, most reports
 *                                     first, each with its suggested rule and Promote
 *     Rules in use [lessons]        — promoted rules, retire/restore
 *     Try a change [query]          — paste a diff, see which rules apply (lessons.query)
 */

import { useState, useCallback, useMemo, useRef } from 'react'
import { PAGE_CONTENT_STACK, TOP_LINE_CLASS } from '../lib/pageLayout'
import { useSearchParams } from 'react-router-dom'
import { apiFetch } from '../lib/supabase'
import { apiErrorText } from '../lib/apiErrorText'
import { useEntitlements } from '../lib/useEntitlements'
import { usePageData } from '../lib/usePageData'
import { useToast } from '../lib/toast'
import { usePublishPageContext } from '../lib/pageContext'
import { useSetupStatus } from '../lib/useSetupStatus'
import { refreshNavCounts } from '../lib/useNavCounts'
import { useActiveProjectId } from '../components/ProjectSwitcher'
import { usePageCopy } from '../lib/copy'
import { resolveLessonsLandingTab } from '../lib/lessonsView'
import { PageHeaderBar } from '../components/PageHeaderBar'
import { PageState } from '../components/PageState'
import { PagePosture, POSTURE_PRIORITY } from '../components/PagePosture'
import {
  Card,
  Badge,
  Btn,
  EmptyState,
  ErrorAlert,
  RelativeTime,
  FilterSelect,
  SegmentedControl,
  Textarea,
  PanelGroup,
} from '../components/ui'
import { useProjectScope, useSetProjectScopeMode } from '../lib/projectScope'
import { ConfirmDialog } from '../components/ConfirmDialog'
import { LessonsStatusBanner } from '../components/lessons/LessonsStatusBanner'
import { LessonsSnapshotStrip, lessonsNothingYet } from '../components/lessons/LessonsSnapshotStrip'
import { LessonsReadout } from '../components/lessons/LessonsReadout'
import { lessonsTabCount } from '../components/lessons/lessonsTabCount'
import {
  rulesInUse,
  EMPTY_LESSONS_STATS,
  type LessonsStats,
  type LessonsTabId,
} from '../components/lessons/LessonsStatsTypes'
import { LessonRuleRows, lessonRemoveVerb, lessonWaitsForApproval } from '../components/lessons/LessonRuleRows'
import { LessonApproveBar } from '../components/lessons/LessonApproveBar'
import {
  approveLessons,
  approveManyResultLines,
  rejectLessons,
  rejectManyResultLines,
  type ApproveManyResult,
} from '../components/lessons/lessonApproveMany'
import { Drawer } from '../components/Drawer'
import { TableSkeleton } from '../components/skeletons/TableSkeleton'
import { CHIP_TONE } from '../lib/chipTone'
import { PageLoadError } from '../components/PageLoadError'
import { HelpNote } from '../components/ui/HelpNote'
import { groupClusters, groupedClustersLabel } from '../lib/lessonsView'

// ─── Types ────────────────────────────────────────────────────

interface Lesson {
  id: string
  /** Set by the list; All apps shows each lesson's app (2026-12-04). */
  project_id?: string
  rule_text: string
  anti_pattern: string | null
  summary_paragraph: string | null
  severity: 'info' | 'warn' | 'critical'
  frequency: number
  last_reinforced_at: string
  promoted_at: string
  retired_at: string | null
  /** Null: waiting for an owner or admin; agents don't see it (ADR 0089). */
  approved_at?: string | null
  cluster_id: string | null
  mistake_clusters?: {
    name: string | null
    status: string
    judge_coherence_score: number | null
    cluster_size: number
  } | null
}

interface Cluster {
  id: string
  project_id: string
  cluster_size: number
  severity_distribution: Record<string, number>
  first_seen_at: string
  last_seen_at: string
  status: 'candidate' | 'promoted' | 'retired'
  name: string | null
  summary: string | null
  suggested_rule: string | null
  judge_coherence_score: number | null
}

interface QueryResult {
  lessons: Array<Lesson & { final_score: number; similarity: number }>
  tokens_used: number
  total_candidates: number
}

/** List routes return `{ ok, data: T[], meta }`; usePageData exposes `data` as `T[]`. */
function listRows<T>(payload: T[] | { data: T[] } | null | undefined): T[] {
  if (!payload) return []
  return Array.isArray(payload) ? payload : (payload.data ?? [])
}

// ─── Severity pill ─────────────────────────────────────────────

function SeverityBadge({ severity }: { severity: string }) {
  const className =
    severity === 'critical'
      ? CHIP_TONE.danger
      : severity === 'warn'
        ? CHIP_TONE.warn
        : CHIP_TONE.info
  return (
    <span className={`inline-flex items-center px-2 py-0.5 rounded text-xs font-medium ${className}`}>
      {severity}
    </span>
  )
}

// ─── Tab bar (URL-driven) ─────────────────────────────────────

// No Overview tab: the banner states the posture and the readout sits at the page foot.
// Recurring patterns first: they are what the page asks you to act on.
// Ids are unchanged (?tab=clusters, ?tab=lessons, ?tab=query keep working).
const TABS: Array<{ id: LessonsTabId; label: string; description: string }> = [
  { id: 'clusters', label: 'Recurring patterns', description: 'Bugs that keep coming back with the same cause, each with a suggested rule.' },
  { id: 'lessons',  label: 'Rules in use', description: 'Rules Mushi Mushi follows when it diagnoses and fixes a new report.' },
  { id: 'query',    label: 'Try a change', description: 'Paste a change and see which rules would apply to it.' },
]

/** The tab named in the URL, or null so quickstart can pick one. */
function explicitLessonsTab(value: string | null): LessonsTabId | null {
  if (value === 'lessons' || value === 'clusters' || value === 'query') return value
  return null
}

// ─── Lessons tab ─────────────────────────────────────────────

/** This app or All apps, as on Fix progress: one list of every app's lessons (2026-12-04: 58 waiting
 *  lessons across 7 apps were reviewed one app at a time). */
const LESSON_SCOPE_OPTIONS = [
  { id: 'project', label: 'This app' },
  { id: 'all', label: 'All apps' },
] as const

function LessonsTab({ onChanged, canEditProject, canApproveLessons }: { onChanged: () => void; canEditProject: boolean; canApproveLessons: boolean }) {
  const allApps = useProjectScope().mode === 'all'
  const setScope = useSetProjectScopeMode()
  const [appFilter, setAppFilter] = useState('')
  const listPath = allApps ? '/v1/admin/lessons?limit=500' : '/v1/admin/lessons?limit=100'
  const { data, loading, error, reload } = usePageData<{ data: Lesson[]; meta: { total: number; projects?: Array<{ id: string; name: string }> } }>(
    listPath,
    { scope: allApps ? 'enumeration' : 'project' },
  )
  const [selectedLesson, setSelectedLesson] = useState<Lesson | null>(null)
  const [retiring, setRetiring] = useState<string | null>(null)
  const [approving, setApproving] = useState<string | null>(null)
  // "Approve selected": waiting rows ticked, the request in flight, and its last result.
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set())
  const [approvingMany, setApprovingMany] = useState(false)
  const [manyResult, setManyResult] = useState<ApproveManyResult | null>(null)
  const [rejectResult, setRejectResult] = useState<ReturnType<typeof rejectManyResultLines> | null>(null)
  const toast = useToast()
  const [showRetired, setShowRetired] = useState<'active' | 'retired'>('active')
  // Reject or Retire asks first, with an optional reason for the audit log, and offers Undo (2026-12-04).
  const [confirmRemove, setConfirmRemove] = useState<Lesson | null>(null)
  const [removeReason, setRemoveReason] = useState('')

  const { data: retiredData, reload: reloadRetired } = usePageData<{ data: Lesson[]; meta?: { projects?: Array<{ id: string; name: string }> } }>(
    showRetired === 'retired' ? `${listPath}&retired=true` : null,
    { scope: allApps ? 'enumeration' : 'project' },
  )

  const listed = showRetired === 'active'
    ? listRows(data)
    : listRows(retiredData)
  // All apps: each lesson's app by name, and a filter to one app.
  const appNames = useMemo(() => {
    const m = new Map<string, string>()
    for (const p of [...(data?.meta?.projects ?? []), ...(retiredData?.meta?.projects ?? [])]) m.set(p.id, p.name)
    return m
  }, [data, retiredData])
  const appIds = allApps ? [...new Set(listed.map((l) => l.project_id).filter((id): id is string => !!id))] : []
  const lessons = allApps && appFilter ? listed.filter((l) => l.project_id === appFilter) : listed

  const handleRetire = useCallback(async function handleRetire(
    id: string,
    currentlyRetired: boolean,
    opts: { reason?: string; verb?: 'Reject' | 'Retire' } = {},
  ): Promise<void> {
    setRetiring(id)
    const done = currentlyRetired ? 'restored' : opts.verb === 'Reject' ? 'rejected' : 'retired'
    try {
      const res = await apiFetch(`/v1/admin/lessons/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ retired: !currentlyRetired, ...(opts.reason ? { reason: opts.reason } : {}) }),
      })
      if (!res.ok) {
        toast.error(`Could not mark the lesson ${done}`, apiErrorText(res.error, 'Try again in a moment.'))
        return
      }
      if (currentlyRetired) {
        toast.success('Lesson restored')
      } else {
        toast.success(`Lesson ${done}`, 'It is under Retired now.', {
          label: 'Undo',
          onClick: () => void handleRetire(id, true, { reason: 'Undo' }),
        })
      }
      // Both lists change: the row leaves one view and joins the other.
      reload()
      reloadRetired()
      onChanged()
    } catch {
      toast.error('Could not update lesson', 'Check your connection and try again.')
    } finally {
      setRetiring(null)
    }
  }, [reload, reloadRetired, onChanged, toast])

  const handleApprove = useCallback(async (id: string) => {
    setApproving(id)
    try {
      const res = await apiFetch(`/v1/admin/lessons/${id}/approve`, { method: 'POST' })
      if (!res.ok) {
        toast.error('Could not approve lesson', apiErrorText(res.error, 'Try again in a moment.'))
        return
      }
      toast.success('Lesson approved', 'Agents can read it now.')
      reload()
      onChanged()
    } catch {
      toast.error('Could not approve lesson', 'Check your connection and try again.')
    } finally {
      setApproving(null)
    }
  }, [reload, onChanged, toast])

  /** Undo of a reject: says how many did not come back, in the words of a cause dismissed only in part (SignalsList). */
  const bringBack = useCallback(
    async function undo(ids: string[]): Promise<void> {
      const results = await Promise.all(
        ids.map((id) => apiFetch(`/v1/admin/lessons/${id}`, { method: 'PATCH', body: JSON.stringify({ retired: false, reason: 'Undo' }) })),
      )
      const left = ids.filter((_, i) => !results[i]!.ok)
      if (left.length > 0) {
        const why = apiErrorText(results.find((r) => !r.ok)?.error, 'Try again in a moment.')
        const again = { label: 'Try again', onClick: () => void undo(left) }
        if (left.length === ids.length) toast.error(ids.length > 1 ? 'Could not bring them back' : 'Could not bring it back', why, again)
        else toast.warn(`Brought back ${ids.length - left.length} of ${ids.length}`, `${left.length} could not be brought back and ${left.length === 1 ? 'is' : 'are'} still rejected. ${why}`, again)
      }
      reload()
      reloadRetired()
      onChanged()
    },
    [reload, reloadRetired, onChanged, toast],
  )

  const handleRejectMany = useCallback(async (ids: string[], reason: string | null) => {
    setApprovingMany(true)
    try {
      const res = await rejectLessons(ids, reason)
      if (!res.ok) {
        toast.error('Could not reject lessons', res.message)
        return
      }
      const lines = rejectManyResultLines(res.data)
      setManyResult(null)
      setRejectResult(lines)
      setSelected(new Set())
      const rejected = res.data.rejected
      ;(lines.tone === 'ok' ? toast.success : toast.error)(
        lines.headline,
        undefined,
        rejected.length
          ? {
              label: 'Undo',
              onClick: () => void bringBack(rejected),
            }
          : undefined,
      )
      reload()
      reloadRetired()
      onChanged()
    } catch {
      toast.error('Could not reject lessons', 'Check your connection and try again.')
    } finally {
      setApprovingMany(false)
    }
  }, [reload, reloadRetired, onChanged, toast, bringBack])

  const handleApproveMany = useCallback(async (ids: string[]) => {
    setApprovingMany(true)
    try {
      const res = await approveLessons(ids)
      if (!res.ok) {
        toast.error('Could not approve lessons', res.message)
        return
      }
      setRejectResult(null)
      setManyResult(res.data)
      setSelected(new Set())
      const lines = approveManyResultLines(res.data)
      ;(lines.tone === 'ok' ? toast.success : toast.error)(lines.headline)
      reload()
      onChanged()
    } catch {
      toast.error('Could not approve lessons', 'Check your connection and try again.')
    } finally {
      setApprovingMany(false)
    }
  }, [reload, onChanged, toast])

  if (error) return <ErrorAlert message={error} />

  // Waiting rows only, and only on the active list (a retired lesson is not approved).
  const waitingIds = showRetired === 'active' && canApproveLessons ? lessons.filter(lessonWaitsForApproval).map((l) => l.id) : []
  const toggleSelect = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })

  return (
    <Card>
      <div className="mb-3 flex items-center justify-between gap-4 flex-wrap">
        <p className="min-w-0 flex-1 basis-64 text-sm text-fg-secondary" title="Your editor can read these rules with the lessons.query MCP tool.">
          Approve what agents may read. Reject or retire the rest.
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <SegmentedControl
            value={allApps ? 'all' : 'project'}
            onChange={(v) => {
              setAppFilter('')
              setSelected(new Set())
              setScope(v as 'project' | 'all')
            }}
            options={LESSON_SCOPE_OPTIONS}
            ariaLabel="Which apps"
            size="sm"
          />
          {allApps && appIds.length > 1 ? (
            <FilterSelect
              label="apps"
              options={appIds}
              optionLabel={(id) => appNames.get(id) ?? 'Untitled app'}
              value={appFilter}
              onChange={(e) => {
                setAppFilter(e.target.value)
                setSelected(new Set())
              }}
              data-testid="lessons-app-filter"
            />
          ) : null}
          <SegmentedControl
            value={showRetired}
            onChange={(v) => setShowRetired(v as 'active' | 'retired')}
            options={[
              { id: 'active', label: 'Active' },
              { id: 'retired', label: 'Retired' },
            ]}
            size="sm"
          />
        </div>
      </div>

      {loading && <TableSkeleton rows={8} />}

      {!loading && lessons.length === 0 && (
        // No icon: the compact empty state keeps the page's sans heading
        // (round-2 sweep: the editorial variant set "No lessons yet" in serif).
        // Named like its tab, "Rules in use" (2026-11-19: the tab's empty state said "No lessons yet").
        <EmptyState
          title="No rules in use yet"
          description="A rule is made when 3 or more reports share one cause and read alike. More reports bring the first one."
        />
      )}

      {(waitingIds.length > 0 || manyResult || rejectResult) && (
        <LessonApproveBar
          waitingIds={waitingIds}
          selected={selected}
          onSelectAll={(on) => setSelected(on ? new Set(waitingIds) : new Set())}
          busy={approvingMany}
          onApprove={(ids) => void handleApproveMany(ids)}
          result={manyResult}
          onReject={(ids, reason) => void handleRejectMany(ids, reason)}
          rejectResult={rejectResult}
        />
      )}

      {lessons.length > 0 && (
        <LessonRuleRows
          // Most-seen first: the rule that fires most is the one worth reading.
          rows={[...lessons].sort((x, y) => y.frequency - x.frequency)}
          retiring={retiring}
          canEdit={canEditProject}
          onRetire={(l) => {
            if (l.retired_at) {
              void handleRetire(l.id, true)
              return
            }
            setRemoveReason('')
            setConfirmRemove(l)
          }}
          onOpen={setSelectedLesson}
          approving={approving}
          onApprove={(l) => handleApprove(l.id)}
          canApprove={canApproveLessons}
          // One waiting lesson has its own Approve: nothing to pick.
          selected={waitingIds.length > 1 ? selected : undefined}
          onToggleSelect={(l) => toggleSelect(l.id)}
          appOf={allApps ? (l) => (l.project_id ? appNames.get(l.project_id) ?? null : null) : undefined}
        />
      )}

      {selectedLesson && (
        <Drawer padded
          open={!!selectedLesson}
          title={selectedLesson.mistake_clusters?.name ?? 'Lesson detail'}
          onClose={() => setSelectedLesson(null)}
        >
          <div className="space-y-4">
            <div className="flex items-center gap-2">
              <SeverityBadge severity={selectedLesson.severity} />
              <span className="text-xs text-fg-secondary">seen {selectedLesson.frequency} {selectedLesson.frequency === 1 ? 'time' : 'times'}</span>
            </div>
            <div>
              <h3 className="text-xs font-semibold text-fg-secondary mb-1">Rule</h3>
              <pre className="mushi-code-block mushi-code-body text-sm p-3 rounded-lg whitespace-pre-wrap border border-edge">
                {selectedLesson.rule_text}
              </pre>
            </div>
            {selectedLesson.anti_pattern && (
              <div>
                <h3 className="text-xs font-semibold text-fg-secondary mb-1">What to avoid</h3>
                <p className="text-sm text-fg-secondary">{selectedLesson.anti_pattern}</p>
              </div>
            )}
            {selectedLesson.summary_paragraph && (
              <div>
                <h3 className="text-xs font-semibold text-fg-secondary mb-1">Summary</h3>
                <p className="text-sm text-fg-secondary">{selectedLesson.summary_paragraph}</p>
              </div>
            )}
            {selectedLesson.cluster_id && (
              <div>
                <h3 className="text-xs font-semibold text-fg-secondary mb-1">Learned from</h3>
                <p className="text-xs text-fg-secondary">
                  {selectedLesson.mistake_clusters?.name ?? 'A recurring pattern'}
                  {selectedLesson.mistake_clusters ? ` · ${selectedLesson.mistake_clusters.cluster_size} reports` : ''}
                </p>
              </div>
            )}
            <div className="pt-2 flex gap-2">
              {!selectedLesson.retired_at && !selectedLesson.approved_at ? (
                <Btn kind="save"
                  size="sm"
                  disabled={!canApproveLessons || approving === selectedLesson.id}
                  title={canApproveLessons ? 'Let agents read this lesson.' : 'Only project owners and admins can approve lessons.'}
                  onClick={() => {
                    handleApprove(selectedLesson.id)
                    setSelectedLesson(null)
                  }}
                >
                  Approve lesson
                </Btn>
              ) : null}
              <Btn kind="destructive"
                size="sm"
                variant={selectedLesson.retired_at ? 'ghost' : 'danger'}
                disabled={!canEditProject}
                title={canEditProject ? undefined : 'Viewers can read lessons but cannot change them.'}
                onClick={() => {
                  if (selectedLesson.retired_at) void handleRetire(selectedLesson.id, true)
                  else {
                    setRemoveReason('')
                    setConfirmRemove(selectedLesson)
                  }
                  setSelectedLesson(null)
                }}
              >
                {`${lessonRemoveVerb(selectedLesson)} lesson`}
              </Btn>
            </div>
          </div>
        </Drawer>
      )}

      {confirmRemove && (() => {
        const verb = lessonRemoveVerb(confirmRemove) === 'Reject' ? 'Reject' : 'Retire'
        return (
          <ConfirmDialog confirmKind="destructive"
            title={`${verb} this lesson?`}
            body={
              verb === 'Reject'
                ? 'Agents never read it. It moves to Retired, where you can restore it.'
                : 'Agents stop reading it. It moves to Retired, where you can restore it.'
            }
            details={<span className="line-clamp-3">{confirmRemove.rule_text}</span>}
            confirmLabel={verb}
            tone="danger"
            loading={retiring === confirmRemove.id}
            onCancel={() => setConfirmRemove(null)}
            onConfirm={async () => {
              await handleRetire(confirmRemove.id, false, { reason: removeReason.trim() || undefined, verb })
              setConfirmRemove(null)
            }}
          >
            <Textarea
              label="Why (optional, kept in the audit log)"
              value={removeReason}
              maxLength={500}
              rows={2}
              onChange={(e) => setRemoveReason(e.target.value)}
            />
          </ConfirmDialog>
        )
      })()}
    </Card>
  )
}

// ─── Clusters tab ─────────────────────────────────────────────

/** On the tab it names, the lead's button goes to the first row that waits: to its Approve or Promote. False: no such row is shown. */
function goToNext(tab: LessonsTabId): boolean {
  const next = document.querySelector<HTMLButtonElement>(`[data-next-step="${tab}"]:not(:disabled)`)
  next?.scrollIntoView?.({ block: 'center' })
  next?.focus({ preventScroll: true })
  return next !== null
}

/** Promote can only succeed with 3+ reports and a suggested rule to promote. */
function canPromote(c: Cluster): boolean {
  return c.status === 'candidate' && c.cluster_size >= 3 && !!c.suggested_rule
}

function clusterStatusWord(c: Cluster): string {
  if (c.status === 'promoted') return 'Rule in use'
  if (c.status === 'retired') return 'Retired'
  if (canPromote(c)) return 'Ready to promote'
  return c.cluster_size >= 3 ? 'No rule suggested yet' : 'Still growing'
}

function ClustersTab({ onChanged, canEditProject }: { onChanged: () => void; canEditProject: boolean }) {
  const [statusFilter, setStatusFilter] = useState<'all' | 'candidate' | 'promoted'>('candidate')
  const { data, loading, error, reload } = usePageData<{ data: Cluster[]; meta: { total: number } }>(
    `/v1/admin/clusters?limit=100${statusFilter !== 'all' ? `&status=${statusFilter}` : ''}`,
  )
  const [promoting, setPromoting] = useState<string | null>(null)
  const toast = useToast()

  // Most reports first: the pattern costing you the most time leads.
  const clusters = [...listRows(data)].sort((a, b) => b.cluster_size - a.cluster_size)
  const firstReady = clusters.find((c) => canPromote(c))

  const handlePromote = useCallback(async (cluster: Cluster) => {
    if (!cluster.suggested_rule) {
      toast.error('No suggested rule available — add reports first')
      return
    }
    setPromoting(cluster.id)
    try {
      const res = await apiFetch(`/v1/admin/clusters/${cluster.id}/promote`, {
        method: 'POST',
        body: JSON.stringify({ rule_text: cluster.suggested_rule }),
      })
      if (!res.ok) {
        toast.error('Could not promote cluster', apiErrorText(res.error, 'Try again in a moment.'))
        // ALREADY_PROMOTED means the list is stale: refresh it either way.
        reload()
        return
      }
      toast.success('Cluster promoted to lesson')
      reload()
      onChanged()
    } catch {
      toast.error('Could not promote cluster', 'Check your connection and try again.')
    } finally {
      setPromoting(null)
    }
  }, [toast, reload, onChanged])

  const renderCluster = (cluster: Cluster) => (
    <div
      key={cluster.id}
      className="px-4 py-2 hover:bg-surface-hover"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 flex-wrap mb-1">
            <Badge
              className={cluster.status === 'promoted' ? CHIP_TONE.ok : canPromote(cluster) ? CHIP_TONE.warn : 'bg-surface-overlay text-fg-secondary'}
            >
              {clusterStatusWord(cluster)}
            </Badge>
            <span className="text-xs font-semibold tabular-nums text-fg">
              {cluster.cluster_size} {cluster.cluster_size === 1 ? 'report' : 'reports'}
            </span>
          </div>
          <p className="text-sm font-medium text-fg">
            {cluster.name ?? <span className="text-fg-secondary italic">Unnamed pattern</span>}
          </p>
          {cluster.suggested_rule ? (
            <p className="mt-1 max-w-reading text-sm text-fg-secondary" data-testid="suggested-rule">
              <span className="text-fg-muted">Suggested rule: </span>
              {cluster.suggested_rule}
            </p>
          ) : (
            <p className="mt-1 text-xs text-fg-secondary">A rule is suggested once a few more reports arrive.</p>
          )}
          <p className="text-xs text-fg-secondary mt-1">
            Last seen: <RelativeTime value={cluster.last_seen_at} />
          </p>
        </div>
        {canPromote(cluster) && (
          <Btn kind="save"
            size="sm"
            variant={cluster.id === firstReady?.id ? 'primary' : 'ghost'}
            loading={promoting === cluster.id}
            disabled={promoting !== null || !canEditProject}
            title={canEditProject ? undefined : 'Viewers can read clusters but cannot promote them.'}
            data-next-step="clusters"
            onClick={() => handlePromote(cluster)}
          >
            Promote
          </Btn>
        )}
      </div>
    </div>
  )

  if (error) return <ErrorAlert message={error} />

  return (
    <Card>
      <div className="mb-3 flex items-center justify-between gap-4 flex-wrap">
        <p
          className="min-w-0 flex-1 basis-64 text-sm text-fg-secondary text-pretty"
          title="Bugs that keep coming back with the same cause. Promote one and its suggested rule becomes a rule Mushi Mushi follows on every new report."
        >
          Promote a pattern to make its rule a lesson. Strong ones are promoted every 6 hours.
        </p>
        <SegmentedControl
          value={statusFilter}
          onChange={(v) => setStatusFilter(v as typeof statusFilter)}
          options={[
            { id: 'candidate', label: 'Not a rule yet' },
            { id: 'promoted', label: 'Already rules' },
            { id: 'all', label: 'All' },
          ]}
        />
      </div>

      {loading && <TableSkeleton rows={6} />}

      {!loading && clusters.length === 0 && (
        <EmptyState
          title="No recurring patterns yet"
          description="Patterns form by themselves once several reports share one cause. Nothing to do until then."
        />
      )}

      <div className="panel-bleed divide-y divide-rule-subtle border-t border-rule-subtle empty:hidden">
        {groupClusters(clusters).map((item) =>
          item.kind === 'group' ? (
            <div
              key={item.key}
              className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-4 py-2"
              data-testid="lessons-cluster-group"
            >
              {/* The label already says "still growing"; no chip repeating it. */}
              <span className="min-w-0 text-sm font-medium text-fg">{groupedClustersLabel(item.clusters.length, item.size)}</span>
              <span className="text-xs text-fg-secondary whitespace-nowrap">
                Last seen: <RelativeTime value={item.lastSeenAt} />
              </span>
            </div>
          ) : (
          renderCluster(item.cluster)
          ),
        )}
      </div>
    </Card>
  )
}

// ─── Query Simulator tab ──────────────────────────────────────

function QuerySimTab({ lessonCount }: { lessonCount: number }) {
  const projectId = useActiveProjectId()
  const [diffText, setDiffText] = useState('')
  const [maxTokens, setMaxTokens] = useState(3000)
  const [loading, setLoading] = useState(false)
  const [result, setResult] = useState<QueryResult | null>(null)
  const [error, setError] = useState<string | null>(null)
  const toast = useToast()

  const handleQuery = useCallback(async () => {
    if (!diffText.trim()) {
      toast.error('Paste a code diff or description first')
      return
    }
    if (!projectId) {
      setError('Pick an app at the top, then ask again.')
      return
    }
    setLoading(true)
    setError(null)
    try {
      const res = await apiFetch<QueryResult>('/v1/admin/lessons/query', {
        method: 'POST',
        body: JSON.stringify({ diff_text: diffText, max_tokens: maxTokens, top_k: 15, project_id: projectId }),
      })
      if (!res.ok) {
        setError(apiErrorText(res.error, 'The query did not run. Try again in a moment.'))
        return
      }
      setResult(res.data ?? null)
    } catch {
      setError('Could not reach the server. Check your connection and try again.')
    } finally {
      setLoading(false)
    }
  }, [diffText, maxTokens, projectId, toast])

  return (
    <Card className="space-y-3">
      <HelpNote lead={<h2 className="text-sm font-semibold text-fg">Which rules would an agent read?</h2>}>
        Simulate the <code className="text-xs">lessons.query</code> MCP call.
        Paste a PR diff or code description and see which lessons would be injected into the review context.
      </HelpNote>

      <div>
        <label className="block text-xs font-medium text-fg-secondary mb-1">
          Code diff or description
        </label>
        <textarea
          value={diffText}
          onChange={(e) => setDiffText(e.target.value)}
          placeholder="Paste a PR diff, file contents, or description of the change..."
          className="w-full h-40 px-3 py-2 text-sm font-mono border border-edge rounded-lg bg-surface-root text-fg resize-y focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/50"
        />
      </div>

      <div className="flex items-center gap-4">
        <div className="flex items-center gap-2">
          <label className="text-xs font-medium text-fg-secondary whitespace-nowrap">
            Token budget:
          </label>
          <input
            type="number"
            value={maxTokens}
            onChange={(e) => setMaxTokens(Math.min(8000, Math.max(100, parseInt(e.target.value) || 3000)))}
            className="w-24 px-2 py-1 text-sm border border-edge rounded bg-surface-root text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/50"
          />
        </div>
        {/* Nothing to match against with no lessons: off, with the reason beside it (2026-11-19). */}
        <Btn kind="run" loading={loading} onClick={handleQuery} disabled={lessonCount === 0} aria-describedby={lessonCount === 0 ? 'lessons-query-blocked' : undefined}>
          Query lessons
        </Btn>
        {lessonCount === 0 && (
          <span id="lessons-query-blocked" className="text-xs text-fg-muted" data-testid="lessons-query-blocked">
            No lessons to match yet.
          </span>
        )}
      </div>

      {error && <ErrorAlert message={error} />}

      {result && (
        <div>
          <div className="flex items-center gap-3 mb-3 text-sm text-fg-muted">
            <span>{result.lessons.length} lessons returned</span>
            <span>·</span>
            <span>~{result.tokens_used} tokens used</span>
            <span>·</span>
            <span>{result.total_candidates} candidates considered</span>
          </div>
          <div className="space-y-3">
            {result.lessons.map((lesson, i) => (
              <div
                key={lesson.id}
                className="border-t border-rule-subtle pt-3"
              >
                <div className="flex items-center gap-2 mb-1">
                  <span className="text-xs tabular-nums text-fg-secondary">#{i + 1}</span>
                  <SeverityBadge severity={lesson.severity} />
                  <span className="text-xs text-fg-secondary">
                    score: {(lesson.final_score * 100).toFixed(0)}% · similarity: {(lesson.similarity * 100).toFixed(0)}%
                  </span>
                </div>
                <p className="text-sm text-fg">{lesson.rule_text}</p>
                {lesson.anti_pattern && (
                  <p className="text-xs text-fg-muted mt-1">Anti-pattern: {lesson.anti_pattern}</p>
                )}
              </div>
            ))}
            {result.lessons.length === 0 && (
              <p className="text-sm text-fg-secondary text-center py-4">No matching lessons found. Add more reports to build the lesson library.</p>
            )}
          </div>
        </div>
      )}
    </Card>
  )
}

// ─── Page ─────────────────────────────────────────────────────

export function LessonsPage() {
  const copy = usePageCopy('/lessons')
  const { canEditProject, projectRole } = useEntitlements()
  const canApproveLessons = projectRole === 'owner' || projectRole === 'admin'
  const projectId = useActiveProjectId()
  const setup = useSetupStatus(projectId)
  const projectName = setup.activeProject?.project_name ?? null
  const [searchParams, setSearchParams] = useSearchParams()
  const tabParam = searchParams.get('tab')

  const {
    data: statsData,
    loading: statsLoading,
    error: statsError,
    reload: reloadStats,
    lastFetchedAt: statsFetchedAt,
    isValidating: statsValidating,
  } = usePageData<LessonsStats>('/v1/admin/lessons/stats')
  // Retire / restore / promote change the sidebar's "N active lessons" too.
  // lessons and mistake_clusters are not in the realtime publication, so the
  // badge is refreshed here instead of waiting for a full reload.
  const onLessonsChanged = useCallback(() => {
    reloadStats()
    refreshNavCounts()
  }, [reloadStats])
  const stats = { ...EMPTY_LESSONS_STATS, ...statsData }
  // The server said this team has no app: the no-app banner is the page. The tabs' empty states
  // ("No rules in use yet") read as an app checked and found empty (Screens check r8, run b8b5a817,
  // /lessons: "The empty-result messages imply an app's lessons and rules were checked when no app
  // is selected"). Only on an answer: a loading or failed read keeps the tabs.
  const noApps = statsData != null && statsData.hasAnyProject === false
  // Every mode lands on the work tab that matches the posture; the URL wins.
  const postureTab = resolveLessonsLandingTab(stats)
  const activeTab: LessonsTabId = explicitLessonsTab(tabParam) ?? (postureTab === 'overview' ? 'lessons' : postureTab)

  const setActiveTab = useCallback(
    (tab: LessonsTabId) => {
      setSearchParams((prev) => {
        const next = new URLSearchParams(prev)
        // Always explicit: with no ?tab= the page shows the posture tab.
        next.set('tab', tab)
        return next
      }, { replace: true, preventScrollReset: true })
    },
    [setSearchParams],
  )

  const [visit, setVisit] = useState(0)
  const listRef = useRef<HTMLDivElement>(null)
  /** A filter ("Retired") can hide the row the button speaks of: then the list starts over on its first view, and is shown. */
  const showNext = (tab: LessonsTabId) => {
    if (goToNext(tab)) return
    setVisit((n) => n + 1)
    listRef.current?.scrollIntoView?.({ block: 'start' })
    listRef.current?.focus({ preventScroll: true })
  }

  const tabOptions = useMemo(
    () =>
      TABS.map((t) => ({
        id: t.id,
        label: copy?.tabLabels?.[t.id] ?? t.label,
        // The header's number for the same thing, never a different one (lessonsTabCount).
        count: lessonsTabCount(t.id, { activeLessons: stats.activeLessons, waitingApproval: stats.waitingApproval, readyToPromote: stats.readyToPromote }),
      })),
    [copy?.tabLabels, stats.activeLessons, stats.waitingApproval, stats.readyToPromote],
  )

  usePublishPageContext({
    route: '/lessons',
    title: projectName ? `Lessons · ${projectName}` : 'Lessons',
    summary: statsLoading
      ? 'Loading lessons…'
      : stats.activeLessons === 0 && stats.candidateClusters === 0
        ? 'No lessons or recurring patterns yet'
        : `${rulesInUse(stats)} in use · ${stats.candidateClusters} recurring patterns`,
    criticalCount: stats.criticalLessons,
    questions: stats.activeLessons > 0
      ? [
          'Which lessons would fire on my latest PR diff?',
          'What mistake patterns are we missing from the library?',
        ]
      : ['How do mistake clusters become promoted lessons?'],
  })

  if (statsLoading && !statsData) {
    return (
      <div className="space-y-4 animate-pulse" aria-hidden role="status" aria-label="Loading lessons">
        <div className="h-8 w-48 rounded bg-surface-raised" />
        <div className="h-16 rounded bg-surface-raised/60" />
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="h-20 rounded bg-surface-raised" />
          ))}
        </div>
      </div>
    )
  }

  if (statsError) {
    return <PageState><PageLoadError error={statsError} resource="lessons stats" onRetry={reloadStats} /></PageState>
  }

  return (
    <div className={PAGE_CONTENT_STACK} data-testid="mushi-page-lessons">
      <div className={TOP_LINE_CLASS.page}>
      <PageHeaderBar
        strip={noApps ? null : (
          <SegmentedControl<LessonsTabId> appearance="tabs" size="sm" ariaLabel="Lessons sections" value={activeTab} options={tabOptions} onChange={setActiveTab} />
        )}
        title={copy?.title ?? 'Lessons'}
        projectScope={stats.projectName ?? projectName ?? undefined}
        helpTitle={copy?.help?.title ?? 'About Lessons'}
        helpWhatIsIt={copy?.help?.whatIsIt ?? 'Rules learned from bugs that keep coming back: once 3 or more reports share one cause, Mushi Mushi suggests a rule, and a promoted rule guides every new diagnosis and fix.'}
        helpUseCases={copy?.help?.useCases ?? [
          'Inject relevant lessons into PR review context via the lessons.query MCP tool',
          'Test what rules a diff would trigger using the Query Sim tab',
          'Export active lessons to .mushi/lessons.json for offline CI use',
        ]}
        helpHowToUse={copy?.help?.howToUse ?? 'Promote a recurring pattern to turn its suggested rule into a rule in use. Retire a rule that no longer applies, or run mushi sync-lessons to copy the rules into your repo.'}
      />
      </div>

      <PanelGroup>
      <PagePosture
        slots={[
          {
            priority: POSTURE_PRIORITY.status,
            // The status sentence below says how things stand and what is next, lessons
            // waiting for approval first (ADR 0089 §11: agents read none of them until then).
            // The banner is for a workspace with no project yet.
            show: !stats.hasAnyProject,
            children: (
              <LessonsStatusBanner
                stats={stats}
                onTab={setActiveTab}
                onRefresh={reloadStats}
                refreshing={statsValidating}
              />
            ),
          },
          {
            priority: POSTURE_PRIORITY.heroOrSnapshot,
            // Nothing learned and nothing growing: the tab's empty state says
            // so once (round-2 sweep: "No lessons yet" twice over 0/0 tiles).
            show: !lessonsNothingYet(stats),
            children: (
              <LessonsSnapshotStrip
                stats={stats}
                statsFetchedAt={statsFetchedAt}
                statsValidating={statsValidating}
                statLabels={copy?.statLabels}
                onTab={(tab) => (tab === activeTab ? showNext(tab) : setActiveTab(tab))}
                canApprove={canApproveLessons}
              />
            ),
          },
        ]}
      />

      {noApps ? null : (
        <>
      <div ref={listRef} tabIndex={-1} className="outline-none" data-testid="lessons-tab-body">
      {activeTab === 'lessons' && <LessonsTab key={visit} onChanged={onLessonsChanged} canEditProject={canEditProject} canApproveLessons={canApproveLessons} />}
      {activeTab === 'clusters' && <ClustersTab key={visit} onChanged={onLessonsChanged} canEditProject={canEditProject} />}
      {activeTab === 'query' && <QuerySimTab lessonCount={rulesInUse(stats)} />}
      </div>

      <LessonsReadout stats={stats} fetchedAt={statsFetchedAt} isValidating={statsValidating} />
        </>
      )}
      </PanelGroup>
    </div>
  )
}
