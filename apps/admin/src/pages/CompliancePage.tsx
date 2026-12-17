import { NoAppState } from '../components/NoAppState'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { PAGE_CONTENT_STACK } from '../lib/pageLayout'
import { latestEvidenceByControl as latestSoc2Evidence } from '../lib/soc2Controls'
import { useSearchParams } from 'react-router-dom'
import { apiFetch } from '../lib/supabase'
import { usePageData } from '../lib/usePageData'
import { useMergedErrors } from '../lib/useMergedErrors'
import { usePageCopy } from '../lib/copy'
import { usePublishPageContext } from '../lib/pageContext'
import { useRealtimeReload } from '../lib/realtime'
import { PageHeaderBar } from '../components/PageHeaderBar'
import { UpgradePrompt } from '../components/billing/UpgradePrompt'
import {
  Card,
  Btn,
  Callout,
  EmptyState,
  Input,
  SelectField,
  FilterChip,
  Badge,
  SegmentedControl,
  type FilterChipTone,
} from '../components/ui'
import { ContainedBlock, SignalChip } from '../components/report-detail/ReportSurface'
import { ConfigHelp } from '../components/ConfigHelp'
import { PanelSkeleton } from '../components/skeletons/PanelSkeleton'
import { ResponsiveTable } from '../components/ResponsiveTable'
import { Modal } from '../components/Modal'
import { ConfirmDialog, PromptDialog } from '../components/ConfirmDialog'
import { PageLoadError } from '../components/PageLoadError'
import { describeApiError } from '../lib/humanizeApiError'
import {
  describeNewPolicy,
  describeRetentionChange,
  RETENTION_FIELD_LABELS,
  type RetentionField,
} from '../components/compliance/retentionChange'
import { IconEye } from '../components/icons'
import { useToast } from '../lib/toast'
import { useSetupStatus } from '../lib/useSetupStatus'
import { useActiveProjectId } from '../components/ProjectSwitcher'
import { ComplianceStatusBanner, isComplianceStatusBannerCritical } from '../components/compliance/ComplianceStatusBanner'
import { ComplianceGuide } from '../components/compliance/ComplianceGuide'
import { HoldReplyDialog } from '../components/compliance/HoldReplyDialog'
import { PlaceHoldDialog } from '../components/compliance/PlaceHoldDialog'
import { ComplianceSnapshotStrip } from '../components/compliance/ComplianceSnapshotStrip'
import { ComplianceReadout } from '../components/compliance/ComplianceReadout'
import { PagePosture, POSTURE_PRIORITY } from '../components/PagePosture'
import {
  EMPTY_COMPLIANCE_STATS,
  type ComplianceStats,
  type ComplianceTabId,
} from '../components/compliance/types'
import { CHIP_TONE, runStatusChipTone, runStatusTone } from '../lib/chipTone'
import { consoleDate } from '../lib/format'
import { HelpNote } from '../components/ui/HelpNote'

interface RetentionPolicy {
  project_id: string
  reports_retention_days: number
  audit_retention_days: number
  llm_traces_retention_days: number
  byok_audit_retention_days: number
  legal_hold: boolean
  legal_hold_reason: string | null
  legal_hold_review_at?: string | null
  updated_at: string
  /** Owner/admin of the project's team (server-computed); others may only read. */
  can_manage?: boolean
}

interface Dsar {
  id: string
  project_id: string
  request_type: 'access' | 'export' | 'deletion' | 'rectification'
  subject_email: string | null
  subject_id: string | null
  status: 'pending' | 'in_progress' | 'completed' | 'rejected' | 'waiting_legal_hold'
  fulfilled_at: string | null
  /** When a waiting erasure runs, once its hold has ended. */
  erase_after?: string | null
  /** Erased, but this many model-call traces still wait to be deleted. The request completes by itself. */
  traces_pending?: number
  rejection_reason: string | null
  evidence_url: string | null
  notes: string | null
  created_at: string
}

interface ResidencyProject {
  id: string
  name: string
  slug: string
  data_residency_region: 'us' | 'eu' | 'jp' | 'self' | null
  created_at: string
  /** Owner/admin of the project's team (server-computed); others may only read. */
  can_manage?: boolean
}

const OWNER_ADMIN_ONLY = 'Only team owners and admins can change this. Ask one of them to make the change.'

interface Evidence {
  id: string
  project_id: string
  control: string
  control_label: string
  status: 'pass' | 'warn' | 'fail'
  payload: Record<string, unknown>
  generated_at: string
}

/** DSAR `rejected` stays neutral (not the lifecycle danger tone). */
function dsarStatusChipTone(status: Dsar['status']): string {
  if (status === 'rejected') return CHIP_TONE.neutral
  return runStatusChipTone(status)
}

/**
 * Severity-led filter chips. The page reads `?status=` from the URL so
 * deep links from the dashboard hero (e.g. `/compliance?status=open`) and
 * the Next-Best-Action CTA actually land on a filtered view rather than
 * the firehose. The chips are stable identifiers — never change without
 * also updating useNextBestAction.ts.
 */
type ComplianceFilter = 'all' | 'open' | 'fail' | 'warn' | 'legal_hold'
const FILTER_VALUES: ComplianceFilter[] = ['all', 'open', 'fail', 'warn', 'legal_hold']
function parseFilter(raw: string | null): ComplianceFilter {
  return FILTER_VALUES.includes(raw as ComplianceFilter) ? (raw as ComplianceFilter) : 'all'
}

const FILTER_TONES: Record<ComplianceFilter, FilterChipTone> = {
  all: 'default',
  open: 'warn',
  fail: 'danger',
  warn: 'warn',
  legal_hold: 'info',
}

const FILTER_LABELS: Record<ComplianceFilter, string> = {
  all: 'All',
  open: 'Open',
  fail: 'Failing',
  warn: 'At risk',
  legal_hold: 'Legal hold',
}

const FILTER_HINTS: Record<ComplianceFilter, string> = {
  all: 'Show every section — controls, DSARs, retention, residency.',
  open: 'Failing or warning controls plus pending / in-progress DSARs.',
  fail: 'Only controls failing evidence and DSARs overdue past 21 days.',
  warn: 'Controls flagged with warnings — investigate before they escalate.',
  legal_hold: 'Projects placed on legal hold — retention sweeps are paused.',
}

const COMPLIANCE_TABS: Array<{ id: ComplianceTabId; label: string; description: string }> = [
  {
    id: 'overview',
    label: 'Overview',
    description: 'Posture summary, severity filters, and cross-section audit trail.',
  },
  {
    id: 'evidence',
    label: 'Evidence',
    description: 'Latest SOC 2 control snapshots — expand payload JSON for auditors.',
  },
  {
    id: 'retention',
    label: 'Retention',
    description: 'Per-project retention windows and legal-hold toggles.',
  },
  {
    id: 'dsars',
    label: 'DSARs',
    description: 'GDPR / CCPA subject requests — file, fulfil, or reject within 30 days.',
  },
  {
    id: 'residency',
    label: 'Residency',
    description: 'Pin projects to US / EU / JP clusters before data lands.',
  },
]

function isComplianceTab(value: string | null): value is ComplianceTabId {
  return COMPLIANCE_TABS.some((t) => t.id === value)
}

const GDPR_SLA_DAYS = 30

function dsarIsOpen(d: Dsar): boolean {
  return d.status !== 'completed' && d.status !== 'rejected'
}

function daysSince(iso: string): number {
  const ms = Date.now() - new Date(iso).getTime()
  return Math.max(0, Math.floor(ms / (24 * 60 * 60 * 1000)))
}

export function CompliancePage() {
  const copy = usePageCopy('/compliance')
  const toast = useToast()
  const activeProjectId = useActiveProjectId()
  const setup = useSetupStatus(activeProjectId)
  const projectName = setup.activeProject?.project_name ?? null

  const statsPath = activeProjectId ? '/v1/admin/compliance/stats' : null
  const {
    data: statsData,
    loading: statsLoading,
    error: statsError,
    errorCode: statsErrorCode,
    reload: reloadStats,
    lastFetchedAt,
    isValidating,
  } = usePageData<ComplianceStats>(statsPath)
  const stats = statsData ?? EMPTY_COMPLIANCE_STATS

  const policiesQuery = usePageData<{ policies: RetentionPolicy[] }>('/v1/admin/compliance/retention')
  const dsarsQuery = usePageData<{ requests: Dsar[] }>('/v1/admin/compliance/dsars')
  const evidenceQuery = usePageData<{ evidence: Evidence[] }>('/v1/admin/compliance/evidence')
  const residencyQuery = usePageData<{ projects: ResidencyProject[]; currentRegion: string }>(
    '/v1/admin/residency',
  )
  // Effective report window per project (plan or override) — the same
  // resolver the nightly sweep uses. Lets a project with no policy row start
  // one without silently changing how long its reports are kept.
  const retentionStatusQuery = usePageData<{
    projects: Array<{ project_id: string; retention_days: number; source: string }>
  }>('/v1/admin/retention-status')

  const policies = useMemo(() => policiesQuery.data?.policies ?? [], [policiesQuery.data])
  const dsars = useMemo(() => dsarsQuery.data?.requests ?? [], [dsarsQuery.data])
  const evidence = useMemo(() => evidenceQuery.data?.evidence ?? [], [evidenceQuery.data])
  const residency = useMemo(() => residencyQuery.data?.projects ?? [], [residencyQuery.data])

  const effectiveWindowById = useMemo(() => {
    const map = new Map<string, number>()
    for (const p of retentionStatusQuery.data?.projects ?? []) map.set(p.project_id, p.retention_days)
    return map
  }, [retentionStatusQuery.data])

  const merged = useMergedErrors([
    { ...policiesQuery, label: 'retention policies' },
    { ...dsarsQuery, label: 'DSAR queue' },
    { ...evidenceQuery, label: 'evidence vault' },
    { ...residencyQuery, label: 'residency map' },
  ])
  const loading = merged.loading
  const error = merged.error
  const reloadAll = useCallback(() => {
    reloadStats()
    policiesQuery.reload()
    dsarsQuery.reload()
    evidenceQuery.reload()
    residencyQuery.reload()
    retentionStatusQuery.reload()
  }, [reloadStats, policiesQuery, dsarsQuery, evidenceQuery, residencyQuery, retentionStatusQuery])

  useRealtimeReload(
    ['soc2_evidence', 'data_subject_requests', 'project_retention_policies'],
    reloadAll,
  )

  const [searchParams, setSearchParams] = useSearchParams()
  const tabParam = searchParams.get('tab')
  const activeTab: ComplianceTabId = isComplianceTab(tabParam) ? tabParam : 'overview'
  const activeTabMeta = COMPLIANCE_TABS.find((t) => t.id === activeTab) ?? COMPLIANCE_TABS[0]

  const setActiveTab = useCallback(
    (id: ComplianceTabId) => {
      const next = new URLSearchParams(searchParams)
      if (id === 'overview') next.delete('tab')
      else next.set('tab', id)
      setSearchParams(next, { replace: true, preventScrollReset: true })
    },
    [searchParams, setSearchParams],
  )

  const filter = parseFilter(searchParams.get('status'))
  const effectiveFilter: ComplianceFilter = activeTab === 'overview' ? filter : 'all'
  const setFilter = useCallback(
    (next: ComplianceFilter) => {
      const params = new URLSearchParams(searchParams)
      if (next === 'all') params.delete('status')
      else params.set('status', next)
      setSearchParams(params, { replace: true })
    },
    [searchParams, setSearchParams],
  )

  const setFilterFromBanner = useCallback(
    (status: 'fail' | 'open' | 'legal_hold') => {
      const params = new URLSearchParams(searchParams)
      params.set('status', status)
      if (activeTab !== 'overview') params.delete('tab')
      setSearchParams(params, { replace: true })
    },
    [searchParams, setSearchParams, activeTab],
  )

  const projectNameById = useMemo(() => {
    const map = new Map<string, string>()
    for (const p of residency) map.set(p.id, p.name)
    return map
  }, [residency])

  const [refreshing, setRefreshing] = useState(false)
  const [filing, setFiling] = useState(false)
  const [payloadModalEvidence, setPayloadModalEvidence] = useState<Evidence | null>(null)
  const [rejectingDsar, setRejectingDsar] = useState<Dsar | null>(null)
  const [rejectingBusy, setRejectingBusy] = useState(false)
  // Fulfil a request from here (export or erase the subject's data).
  const [erasingDsar, setErasingDsar] = useState<Dsar | null>(null)
  const [erasingBusy, setErasingBusy] = useState(false)
  const [exportingId, setExportingId] = useState<string | null>(null)
  // Destructive compliance writes go through a confirm first: shortening a
  // window or lifting a legal hold lets the nightly sweep delete data.
  const [retentionConfirm, setRetentionConfirm] = useState<{
    policy: RetentionPolicy
    field: RetentionField
    next: number
  } | null>(null)
  const [liftHoldTarget, setLiftHoldTarget] = useState<RetentionPolicy | null>(null)
  const [placeHoldTarget, setPlaceHoldTarget] = useState<{ projectId: string; name: string; seed?: Partial<RetentionPolicy>; extend?: boolean } | null>(null)
  const [holdReplyFor, setHoldReplyFor] = useState<Dsar | null>(null)
  const [eraseDespiteHold, setEraseDespiteHold] = useState<{ dsar: Dsar; typed: string } | null>(null)
  const [newPolicyTarget, setNewPolicyTarget] = useState<ResidencyProject | null>(null)
  const [policyBusy, setPolicyBusy] = useState(false)
  // Bumped when a retention edit is cancelled or fails, so the input reverts
  // to the saved value instead of keeping the rejected draft.
  const [retentionRevision, setRetentionRevision] = useState(0)
  const [dsarForm, setDsarForm] = useState<{
    requestType: Dsar['request_type']
    subjectEmail: string
    subjectId: string
    notes: string
  }>({
    requestType: 'access',
    subjectEmail: '',
    subjectId: '',
    notes: '',
  })

  // De-duplicate evidence rows so we only render the latest snapshot per
  // (project, control). A non-trivial DB can hold weeks of history under
  // the same control id; rendering all of them on this page would drown
  // the auditor in noise. Sorted by control then project for stable scan.
  // Ids relabelled on 2026-12-02 (CC6.7, CC8.1, A1.2) map onto their new id.
  const latestEvidenceByControl = useMemo(() => {
    // Sort fail → warn → pass so the most actionable rows scan first.
    const STATUS_RANK: Record<Evidence['status'], number> = { fail: 0, warn: 1, pass: 2 }
    return latestSoc2Evidence(evidence).sort((a, b) => {
      const r = STATUS_RANK[a.status] - STATUS_RANK[b.status]
      if (r !== 0) return r
      return a.control.localeCompare(b.control) || a.project_id.localeCompare(b.project_id)
    })
  }, [evidence])

  const refreshEvidence = async () => {
    setRefreshing(true)
    try {
      const res = await apiFetch('/v1/admin/compliance/evidence/refresh', { method: 'POST' })
      if (!res.ok) {
        const e = describeApiError(res.error, 'Could not refresh evidence')
        toast.error(e.title, e.hint)
        return
      }
      toast.success('Evidence snapshot generated')
      reloadAll()
    } finally {
      setRefreshing(false)
    }
  }

  const updatePolicy = async (
    projectId: string,
    patch: Partial<RetentionPolicy>,
    successMessage = 'Retention policy updated',
  ): Promise<boolean> => {
    setPolicyBusy(true)
    const res = await apiFetch(`/v1/admin/compliance/retention/${projectId}`, {
      method: 'PUT',
      body: JSON.stringify(patch),
    })
    setPolicyBusy(false)
    if (!res.ok) {
      const e = describeApiError(res.error, 'Could not update the retention policy')
      toast.error(e.title, e.hint)
      setRetentionRevision((n) => n + 1)
      return false
    }
    toast.success(successMessage)
    reloadAll()
    return true
  }

  // Raising a window can never delete anything, so it saves straight away;
  // lowering one asks first because the next sweep acts on it.
  const requestRetentionChange = (policy: RetentionPolicy, field: RetentionField, next: number) => {
    if (next < policy[field]) {
      setRetentionConfirm({ policy, field, next })
      return
    }
    void updatePolicy(policy.project_id, { [field]: next })
  }

  const setDsarStatus = async (
    id: string,
    status: Dsar['status'],
    extra: { rejection_reason?: string } = {},
  ) => {
    const res = await apiFetch(`/v1/admin/compliance/dsars/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ status, ...extra }),
    })
    if (!res.ok) {
      const e = describeApiError(res.error, 'Could not update the DSAR')
      toast.error(e.title, e.hint)
      return false
    }
    toast.success(`DSAR marked ${status.replace('_', ' ')}`)
    // The banner, snapshot and tab badge read /compliance/stats, so refetch
    // it with the queue or they keep counting the request as open.
    dsarsQuery.reload()
    reloadStats()
    return true
  }

  const confirmRejection = async (reason: string) => {
    if (!rejectingDsar) return
    if (!reason) {
      toast.error('A rejection reason is required for the audit trail')
      return
    }
    setRejectingBusy(true)
    const ok = await setDsarStatus(rejectingDsar.id, 'rejected', { rejection_reason: reason })
    setRejectingBusy(false)
    if (ok) setRejectingDsar(null)
  }

  // Downloads everything the project holds about the subject as JSON. The
  // server writes the audit row before it reads anything.
  const exportDsar = async (d: Dsar) => {
    setExportingId(d.id)
    const res = await apiFetch<Record<string, unknown>>(`/v1/admin/compliance/dsars/${d.id}/export`, {
      method: 'POST',
      body: JSON.stringify({}),
    })
    setExportingId(null)
    if (!res.ok) {
      const e = describeApiError(res.error, "Could not export this person's data")
      toast.error(e.title, e.hint)
      return
    }
    const blob = new Blob([JSON.stringify(res.data, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `data-export-${d.id.slice(0, 8)}.json`
    a.click()
    URL.revokeObjectURL(url)
    toast.success('Export downloaded', 'Screenshot links in the file work for one hour.')
  }

  /** Traces still waiting: the person's data is erased, but the request is not complete. */
  const tellErased = (message: string | undefined, done: string) =>
    message
      ? toast.warn(message, 'The request stays in progress. Mushi Mushi tries again every day and completes it when they are gone.')
      : toast.success('Data erased', done)

  const confirmErase = async (typed: string) => {
    if (!erasingDsar) return
    setErasingBusy(true)
    const res = await apiFetch<{ message?: string }>(`/v1/admin/compliance/dsars/${erasingDsar.id}/erase`, {
      method: 'POST',
      body: JSON.stringify({ confirm: typed }),
    })
    setErasingBusy(false)
    if (!res.ok && (res.error as { code?: string } | undefined)?.code === 'LEGAL_HOLD') {
      // The app is on legal hold: the request now waits. An owner or admin may still erase, with a reason.
      setEraseDespiteHold({ dsar: erasingDsar, typed })
      setErasingDsar(null)
      dsarsQuery.reload()
      return
    }
    if (!res.ok) {
      const e = describeApiError(res.error, "Could not erase this person's data")
      toast.error(e.title, e.hint)
      return
    }
    setErasingDsar(null)
    tellErased(res.data?.message, 'The request is marked completed. Model-call traces can take up to 15 minutes to disappear.')
    dsarsQuery.reload()
    reloadStats()
  }

  const fileDsar = async () => {
    if (!dsarForm.subjectEmail.trim()) {
      toast.error('Subject email is required')
      return
    }
    if (!setup.activeProject) {
      toast.error('No app picked', 'Pick an app at the top before filing a data request.')
      return
    }
    setFiling(true)
    const res = await apiFetch('/v1/admin/compliance/dsars', {
      method: 'POST',
      body: JSON.stringify({
        projectId: setup.activeProject.project_id,
        request_type: dsarForm.requestType,
        subject_email: dsarForm.subjectEmail.trim(),
        subject_id: dsarForm.subjectId.trim() || undefined,
        notes: dsarForm.notes.trim() || undefined,
      }),
    })
    setFiling(false)
    if (!res.ok) {
      const e = describeApiError(res.error, 'Could not file the DSAR')
      toast.error(e.title, e.hint)
      return
    }
    toast.success('DSAR filed', 'Auditor evidence row was created')
    setDsarForm({ requestType: 'access', subjectEmail: '', subjectId: '', notes: '' })
    dsarsQuery.reload()
    reloadStats()
  }

  // ── Derivations used by the hero, the chip rail, and the cards ──────────
  const failEvidenceCount = latestEvidenceByControl.filter((e) => e.status === 'fail').length
  const warnEvidenceCount = latestEvidenceByControl.filter((e) => e.status === 'warn').length
  const openDsars = useMemo(() => dsars.filter(dsarIsOpen), [dsars])
  const overdueDsars = useMemo(
    () => openDsars.filter((d) => daysSince(d.created_at) >= GDPR_SLA_DAYS - 9),
    [openDsars],
  )
  const legalHoldPolicies = useMemo(() => policies.filter((p) => p.legal_hold), [policies])
  // Waiting erasures with a run date: their hold has ended. An app put back on hold shows none.
  const scheduledErasures = useMemo(() => {
    const held = new Set(legalHoldPolicies.map((p) => p.project_id))
    return dsars
      .filter((d) => d.status === 'waiting_legal_hold' && d.erase_after && !held.has(d.project_id))
      .sort((a, b) => a.erase_after!.localeCompare(b.erase_after!))
  }, [dsars, legalHoldPolicies])
  const latestEvidenceTs = latestEvidenceByControl.reduce<string | null>(
    (acc, e) => (!acc || e.generated_at > acc ? e.generated_at : acc),
    null,
  )

  // Counts shown next to each chip — these read live from the *unfiltered*
  // server data so the user always knows how much work is hiding behind a
  // chip before they click.
  const filterCounts: Record<ComplianceFilter, number | null> = {
    all: null,
    open: openDsars.length + failEvidenceCount + warnEvidenceCount,
    fail: failEvidenceCount + overdueDsars.length,
    warn: warnEvidenceCount,
    legal_hold: legalHoldPolicies.length,
  }

  // Per-card row filtering. We split the predicates per section so a single
  // chip can reshape the page without each table reaching for its own copy
  // of the rules.
  const visibleEvidence = useMemo(() => {
    if (effectiveFilter === 'fail') return latestEvidenceByControl.filter((e) => e.status === 'fail')
    if (effectiveFilter === 'warn') return latestEvidenceByControl.filter((e) => e.status === 'warn')
    if (effectiveFilter === 'open') return latestEvidenceByControl.filter((e) => e.status !== 'pass')
    if (effectiveFilter === 'legal_hold') return []
    return latestEvidenceByControl
  }, [effectiveFilter, latestEvidenceByControl])

  const visibleDsars = useMemo(() => {
    if (effectiveFilter === 'fail') return overdueDsars
    if (effectiveFilter === 'warn')
      return openDsars.filter((d) => {
        const age = daysSince(d.created_at)
        return age >= 14 && age < GDPR_SLA_DAYS - 9
      })
    if (effectiveFilter === 'open') return openDsars
    if (effectiveFilter === 'legal_hold') return []
    return dsars
  }, [effectiveFilter, dsars, openDsars, overdueDsars])

  // Accessible projects with no policy row yet: they follow their plan's
  // window, and need a way to start a policy or go on legal hold.
  const projectsWithoutPolicy = useMemo(() => {
    const withPolicy = new Set(policies.map((p) => p.project_id))
    return effectiveFilter === 'all' ? residency.filter((p) => !withPolicy.has(p.id)) : []
  }, [policies, residency, effectiveFilter])

  const startPolicy = (project: ResidencyProject, legalHold: boolean) => {
    const planWindow = effectiveWindowById.get(project.id)
    if (planWindow == null) {
      toast.error('Could not read the current window', 'Refresh the page, then try again.')
      return
    }
    // Seed the reports window with the one in force today, so creating the
    // row changes nothing until the user edits it.
    if (legalHold) {
      setPlaceHoldTarget({ projectId: project.id, name: project.name, seed: { reports_retention_days: planWindow } })
      return
    }
    void updatePolicy(project.id, { reports_retention_days: planWindow }, `Policy created for ${project.name}`)
  }

  const visiblePolicies = useMemo(() => {
    if (effectiveFilter === 'legal_hold') return legalHoldPolicies
    if (effectiveFilter === 'fail' || effectiveFilter === 'warn' || effectiveFilter === 'open') return []
    return policies
  }, [effectiveFilter, policies, legalHoldPolicies])

  const showEvidenceSection =
    activeTab === 'overview' || activeTab === 'evidence'
      ? effectiveFilter === 'all' ||
        effectiveFilter === 'open' ||
        effectiveFilter === 'fail' ||
        effectiveFilter === 'warn'
      : false
  const showResidencyCard =
    (activeTab === 'overview' || activeTab === 'residency') && effectiveFilter === 'all'
  const showRetentionSection =
    (activeTab === 'overview' || activeTab === 'retention') &&
    (effectiveFilter === 'all' || effectiveFilter === 'legal_hold')
  const showDsarsSection =
    activeTab === 'overview' || activeTab === 'dsars'
      ? effectiveFilter === 'all' ||
        effectiveFilter === 'open' ||
        effectiveFilter === 'fail' ||
        effectiveFilter === 'warn'
      : false

  const criticalCount =
    (stats.soc2Entitlement ? 0 : 1) +
    stats.controlsFail +
    stats.overdueDsars +
    (stats.evidenceNeverGenerated && stats.soc2Entitlement ? 1 : 0)

  usePublishPageContext({
    route: '/compliance',
    title: `${activeTabMeta.label} · Compliance`,
    summary: activeTabMeta.description,
    filters: {
      tab: activeTab,
      status: filter !== 'all' ? filter : undefined,
      project_id: activeProjectId ?? undefined,
    },
    criticalCount,
  })

  const tabOptions = useMemo(
    () => [
      { id: 'overview' as const, label: 'Overview' },
      {
        id: 'evidence' as const,
        label: 'Evidence',
        count: stats.controlsFail > 0 ? stats.controlsFail : stats.controlsTotal > 0 ? stats.controlsTotal : undefined,
      },
      {
        id: 'retention' as const,
        label: 'Retention',
        count: stats.legalHoldCount > 0 ? stats.legalHoldCount : undefined,
      },
      {
        id: 'dsars' as const,
        label: 'DSARs',
        count: stats.openDsars > 0 ? stats.openDsars : undefined,
      },
      { id: 'residency' as const, label: 'Residency' },
    ],
    [stats.controlsFail, stats.controlsTotal, stats.legalHoldCount, stats.openDsars],
  )

  if (!activeProjectId) {
    return (
      <div className={PAGE_CONTENT_STACK} data-testid="mushi-page-compliance">
        <PageHeaderBar
          title={copy?.title ?? 'Compliance'}

          helpTitle={copy?.help?.title ?? 'About Compliance'}
          helpWhatIsIt={
            copy?.help?.whatIsIt ??
            'SOC 2 Type 1 readiness — control evidence, retention windows, and Data Subject Access Request (DSAR) audit trail.'
          }
          helpUseCases={
            copy?.help?.useCases ?? [
              'Demonstrate per-control evidence to your auditor at a single glance',
              'Tune per-project data retention windows and place projects on legal hold',
              'Track and fulfil GDPR/CCPA data subject requests within 30 days',
            ]
          }
          helpHowToUse={
            copy?.help?.howToUse ??
            'Evidence is auto-generated nightly at 04:30 UTC. Retention sweeps run nightly at 03:30 UTC. Click Refresh evidence to take an on-demand snapshot.'
          }
        />
        <NoAppState purpose="see its compliance evidence and data requests" />
      </div>
    )
  }

  if (statsLoading && !statsData) {
    return <PanelSkeleton rows={6} label="Loading compliance" />
  }
  if (statsError) {
    return <PageLoadError error={statsError} code={statsErrorCode} onRetry={reloadAll} />
  }

  // A plan without SOC 2: the upgrade panel is the page, as on Single sign-on. A "needs
  // Enterprise" banner sat over the full evidence table, two upgrade buttons and Refresh
  // evidence, which the plan cannot use (console audit 2026-11-21).
  if (statsData && !stats.soc2Entitlement) {
    return (
      <div className="space-y-4" data-testid="compliance-locked">
      <PageHeaderBar
        title={copy?.title ?? 'Compliance'}
        projectScope={stats.projectName ?? projectName ?? undefined}
        helpTitle={copy?.help?.title ?? 'About Compliance'}
        helpWhatIsIt={
          copy?.help?.whatIsIt ??
          'SOC 2 Type 1 readiness — control evidence, retention windows, and Data Subject Access Request (DSAR) audit trail.'
        }
      />
        <UpgradePrompt flag="soc2" currentPlan={stats.planDisplayName} />
      </div>
    )
  }

  return (
    <div className="space-y-4">
      <PageHeaderBar
        title={copy?.title ?? 'Compliance'}
        projectScope={stats.projectName ?? projectName ?? undefined}

        helpTitle={copy?.help?.title ?? 'About Compliance'}
        helpWhatIsIt={
          copy?.help?.whatIsIt ??
          'SOC 2 Type 1 readiness — control evidence, retention windows, and Data Subject Access Request (DSAR) audit trail.'
        }
        helpUseCases={
          copy?.help?.useCases ?? [
            'Demonstrate per-control evidence to your auditor at a single glance',
            'Tune per-project data retention windows and place projects on legal hold',
            'Track and fulfil GDPR/CCPA data subject requests within 30 days',
          ]
        }
        helpHowToUse={
          copy?.help?.howToUse ??
          'Evidence is auto-generated nightly at 04:30 UTC. Retention sweeps run nightly at 03:30 UTC. Click Refresh evidence to take an on-demand snapshot.'
        }
      >
        {stats.soc2Entitlement ? (
          <Badge tone="ok">SOC 2 enabled</Badge>
        ) : (
          <Badge tone="warn">{stats.planDisplayName} — upgrade for compliance</Badge>
        )}
        {/* Header actions are size sm on every page; these two were the default size (audit 2026-11-21). */}
        <Btn kind="bring" variant="ghost" glyph="refresh" size="sm" onClick={refreshEvidence} disabled={refreshing} loading={refreshing} data-dav-anchor="compliance:act">
          Refresh evidence
        </Btn>
        <Btn kind="bring" glyph="download" size="sm" variant="ghost" onClick={() => window.print()} title="Renders the page via @media print so you can save as PDF">
          Export PDF
        </Btn>
      </PageHeaderBar>

      <PagePosture
        slots={[
          {
            priority: POSTURE_PRIORITY.status,
            show: isComplianceStatusBannerCritical(stats),
            children: (
              <ComplianceStatusBanner
                stats={stats}
                onTab={setActiveTab}
                onFilter={setFilterFromBanner}
                onRefreshEvidence={refreshEvidence}
                refreshing={refreshing}
              />
            ),
          },
          {
            priority: POSTURE_PRIORITY.status,
            show: scheduledErasures.length > 0,
            children: (
              <Callout
                tone="warn"
                label={`${scheduledErasures.length} waiting ${scheduledErasures.length === 1 ? 'erasure runs' : 'erasures run'} from ${consoleDate(scheduledErasures[0]?.erase_after ?? '')}`}
                action={
                  <Btn kind="open" size="sm" variant="ghost" onClick={() => setActiveTab('dsars')}>
                    See data requests
                  </Btn>
                }
                data-testid="scheduled-erasures"
              >
                The legal hold they waited for has ended. If you still have to keep this data, place the app on legal
                hold again before that day. An erasure cannot be undone.
              </Callout>
            ),
          },
          {
            priority: POSTURE_PRIORITY.heroOrSnapshot,
            children: (
              <ComplianceSnapshotStrip
                stats={stats}
                statsFetchedAt={lastFetchedAt}
                statsValidating={isValidating}
                sectionTitle={copy?.sections?.snapshot ?? 'Compliance snapshot'}
                hint={activeTabMeta.description}
                statLabels={copy?.statLabels}
              />
            ),
          },
          {
            priority: POSTURE_PRIORITY.guide,
            children: <ComplianceGuide topPriority={stats.topPriority} stats={stats} />,
          },
        ]}
      />

      <SegmentedControl appearance="tabs"
        value={activeTab}
        onChange={setActiveTab}
        options={tabOptions}
        ariaLabel="Compliance sections"
        size="sm"
      />

      {activeTab === 'overview' && (
      <>
      <ComplianceReadout stats={stats} fetchedAt={lastFetchedAt} isValidating={isValidating} />
      {/* URL-driven status filter. Deep links from the Next-Best-Action
          (e.g. /compliance?status=open) drop the user straight onto the
          relevant view. */}
      <div className="flex flex-wrap items-center gap-1.5">
        {FILTER_VALUES.map((f) => (
          <FilterChip
            key={f}
            label={FILTER_LABELS[f]}
            count={filterCounts[f] ?? undefined}
            active={filter === f}
            tone={FILTER_TONES[f]}
            hint={FILTER_HINTS[f]}
            onClick={() => setFilter(f)}
          />
        ))}
      </div>
      </>
      )}

      {loading ? <PanelSkeleton rows={5} label="Loading compliance data" /> : error ? (
        <PageLoadError
          error={error}
          code={merged.errorCode}
          resource={merged.failedLabel ?? 'compliance data'}
          onRetry={merged.retry}
        />
      ) : (
        <>
          {/* Filter-wide empty state — shown when every section the filter
              would render comes back empty. Avoids the "I clicked Open and
              the page looks dead" UX. */}
          {filter !== 'all' &&
            visibleEvidence.length === 0 &&
            visibleDsars.length === 0 &&
            visiblePolicies.length === 0 && (
              <Card className="p-6">
                <EmptyState
                  title={
                    filter === 'open'
                      ? 'All clear — no open compliance items'
                      : filter === 'fail'
                        ? 'No failing controls or overdue DSARs'
                        : filter === 'warn'
                          ? 'No at-risk items'
                          : 'No projects on legal hold'
                  }
                  description={
                    filter === 'legal_hold'
                      ? 'Place a project on legal hold from the All view to suspend its retention sweeps.'
                      : `Last evidence snapshot ${latestEvidenceTs ? consoleDate(latestEvidenceTs, { time: true }) : 'has not been generated yet'}.`
                  }
                />
              </Card>
            )}

          {showEvidenceSection && (
            <Card className="p-5">
              <div className="flex items-baseline justify-between mb-2 gap-2 flex-wrap">
                <div className="flex flex-wrap items-center gap-2">
                  <SignalChip tone="neutral" className="uppercase tracking-wider font-medium">
                    Latest control evidence
                  </SignalChip>
                  {filter !== 'all' && (
                    <SignalChip tone="warn">
                      filtered to {FILTER_LABELS[filter].toLowerCase()}
                    </SignalChip>
                  )}
                </div>
                {visibleEvidence.length > 0 && (
                  <SignalChip tone="neutral" className="tabular-nums">
                    {visibleEvidence.length} of {latestEvidenceByControl.length}
                  </SignalChip>
                )}
              </div>
              {visibleEvidence.length === 0 ? (
                <EmptyState
                  title={
                    filter === 'fail'
                      ? 'No failing controls'
                      : filter === 'warn'
                        ? 'No warning controls'
                        : filter === 'open'
                          ? 'No open controls'
                          : 'No evidence rows yet'
                  }
                  description={
                    filter === 'all'
                      ? 'Click Refresh evidence to generate the first snapshot.'
                      : 'Switch to All to see the full evidence pack.'
                  }
                />
              ) : (
                <ResponsiveTable>
                  <table className="w-full text-xs" data-dav-anchor="compliance:decide">
                    <thead className="text-fg-secondary text-3xs font-semibold">
                      <tr className="border-b border-edge-subtle">
                        <th className="py-1.5 text-left">Control</th>
                        <th className="text-left">Label</th>
                        <th className="text-left">Project</th>
                        <th className="text-left">Status</th>
                        <th className="text-left">Generated</th>
                        <th className="text-right">Payload</th>
                      </tr>
                    </thead>
                    <tbody>
                      {visibleEvidence.map((ev) => (
                        <tr key={ev.id} className="border-b border-edge-subtle/40">
                          <td className="py-1.5 font-mono">{ev.control}</td>
                          <td>{ev.control_label}</td>
                          <td className="opacity-80">
                            {projectNameById.get(ev.project_id) ?? (
                              <code className="text-2xs opacity-60">{ev.project_id.slice(0, 8)}</code>
                            )}
                          </td>
                          <td>
                            <Badge tone={runStatusTone(ev.status)}>
                              {ev.status.toUpperCase()}
                            </Badge>
                          </td>
                          <td className="opacity-70">{consoleDate(ev.generated_at, { time: true })}</td>
                          <td className="text-right">
                            <Btn kind="open" glyph="none"
                              size="sm"
                              variant="ghost"
                              onClick={() => setPayloadModalEvidence(ev)}
                              aria-label={`View ${ev.control} payload`}
                              title="View full evidence payload"
                              className="!px-1.5"
                            >
                              <IconEye />
                            </Btn>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </ResponsiveTable>
              )}
            </Card>
          )}

          {showResidencyCard && (
            <Card className="p-5">
              <div className="flex items-baseline justify-between mb-2 gap-2 flex-wrap">
                <div className="inline-flex items-center gap-1">
                  <SignalChip tone="neutral" className="uppercase tracking-wider font-medium">
                    Data residency
                  </SignalChip>
                  <ConfigHelp helpId="compliance.residency.region" />
                </div>
              </div>
              <ContainedBlock tone="muted" className="max-w-2xl">
                <HelpNote>
                  <strong>Stored in Tokyo, Japan.</strong> Mushi Mushi Cloud keeps every project's reports, screenshots
                  and logs in one place: Tokyo (AWS ap-northeast-1). You cannot choose another region yet. If you
                  self-host Mushi Mushi, the database and file storage are wherever you run them.
                </HelpNote>
              </ContainedBlock>
            </Card>
          )}

          {showRetentionSection && (
            <Card className="p-5">
              <div className="flex flex-wrap items-center gap-2 mb-2">
                <SignalChip tone="neutral" className="uppercase tracking-wider font-medium">
                  Retention policies
                </SignalChip>
                {filter === 'legal_hold' && (
                  <SignalChip tone="info">showing legal-hold projects only</SignalChip>
                )}
              </div>
              {visiblePolicies.length === 0 && projectsWithoutPolicy.length === 0 ? (
                <EmptyState
                  title={
                    filter === 'legal_hold'
                      ? 'No projects on legal hold'
                      : 'No retention policies set'
                  }
                  description={
                    filter === 'legal_hold'
                      ? undefined
                      : "Each project keeps reports for its plan's window until you save a policy."
                  }
                />
              ) : (
                <div className="space-y-2">
                  {visiblePolicies.map((p) => (
                    <div key={p.project_id} className="rounded border border-edge-subtle p-2">
                      <div className="flex items-center justify-between mb-2 gap-2 flex-wrap">
                        <div className="min-w-0">
                          <div className="text-xs font-medium truncate">
                            {projectNameById.get(p.project_id) ?? 'Project'}
                          </div>
                          <SignalChip tone="neutral" className="font-mono text-2xs mt-0.5">
                            {p.project_id}
                          </SignalChip>
                        </div>
                        <div className="inline-flex items-center gap-1">
                          {p.legal_hold && (
                            <SignalChip tone="info" className="uppercase">
                              Legal hold
                            </SignalChip>
                          )}
                          {p.legal_hold && (
                            <Btn
                              kind="open"
                              size="sm"
                              variant="ghost"
                              disabled={policyBusy || p.can_manage === false}
                              title={p.can_manage === false ? OWNER_ADMIN_ONLY : undefined}
                              onClick={() => setPlaceHoldTarget({ projectId: p.project_id, name: projectNameById.get(p.project_id) ?? 'this app', extend: true })}
                            >
                              {!p.legal_hold_review_at
                                ? 'Set review date'
                                : p.legal_hold_review_at < new Date().toISOString().slice(0, 10)
                                  ? `Review overdue since ${p.legal_hold_review_at}`
                                  : `Review on ${p.legal_hold_review_at}`}
                            </Btn>
                          )}
                          <Btn kind={p.legal_hold ? 'destructive' : 'save'} glyph={p.legal_hold ? 'stop' : 'check'}
                            size="sm"
                            variant={p.legal_hold ? 'danger' : 'ghost'}
                            disabled={policyBusy || p.can_manage === false}
                            title={p.can_manage === false ? OWNER_ADMIN_ONLY : undefined}
                            onClick={() =>
                              p.legal_hold
                                ? setLiftHoldTarget(p)
                                : setPlaceHoldTarget({ projectId: p.project_id, name: projectNameById.get(p.project_id) ?? 'this app' })
                            }
                          >
                            {p.legal_hold ? 'Lift legal hold' : 'Place on legal hold'}
                          </Btn>
                          <ConfigHelp helpId="compliance.legal_hold" />
                        </div>
                      </div>
                      <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
                        <RetentionInput
                          label="Reports"
                          helpId="compliance.retention.reports_days"
                          value={p.reports_retention_days}
                          revision={retentionRevision}
                          readOnly={p.can_manage === false}
                          onChange={(v) => requestRetentionChange(p, 'reports_retention_days', v)}
                        />
                        <RetentionInput
                          label="Audit"
                          helpId="compliance.retention.audit_days"
                          value={p.audit_retention_days}
                          revision={retentionRevision}
                          readOnly={p.can_manage === false}
                          onChange={(v) => requestRetentionChange(p, 'audit_retention_days', v)}
                        />
                        <RetentionInput
                          label="LLM traces"
                          helpId="compliance.retention.events_days"
                          value={p.llm_traces_retention_days}
                          revision={retentionRevision}
                          readOnly={p.can_manage === false}
                          onChange={(v) => requestRetentionChange(p, 'llm_traces_retention_days', v)}
                        />
                        <RetentionInput
                          label="BYOK audit"
                          helpId="compliance.retention.attachments_days"
                          value={p.byok_audit_retention_days}
                          revision={retentionRevision}
                          readOnly={p.can_manage === false}
                          onChange={(v) => requestRetentionChange(p, 'byok_audit_retention_days', v)}
                        />
                      </div>
                    </div>
                  ))}
                  {projectsWithoutPolicy.map((project) => {
                    const planWindow = effectiveWindowById.get(project.id)
                    const locked = project.can_manage === false
                    return (
                      <div
                        key={project.id}
                        className="flex flex-wrap items-center justify-between gap-2 rounded border border-dashed border-edge-subtle p-2"
                      >
                        <div className="min-w-0">
                          <div className="text-xs font-medium truncate">{project.name}</div>
                          <p className="text-2xs text-fg-muted">
                            {planWindow != null
                              ? `No policy yet. Reports are kept ${planWindow} days (the plan window).`
                              : 'No policy yet. Reports follow the plan window.'}
                          </p>
                        </div>
                        <div className="inline-flex items-center gap-1">
                          <Btn kind="save"
                            size="sm"
                            variant="ghost"
                            disabled={policyBusy || planWindow == null || locked}
                            title={locked ? OWNER_ADMIN_ONLY : undefined}
                            onClick={() => setNewPolicyTarget(project)}
                          >
                            Set a custom policy
                          </Btn>
                          <Btn kind="save"
                            size="sm"
                            variant="ghost"
                            disabled={policyBusy || planWindow == null || locked}
                            title={locked ? OWNER_ADMIN_ONLY : undefined}
                            onClick={() => startPolicy(project, true)}
                          >
                            Place on legal hold
                          </Btn>
                        </div>
                      </div>
                    )
                  })}
                </div>
              )}
            </Card>
          )}

          {showDsarsSection && (
            <Card className="p-5">
              <div className="mb-2 flex flex-wrap items-baseline gap-2">
                <SignalChip tone="neutral" className="uppercase tracking-wider font-medium">
                  Data subject requests
                </SignalChip>
                {filter !== 'all' && (
                  <SignalChip tone="warn">
                    filtered to {FILTER_LABELS[filter].toLowerCase()}
                  </SignalChip>
                )}
              </div>
              <ContainedBlock tone="muted" className="mb-3">
                <HelpNote>
                  File a request when a user invokes their GDPR/CCPA right to access, export, deletion, or rectification.
                  Mark it complete within {GDPR_SLA_DAYS} days to stay compliant.
                </HelpNote>
              </ContainedBlock>

              {/* Filing form is hidden on focused views — the user clicked
                  "Open" because they want to clear work, not file new
                  requests. Available again on the All view. */}
              {effectiveFilter === 'all' && (
                <div className="grid grid-cols-1 md:grid-cols-4 gap-2 mb-3 border border-edge-subtle rounded-sm p-2 bg-surface-overlay">
                  <SelectField
                    label="Request type"
                    value={dsarForm.requestType}
                    onChange={(e) => setDsarForm((f) => ({ ...f, requestType: e.target.value as Dsar['request_type'] }))}
                  >
                    <option value="access">Access</option>
                    <option value="export">Export</option>
                    <option value="deletion">Deletion</option>
                    <option value="rectification">Rectification</option>
                  </SelectField>
                  <Input
                    label="Subject email"
                    helpId="compliance.dsar.subject_email"
                    placeholder="subject@example.com"
                    value={dsarForm.subjectEmail}
                    onChange={(e) => setDsarForm((f) => ({ ...f, subjectEmail: e.target.value }))}
                  />
                  <Input
                    label="Subject user ID (optional)"
                    placeholder="auth-user-uuid"
                    value={dsarForm.subjectId}
                    onChange={(e) => setDsarForm((f) => ({ ...f, subjectId: e.target.value }))}
                  />
                  <Input
                    label="Notes (optional)"
                    placeholder="Channel, ticket ref, etc."
                    value={dsarForm.notes}
                    onChange={(e) => setDsarForm((f) => ({ ...f, notes: e.target.value }))}
                  />
                  <div className="md:col-span-4 flex justify-end">
                    <Btn kind="save" size="sm" onClick={fileDsar} disabled={filing} loading={filing}>
                      File DSAR
                    </Btn>
                  </div>
                </div>
              )}

              {visibleDsars.length === 0 ? (
                <EmptyState
                  title={
                    filter === 'fail'
                      ? 'No DSARs are overdue'
                      : filter === 'warn'
                        ? 'No DSARs at risk'
                        : filter === 'open'
                          ? 'No open DSARs'
                          : 'No DSARs filed yet'
                  }
                />
              ) : (
                <ResponsiveTable>
                  <table className="w-full text-xs" data-dav-anchor="compliance:verify">
                    <thead className="text-fg-secondary text-3xs font-semibold">
                      <tr className="border-b border-edge-subtle">
                        <th className="py-1.5 text-left">Type</th>
                        <th className="text-left">Subject</th>
                        <th className="text-left">Project</th>
                        <th className="text-left">Status</th>
                        <th className="text-left">Filed</th>
                        <th className="text-left">Age</th>
                        <th className="text-left">Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {visibleDsars.map((d) => {
                        const age = daysSince(d.created_at)
                        const open = dsarIsOpen(d)
                        const overdue = open && age >= GDPR_SLA_DAYS
                        const atRisk = open && age >= GDPR_SLA_DAYS - 9 && age < GDPR_SLA_DAYS
                        const ageClass = overdue
                          ? 'text-danger font-medium'
                          : atRisk
                            ? 'text-warn font-medium'
                            : 'opacity-70'
                        return (
                          <tr
                            key={d.id}
                            className="border-b border-edge-subtle/40 align-top"
                            title={
                              d.rejection_reason
                                ? `Rejected: ${d.rejection_reason}`
                                : d.evidence_url
                                  ? `Evidence: ${d.evidence_url}`
                                  : undefined
                            }
                          >
                            <td className="py-1.5 capitalize">{d.request_type}</td>
                            <td>
                              <div className="flex flex-col gap-0.5">
                                <span>{d.subject_email ?? 'No email (from the app)'}</span>
                                {d.subject_id && (
                                  <code className="text-3xs opacity-60 font-mono truncate max-w-56">
                                    {d.subject_id}
                                  </code>
                                )}
                              </div>
                            </td>
                            <td className="opacity-80">
                              {projectNameById.get(d.project_id) ?? (
                                <code className="text-2xs opacity-60">{d.project_id.slice(0, 8)}</code>
                              )}
                            </td>
                            <td>
                              <Badge
                                className={`inline-flex rounded px-2 py-0.5 text-3xs font-semibold ${dsarStatusChipTone(d.status)}`}
                              >
                                {d.status === 'waiting_legal_hold' ? 'waiting: legal hold' : d.status.replace('_', ' ')}
                              </Badge>
                              {!!d.traces_pending && (
                                <span className="mt-0.5 block text-2xs text-warn">
                                  erased; {d.traces_pending} AI {d.traces_pending === 1 ? 'trace' : 'traces'} waiting
                                </span>
                              )}
                              {scheduledErasures.includes(d) && (
                                <span className="mt-0.5 block text-2xs text-warn">runs from {consoleDate(d.erase_after!)}</span>
                              )}
                            </td>
                            <td className="opacity-70">{consoleDate(d.created_at, { time: true })}</td>
                            <td className={ageClass}>
                              {age}d
                              {overdue && <span className="ml-1 text-3xs">overdue</span>}
                              {atRisk && <span className="ml-1 text-3xs">at risk</span>}
                            </td>
                            <td>
                              {open ? (
                                <div className="flex flex-wrap gap-1">
                                  {d.status === 'waiting_legal_hold' && (
                                    <Btn kind="open" size="sm" variant="ghost" onClick={() => setHoldReplyFor(d)}>
                                      Reply to this person
                                    </Btn>
                                  )}
                                  {d.status === 'pending' && (
                                    <Btn kind="save"
                                      size="sm"
                                      variant="success"
                                      onClick={() => setDsarStatus(d.id, 'in_progress')}
                                    >
                                      Start triage
                                    </Btn>
                                  )}
                                  {!d.traces_pending && (
                                    <Btn kind="save"
                                      size="sm"
                                      variant="success"
                                      onClick={() => setDsarStatus(d.id, 'completed')}
                                    >
                                      Complete
                                    </Btn>
                                  )}
                                  {d.subject_id && (
                                    <Btn kind="bring" glyph="download"
                                      size="sm"
                                      variant="ghost"
                                      disabled={exportingId === d.id}
                                      onClick={() => exportDsar(d)}
                                    >
                                      {exportingId === d.id ? 'Exporting…' : 'Export data'}
                                    </Btn>
                                  )}
                                  {d.subject_id && d.request_type === 'deletion' && (
                                    <Btn kind="destructive" size="sm" variant="danger" onClick={() => setErasingDsar(d)}>
                                      Erase data…
                                    </Btn>
                                  )}
                                  <Btn kind="destructive" glyph="stop" size="sm" variant="danger" onClick={() => setRejectingDsar(d)}>
                                    Reject…
                                  </Btn>
                                </div>
                              ) : d.rejection_reason ? (
                                <span className="text-2xs opacity-70 italic line-clamp-2 max-w-72">
                                  {d.rejection_reason}
                                </span>
                              ) : d.evidence_url ? (
                                <a
                                  href={d.evidence_url}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="text-info underline text-2xs"
                                >
                                  Evidence ↗
                                </a>
                              ) : (
                                <span className="opacity-40">—</span>
                              )}
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </ResponsiveTable>
              )}
            </Card>
          )}
        </>
      )}

      {/* Evidence payload modal — auditors usually need the raw JSON to
          verify a finding. The truncated 120-char preview in the table is
          a navigation cue; this modal is the source of truth. */}
      <Modal
        open={payloadModalEvidence !== null}
        onClose={() => setPayloadModalEvidence(null)}
        title={
          payloadModalEvidence
            ? `${payloadModalEvidence.control} · ${payloadModalEvidence.control_label}`
            : 'Evidence payload'
        }
        size="lg"
        headerAction={
          payloadModalEvidence && (
            <Badge tone={runStatusTone(payloadModalEvidence.status)}>
              {payloadModalEvidence.status.toUpperCase()}
            </Badge>
          )
        }
        footer={
          payloadModalEvidence && (
            <div className="flex items-center justify-between gap-2 text-2xs opacity-70">
              <span>
                Project:{' '}
                {projectNameById.get(payloadModalEvidence.project_id) ?? payloadModalEvidence.project_id}
              </span>
              <span>{consoleDate(payloadModalEvidence.generated_at, { time: true })}</span>
            </div>
          )
        }
      >
        {payloadModalEvidence && (
          <pre className="mushi-code-block mushi-code-body text-2xs leading-snug whitespace-pre-wrap break-words border border-code-surface-border rounded-sm p-3 font-mono">
{JSON.stringify(payloadModalEvidence.payload, null, 2)}
          </pre>
        )}
      </Modal>

      {/* DSAR rejection prompt. We intentionally make rejection_reason
          required at the UI layer because the SOC 2 privacy criteria (P5.1
          access, P4.3 erasure) expect every closed DSAR to have a documented
          disposition — leaving it null silently
          would later trip the auditor's WARN heuristic. */}
      {retentionConfirm && (
        <ConfirmDialog confirmKind="destructive"
          title={`Shorten ${RETENTION_FIELD_LABELS[retentionConfirm.field].toLowerCase()} retention?`}
          body={describeRetentionChange(
            retentionConfirm.field,
            retentionConfirm.policy[retentionConfirm.field],
            retentionConfirm.next,
            projectNameById.get(retentionConfirm.policy.project_id) ?? 'this project',
            retentionConfirm.policy.legal_hold,
          )}
          confirmLabel={`Keep ${retentionConfirm.next} days`}
          tone="danger"
          loading={policyBusy}
          onConfirm={async () => {
            const { policy, field, next } = retentionConfirm
            await updatePolicy(policy.project_id, { [field]: next })
            setRetentionConfirm(null)
          }}
          onCancel={() => {
            if (policyBusy) return
            setRetentionConfirm(null)
            setRetentionRevision((n) => n + 1)
          }}
        />
      )}

      {newPolicyTarget && (
        <ConfirmDialog confirmKind="save"
          title={`Create a retention policy for ${newPolicyTarget.name}?`}
          body={describeNewPolicy(newPolicyTarget.name, effectiveWindowById.get(newPolicyTarget.id) ?? 0)}
          confirmLabel="Create policy"
          tone="danger"
          loading={policyBusy}
          onConfirm={() => {
            startPolicy(newPolicyTarget, false)
            setNewPolicyTarget(null)
          }}
          onCancel={() => (policyBusy ? undefined : setNewPolicyTarget(null))}
        />
      )}

      {liftHoldTarget && (
        <ConfirmDialog confirmKind="destructive"
          title={`Lift the legal hold on ${projectNameById.get(liftHoldTarget.project_id) ?? 'this project'}?`}
          body={`Deletion resumes at the next nightly sweep: reports older than ${liftHoldTarget.reports_retention_days} days and audit log entries older than ${liftHoldTarget.audit_retention_days} days will be permanently deleted. Erasure requests that wait for this hold run 7 days after Mushi Mushi emails the owner that it ended, unless the app is placed on hold again. Only lift the hold once the matter it protects is closed.`}
          confirmLabel="Lift legal hold"
          tone="danger"
          loading={policyBusy}
          onConfirm={async () => {
            await updatePolicy(liftHoldTarget.project_id, { legal_hold: false }, 'Legal hold lifted')
            setLiftHoldTarget(null)
          }}
          onCancel={() => (policyBusy ? undefined : setLiftHoldTarget(null))}
        />
      )}

      {placeHoldTarget && (
        <PlaceHoldDialog
          projectName={placeHoldTarget.name}
          busy={policyBusy}
          extend={placeHoldTarget.extend}
          onConfirm={async ({ reason, reviewAt }) => {
            const ok = await updatePolicy(
              placeHoldTarget.projectId,
              placeHoldTarget.extend
                ? { legal_hold_review_at: reviewAt }
                : { ...placeHoldTarget.seed, legal_hold: true, legal_hold_reason: reason, legal_hold_review_at: reviewAt },
              placeHoldTarget.extend ? 'Review date saved. The hold stays on.' : `${placeHoldTarget.name} is on legal hold`,
            )
            if (ok) setPlaceHoldTarget(null)
          }}
          onCancel={() => (policyBusy ? undefined : setPlaceHoldTarget(null))}
        />
      )}

      {holdReplyFor && (
        <HoldReplyDialog
          appName={projectNameById.get(holdReplyFor.project_id) ?? 'our app'}
          onClose={() => setHoldReplyFor(null)}
        />
      )}

      {eraseDespiteHold && (
        <PromptDialog
          title="This app is on legal hold"
          body={`Nothing was erased: the request now waits for the hold to end. To erase user ID ${eraseDespiteHold.dsar.subject_id} anyway, say why. The reason goes into the audit log, and this cannot be undone.`}
          label="Why erase despite the hold?"
          confirmLabel="Erase anyway"
          loading={erasingBusy}
          validate={(v) => (v.trim().length >= 10 ? null : 'Give a reason of at least 10 characters')}
          onConfirm={async (reason) => {
            setErasingBusy(true)
            const res = await apiFetch<{ message?: string }>(`/v1/admin/compliance/dsars/${eraseDespiteHold.dsar.id}/erase`, {
              method: 'POST',
              body: JSON.stringify({ confirm: eraseDespiteHold.typed, erase_despite_hold_reason: reason.trim() }),
            })
            setErasingBusy(false)
            if (!res.ok) {
              const e = describeApiError(res.error, "Could not erase this person's data")
              toast.error(e.title, e.hint)
              return
            }
            setEraseDespiteHold(null)
            tellErased(res.data?.message, 'Erased despite the legal hold. The audit log has your reason.')
            dsarsQuery.reload()
            reloadStats()
          }}
          onCancel={() => (erasingBusy ? undefined : setEraseDespiteHold(null))}
        />
      )}

      {erasingDsar && (
        <PromptDialog confirmKind="destructive"
          title="Erase this person's data"
          body={`Deletes every report, comment, screenshot, voice note, session and model-call trace this project holds for user ID ${erasingDsar.subject_id}. This cannot be undone. The audit log records it first.`}
          label="Type the user ID to confirm"
          placeholder={erasingDsar.subject_id ?? ''}
          confirmLabel="Erase data"
          loading={erasingBusy}
          validate={(v) =>
            v.trim() === erasingDsar.subject_id ? null : 'Type the user ID exactly as shown'
          }
          onConfirm={(v) => confirmErase(v.trim())}
          onCancel={() => (erasingBusy ? undefined : setErasingDsar(null))}
        />
      )}

      {rejectingDsar && (
        <PromptDialog confirmKind="destructive"
          title="Reject DSAR"
          body={`Recording a rejection reason for ${rejectingDsar.subject_email}. This is written to the audit log under compliance.dsar.updated.`}
          label="Rejection reason"
          placeholder="e.g. Subject not found in our records; identity could not be verified."
          confirmLabel="Reject DSAR"
          loading={rejectingBusy}
          validate={(v) => (v.length < 4 ? 'Reason must be at least 4 characters' : null)}
          onConfirm={confirmRejection}
          onCancel={() => (rejectingBusy ? undefined : setRejectingDsar(null))}
        />
      )}
    </div>
  )
}

function RetentionInput({
  label,
  value,
  onChange,
  helpId,
  revision = 0,
  readOnly = false,
}: {
  label: string
  value: number
  onChange: (v: number) => void
  helpId?: string
  /** Changes when the parent rejects or cancels an edit, to restore `value`. */
  revision?: number
  readOnly?: boolean
}) {
  const [draft, setDraft] = useState(String(value))
  const inputRef = useRef<HTMLInputElement>(null)

  // Sync draft when the canonical server value changes (e.g. after a save round-trip
  // clamps the value, or another admin edits it). Skip while focused so we never
  // wipe out what the user is mid-typing.
  useEffect(() => {
    if (document.activeElement === inputRef.current) return
    setDraft(String(value))
  }, [value, revision])

  return (
    <label className="flex flex-col gap-1 text-2xs">
      <span className="opacity-60 uppercase tracking-wider inline-flex items-center gap-1">
        <span>{label} (days)</span>
        {helpId && <ConfigHelp helpId={helpId} />}
      </span>
      <input
        ref={inputRef}
        type="number"
        min={1}
        readOnly={readOnly}
        title={readOnly ? OWNER_ADMIN_ONLY : undefined}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => {
          if (readOnly) return
          const n = parseInt(draft, 10)
          if (Number.isFinite(n) && n > 0 && n !== value) onChange(n)
          else setDraft(String(value))
        }}
        className="bg-surface-raised border border-edge-subtle rounded-sm px-2 py-1 text-xs"
      />
    </label>
  )
}
