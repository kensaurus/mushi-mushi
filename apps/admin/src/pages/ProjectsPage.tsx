/**
 * FILE: apps/admin/src/pages/ProjectsPage.tsx
 * PURPOSE: List, create, and operate on every project the user owns. Includes
 *          per-project stats, member chips, deep links into project-scoped
 *          surfaces (settings, reports, integrations), and a "send test
 *          report" action so admins can verify the pipeline end-to-end without
 *          copy-pasting an API key.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { PAGE_CONTENT_STACK } from '../lib/pageLayout'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { apiFetch } from '../lib/supabase'
import { useSendTestReport } from '../lib/useSendTestReport'
import { usePageData } from '../lib/usePageData'
import type { PipelineData } from '../lib/pipeline'
import { stuckByProject } from '../lib/pipelineSignals'
import { stuckViewHref } from '../lib/stuckView'
import { usePublishPageContext } from '../lib/pageContext'
import { tabbedPageTitle } from '../lib/pageTitle'
import { usePageCopy } from '../lib/copy'
import { useRealtimeReload } from '../lib/realtime'
import { useFocusRefresh } from '../lib/useFocusRefresh'
import { pluralizeWithCount } from '../lib/format'
import {
  Btn,
  Badge,
  SegmentedControl,
  FreshnessPill,
  InfoHint,
  RecommendedAction,
} from '../components/ui'
import { TableSkeleton } from '../components/skeletons/TableSkeleton'
import { useToast } from '../lib/toast'
import { describeActionError } from '../lib/actionError'
import { canCreateProject, viewerRoleHint } from '../lib/orgPermissions'
import { useCreateProject } from '../lib/useCreateProject'
import { useUpdateProject } from '../lib/useUpdateProject'
import { useActiveProjectId } from '../components/ProjectSwitcher'
import { useActiveOrgId, type OrganizationSummary } from '../components/OrgSwitcher'
import { RevokeKeyReasonField, revokeKeyInit } from '../components/projects/RevokeKeyReason'
import { type CreatedProjectInfo } from '../components/ProjectCreatedSuccessPanel'
import { CliSetupGuide } from '../components/CliSetupGuide'
import { ProjectsStatusBanner } from '../components/projects/ProjectsStatusBanner'
import { ProjectsHubGuide } from '../components/projects/ProjectsHubGuide'
import { ReadOnlyLine } from '../components/ReadOnlyLine'
import { ProjectsSetupReadout } from '../components/projects/ProjectsSetupReadout'
import { ProjectsSnapshotStrip } from '../components/projects/ProjectsSnapshotStrip'
import { ProjectsCreatePanel } from '../components/projects/ProjectsCreatePanel'
import { ProjectsListPanel } from '../components/projects/ProjectsListPanel'
import {
  EMPTY_PROJECTS_STATS,
  type ProjectsStats,
  type ProjectsTabId,
} from '../components/projects/types'
import {
  projectKeyCounts,
  type Project,
  type ScopePresetId,
  type OrgRole,
  SCOPE_PRESETS,
  isScopePresetId,
} from '../components/projects/project-models'
import {
  ACTIVE_PROJECT_QUERY_PARAM,
  clearActiveProject,
  getActiveProjectIdSnapshot,
  setActiveProjectIdSnapshot,
} from '../lib/activeProject'
import { PageHeaderBar } from '../components/PageHeaderBar'
import { usePhone } from '../lib/phone'
import { PagePosture, POSTURE_PRIORITY } from '../components/PagePosture'
import { shouldHideGuideWhenBannerActive } from '../lib/pagePostureHelpers'
import { ConfirmDialog } from '../components/ConfirmDialog'
import { DangerConfirm } from '../components/DangerConfirm'
import { PublicDemoDeleteNotice } from '../components/projects/PublicDemoDeleteNotice'
import { isPublicDemo } from '../lib/publicDemo'
import { ProjectNextStepsPanel } from '../components/projects/ProjectNextStepsPanel'
import { rankProjectNeeds, stuckAppsSummary } from '../components/projects/projectNextSteps'
import { StatusBannerShell } from '../components/StatusBannerShell'
import { CHIP_TONE } from '../lib/chipTone'
import { PageLoadError } from '../components/PageLoadError'
import { useScrollToHash } from '../lib/useScrollToHash'
import { missingAppsAreNew, projectsHeaderStatus } from '../lib/newApps'
import { PROJECTS_HELP_HOW_TO_USE, projectsAllClearCopy } from '../components/projects/ingestClaim'
import { newKeyLabel } from '../lib/keyLabel'
import { PROJECTS_TABS as TABS } from '../lib/pageTabs'

const UNDO_WINDOW_MS = 8000
/** The banner at the top asks for set-up with the page's one filled button; "stuck" then takes the quiet one (ADR 0163). */
function setupHasTheButton(stats: ProjectsStats): boolean {
  if (stats.topPriority === 'sdk_missing') return true
  const missing = stats.sdkMissingProjects ?? []
  return (stats.topPriority === 'never_ingested' || stats.topPriority === 'no_sdk_heartbeat') && missingAppsAreNew(missing, stats.sdkMissingCount ?? missing.length)
}

function resolveProjectsTab(value: string | null): ProjectsTabId {
  if (value === 'list' || value === 'create') return value
  return 'overview'
}

export function ProjectsPage() {
  const toast = useToast()
  const navigate = useNavigate()
  const postTestReport = useSendTestReport()
  const copy = usePageCopy('/projects')
  const [searchParams, setSearchParams] = useSearchParams()
  const phone = usePhone()
  const activeProjectId = useActiveProjectId()

  const tabParam = searchParams.get('tab')
  const activeTab: ProjectsTabId = resolveProjectsTab(tabParam)
  const activeMeta = TABS.find((t) => t.id === activeTab) ?? TABS[0]

  const setTab = useCallback(
    (tab: ProjectsTabId) => {
      const next = new URLSearchParams(searchParams)
      if (tab === 'overview') next.delete('tab')
      else next.set('tab', tab)
      setSearchParams(next, { replace: true, preventScrollReset: true })
    },
    [searchParams, setSearchParams],
  )

  const [newName, setNewName] = useState('')
  const [busyProject, setBusyProject] = useState<string | null>(null)
  const [revealedKeys, setRevealedKeys] = useState<
    Record<string, { key: string; scopes: string[] }>
  >({})
  /* SDK configurator open/closed state per project. The default is "open iff
     this row is the project we're currently viewing", but the user can
     manually toggle a row open or closed and that override should stick
     until they Switch to a different project (at which point the override
     map clears so the new active row auto-opens and the previously-active
     row auto-collapses). Tracking overrides explicitly — instead of letting
     <details> own its own state — is what lets us collapse the prior row
     on Switch without fighting the user's manual toggles in steady state. */
  const [sdkOpenOverride, setSdkOpenOverride] = useState<Record<string, boolean>>({})
  useEffect(() => {
    setSdkOpenOverride({})
  }, [activeProjectId])
  // Per-project preset selection so multiple keys can be minted without
  // losing the user's last choice on rerender.
  const [keyScopePreset, setKeyScopePreset] = useState<Record<string, ScopePresetId>>({})
  // Deep link (Settings → Report by voice → "Mint a voice:write key"):
  // `?keyScope=voice` preselects that preset on every row until the user
  // picks another one for a specific project.
  const keyScopeParam = searchParams.get('keyScope')
  const defaultKeyScopePreset: ScopePresetId = isScopePresetId(keyScopeParam) ? keyScopeParam : 'sdk'

  // Delete-project flow (type-the-slug to confirm). `pendingDelete` holds the
  // project the user is currently confirming. The actual DELETE call lives
  // in `scheduleDeleteProject` and is deferred behind a `UNDO_WINDOW_MS`
  // toast — see the soft-delete state below.
  const [pendingDelete, setPendingDelete] = useState<Project | null>(null)

  // Inline rename state. Only one project can be in rename mode at a time —
  // a single id avoids an N-key map and keeps the affordance visually
  // singular (the user's mental model is "I'm editing this one"). Draft is
  // co-located so cancel restores the previous server name without an
  // extra round-trip.
  const [renamingId, setRenamingId] = useState<string | null>(null)
  const [renameDraft, setRenameDraft] = useState('')

  // Soft-delete state for project delete. After the type-the-slug confirm,
  // the actual DELETE call is deferred for `UNDO_WINDOW_MS` so the user
  // gets one last "wait, no" toast they can cancel from. The Set drives
  // optimistic row hiding; the Map keeps each scheduled timer addressable
  // by id so concurrent deletes don't race.
  //
  // Each entry carries the timer AND the work it would have done, so the
  // unmount cleanup can *commit* a confirmed mutation rather than silently
  // drop it. Holding only the timeout handle (as this used to) meant
  // navigating away inside the 8 s window abandoned the request while the
  // toast had already reported success in the past tense — a revoked key
  // stayed live and a deleted project came back.
  type PendingMutation = { timer: ReturnType<typeof setTimeout>; flush: () => Promise<void> }
  const [pendingDeleteIds, setPendingDeleteIds] = useState<Set<string>>(new Set())
  const deleteTimers = useRef<Map<string, PendingMutation>>(new Map())
  // Same shape for key-revoke. Indexed by `${projectId}:${keyId}` so a user
  // can revoke a key in one project while another project's revoke is
  // still in its undo window without the two interfering.
  const [pendingRevokeIds, setPendingRevokeIds] = useState<Set<string>>(new Set())
  const revokeTimers = useRef<Map<string, PendingMutation>>(new Map())
  // False after unmount: the flushed request must still complete, but its
  // setState/reload follow-ups must not run against a dead tree.
  const mountedRef = useRef(true)

  // Key-revoke confirm (themed replacement for the old window.confirm()).
  // `pendingRevoke` holds {projectId, keyId, prefix} of the key being
  // confirmed for revocation. Kept lightweight on purpose — keys are easy
  // to re-mint, so this is a single "Are you sure?" not a type-to-confirm.
  // The actual DELETE is deferred behind an undo toast — see
  // `scheduleRevokeKey` below.
  const [pendingRevoke, setPendingRevoke] = useState<
    | { projectId: string; keyId: string; keyPrefix: string }
    | null
  >(null)
  // The Revoke dialog's optional "Why?", kept in the audit row (RevokeKeyReason.tsx).
  const [revokeReason, setRevokeReason] = useState('')

  const { data, loading, error, reload, lastFetchedAt, isValidating } = usePageData<{ projects: Project[]; admin_host: string | null }>(
    '/v1/admin/projects',
    { scope: 'enumeration' },
  )
  const { data: statsData, reload: reloadStats, lastFetchedAt: statsFetchedAt, isValidating: statsValidating } = usePageData<ProjectsStats>(
    '/v1/admin/projects/stats',
    { scope: 'enumeration' },
  )
  // Each app's stuck count is its share of Fix progress's Stuck (one rule, r8 #3: this table read the
  // server's PDCA bottleneck instead, mushi-mushi 5 beside Home's 12). One page read, Overview only.
  const pipeline = usePageData<PipelineData>(activeTab === 'overview' ? '/v1/admin/pipeline' : null, { scope: 'enumeration' })
  const stuckBy = useMemo(() => (pipeline.data ? stuckByProject(pipeline.data.stages) : null), [pipeline.data])
  // Deep links such as the MCP banner's #mint-key-<id> land once the list is in.
  useScrollToHash(!loading)
  const activeOrgId = useActiveOrgId()
  const { data: orgData, loading: orgLoading } = usePageData<{ organizations: OrganizationSummary[] }>('/v1/org', {
    scope: 'none',
  })
  const activeOrg = orgData?.organizations?.find((o) => o.id === activeOrgId) ?? null
  const activeTeamName = activeOrg?.name ?? null
  const activeOrgRole = activeOrg?.role ?? null
  // True only after the org request has completed — used to distinguish
  // "data not yet arrived" (null role = maybe owner) from "data arrived,
  // no writable role" (definitely blocked).
  const orgDataLoaded = !orgLoading && orgData !== undefined
  const stats = { ...EMPTY_PROJECTS_STATS, ...statsData }
  // Until /projects/stats answers, its zeros are not facts: no "EMPTY" badge, no "No apps in this
  // workspace yet" over a list of ten apps, no row of 0s (seen 2026-12-04 while the API was slow).
  const statsReady = statsData != null
  const fetchedAt = statsFetchedAt ?? lastFetchedAt
  const validating = isValidating || statsValidating

  const reloadAll = useCallback(() => {
    reload()
    reloadStats()
  }, [reload, reloadStats])

  // Apps and their keys only (MB-089): a report in any app used to reload this page and its stats
  // (~25 queries) within half a second. Report counts refresh on focus and every minute instead.
  useRealtimeReload(['projects', 'project_api_keys'], reloadAll, { debounceMs: 5000, maxWaitMs: 15_000 })
  useFocusRefresh(reloadStats, { intervalMs: 60_000 })
  // Hide rows that the user is currently undoing — they're already
  // pretending to be deleted from the user's POV. If the timer fires and
  // the DELETE succeeds, the next reload drops them for real; if the user
  // hits Undo, `cancelScheduledDelete` restores them.
  const projects = useMemo(
    () => (data?.projects ?? []).filter((p) => !pendingDeleteIds.has(p.id)),
    [data, pendingDeleteIds],
  )
  const selectedProject = useMemo(
    () => projects.find((p) => p.id === activeProjectId) ?? projects[0] ?? null,
    [projects, activeProjectId],
  )
  // Captured once per response and threaded into every SdkHealthSummary so
  // each card can compare the SDK's last-seen endpoint against the host
  // THIS admin reads from. Mismatch = silent backend split = the bug class
  // we're surfacing here.
  const adminHost = data?.admin_host ?? null
  // The same rows as the overview table, so the banner and the table agree.
  const stuck = useMemo(() => stuckAppsSummary(rankProjectNeeds(projects, stuckBy)), [projects, stuckBy])

  usePublishPageContext({
    route: '/projects',
    title: tabbedPageTitle('Manage apps', activeMeta.label, activeMeta.id === TABS[0].id),
    filters: { tab: activeTab, active_project_id: activeProjectId ?? undefined },
    criticalCount:
      stats.topPriority === 'healthy'
        ? 0
        : stats.topPriority === 'partial_ingest'
          ? stats.neverIngestedCount
          : 1,
  })

  const canManageProjects = canCreateProject(activeOrgRole)
  const roleHint = viewerRoleHint(activeOrgRole)

  const tabOptions = useMemo(
    () => [
      { id: 'overview' as const, label: 'Overview' },
      { id: 'list' as const, label: 'Your apps', count: stats.projectCount || undefined },
      // Always show the tab — hiding it when org data hasn't loaded yet
      // causes a silent "click does nothing" race during the first render.
      // Role-based access is enforced at the button level with a clear hint.
      { id: 'create' as const, label: 'New app' },
    ],
    [stats.projectCount],
  )

  const [createdProject, setCreatedProject] = useState<CreatedProjectInfo | null>(null)

  const { create: createProjectRaw, creating, error: createError, clearError: clearCreateError } =
    useCreateProject({
    onCreated: (project) => {
      setNewName('')
      setCreatedProject(project)
      reloadAll()
      setTab('create')
    },
  })

  const { update: updateProject, updating: renamingProject } = useUpdateProject({
    onUpdated: () => {
      setRenamingId(null)
      setRenameDraft('')
      reload()
    },
  })

  async function createProject() {
    await createProjectRaw(newName)
  }

  function startRename(project: Project) {
    setRenamingId(project.id)
    setRenameDraft(project.name)
  }

  function cancelRename() {
    if (renamingProject) return
    setRenamingId(null)
    setRenameDraft('')
  }

  async function submitRename(projectId: string) {
    const next = renameDraft.trim()
    if (!next || next === projects.find((p) => p.id === projectId)?.name) {
      cancelRename()
      return
    }
    await updateProject(projectId, next)
  }

  async function generateKey(projectId: string) {
    const presetId = keyScopePreset[projectId] ?? defaultKeyScopePreset
    const preset = SCOPE_PRESETS.find((p) => p.id === presetId) ?? SCOPE_PRESETS[0]
    setBusyProject(projectId)
    try {
      const res = await apiFetch<{ key: string; prefix: string; scopes: string[] }>(
        `/v1/admin/projects/${projectId}/keys`,
        {
          method: 'POST',
          // An app key is named "set-up, 1 Dec", not "default" (R16); editor keys keep "mcp-…".
          body: JSON.stringify(preset.scopes.some((s) => s.startsWith('mcp:')) ? { scopes: preset.scopes } : { scopes: preset.scopes, label: newKeyLabel() }),
        },
      )
      if (!res.ok) throw new Error(res.error?.message ?? 'Failed to generate key')
      const key = res.data?.key
      const scopes = res.data?.scopes ?? preset.scopes
      if (key) {
        setRevealedKeys((prev) => ({ ...prev, [projectId]: { key, scopes } }))
        try {
          await navigator.clipboard.writeText(key)
          toast.success(
            `${preset.label} key copied to clipboard`,
            'It will not be shown again — store it in your secrets manager.',
          )
        } catch {
          toast.success(
            `${preset.label} key generated`,
            'Copy it now — it will not be shown again.',
          )
        }
      }
      reload()
    } catch (err) {
      toast.error('Failed to generate key', err instanceof Error ? err.message : String(err))
    } finally {
      setBusyProject(null)
    }
  }

  // COMMIT, don't cancel, when the page unmounts.
  //
  // This used to clearTimeout() every pending timer, which silently threw
  // away a mutation the user had already confirmed (and that the toast had
  // already reported as done). Navigating away is not a retraction — Undo
  // in the toast is the only retraction — so each pending entry is flushed
  // instead. `mountedRef` stops the flushed request's UI follow-ups from
  // touching an unmounted tree; the network call itself still completes.
  //
  // Not covered here: a hard refresh or tab close, where the JS context
  // dies before fetch can finish. The durable fix for that is a server-side
  // grace period (soft-delete + restore) rather than a client timer.
  useEffect(() => {
    // Re-arm on every (re)mount. React 18 StrictMode runs effect → cleanup →
    // effect in dev, so without this the simulated unmount would leave
    // mountedRef false for the rest of the session and every later flush
    // would issue its DELETE but silently skip the row restore and reload.
    // The maps are empty at mount (only a user action fills them), so the
    // StrictMode cleanup itself flushes nothing.
    mountedRef.current = true
    const dTimers = deleteTimers.current
    const rTimers = revokeTimers.current
    return () => {
      mountedRef.current = false
      for (const entry of [...dTimers.values(), ...rTimers.values()]) {
        clearTimeout(entry.timer)
        void entry.flush()
      }
      dTimers.clear()
      rTimers.clear()
    }
  }, [])

  // Open the themed revoke modal. Kept as a thin wrapper so the row's
  // Revoke button doesn't need to know about modal state.
  function requestRevokeKey(projectId: string, keyId: string, keyPrefix: string) {
    setRevokeReason('')
    setPendingRevoke({ projectId, keyId, keyPrefix })
  }

  function cancelScheduledRevoke(projectId: string, keyId: string) {
    const composite = `${projectId}:${keyId}`
    const entry = revokeTimers.current.get(composite)
    if (entry) clearTimeout(entry.timer)
    revokeTimers.current.delete(composite)
    setPendingRevokeIds((prev) => {
      if (!prev.has(composite)) return prev
      const next = new Set(prev)
      next.delete(composite)
      return next
    })
  }

  function scheduleRevokeKey() {
    if (!pendingRevoke) return
    const { projectId, keyId, keyPrefix } = pendingRevoke
    const composite = `${projectId}:${keyId}`
    // Read now: the dialog's state is cleared before the DELETE goes out.
    const revokeInit = revokeKeyInit(revokeReason)

    // Optimistically hide the key. The toast becomes the user's only
    // affordance for the next 8 s.
    setPendingRevokeIds((prev) => new Set(prev).add(composite))
    setPendingRevoke(null)

    // The whole deferred body, hoisted so both the timer and the unmount
    // cleanup can run it. Guarded so it can only ever fire once.
    let settled = false
    const flush = async () => {
      if (settled) return
      settled = true
      revokeTimers.current.delete(composite)
      const res = await apiFetch(`/v1/admin/projects/${projectId}/keys/${keyId}`, revokeInit)
      if (!mountedRef.current) return
      if (!res.ok) {
        // Restore the row so the user can retry. Surface the server's
        // verbatim error since revoke failures are usually permission-
        // shaped ("only owners can revoke this kind of key").
        setPendingRevokeIds((prev) => {
          const next = new Set(prev)
          next.delete(composite)
          return next
        })
        toast.error('Could not revoke key', describeActionError(res.error, 'Try again in a moment.'))
        // Already revoked elsewhere: refresh so the list shows the truth.
        if (res.error?.code === 'KEY_NOT_FOUND') reload()
        return
      }
      setPendingRevokeIds((prev) => {
        const next = new Set(prev)
        next.delete(composite)
        return next
      })
      reload()
    }

    const timer = setTimeout(() => void flush(), UNDO_WINDOW_MS)
    revokeTimers.current.set(composite, { timer, flush })

    toast.push({
      tone: 'success',
      // Present tense: at this point the DELETE has not been sent yet.
      // Past tense here is what made the silent-drop bug invisible.
      title: 'Revoking API key',
      description: `${keyPrefix}… will stop working in a few seconds. Undo to keep it.`,
      duration: UNDO_WINDOW_MS,
      action: {
        label: 'Undo',
        onClick: () => cancelScheduledRevoke(projectId, keyId),
      },
    })
  }

  function cancelScheduledDelete(projectId: string) {
    const entry = deleteTimers.current.get(projectId)
    if (entry) clearTimeout(entry.timer)
    deleteTimers.current.delete(projectId)
    setPendingDeleteIds((prev) => {
      if (!prev.has(projectId)) return prev
      const next = new Set(prev)
      next.delete(projectId)
      return next
    })
  }

  // Project deletion with undo window. Backend mirrors authorization
  // (owner/admin only) and verifies confirm_slug, but we send it from the
  // FE too so an attacker who tampers with the modal can't delete a
  // different project than the one they actually typed. The DELETE call
  // itself is deferred so the user has a last-chance Undo even after
  // typing the slug — type-the-slug confirms intent, undo recovers from
  // the post-confirm "wait, no" reaction.
  function scheduleDeleteProject() {
    if (!pendingDelete) return
    const project = pendingDelete

    // Optimistically hide the row and clear the modal so the user can see
    // the toast's countdown without the danger UI lingering on screen.
    setPendingDeleteIds((prev) => new Set(prev).add(project.id))
    setPendingDelete(null)

    // If the just-marked-deleted project was the active one in the switcher,
    // clear it so subsequent navigations don't keep filtering by a dead id.
    // We do this eagerly (rather than waiting for the DELETE to land) so
    // the rest of the chrome reads as "no project selected" during the
    // undo window — otherwise the header pill would still claim to be
    // viewing a project the user just deleted.
    // clearActiveProject also fires the change event: a bare removeItem
    // never reaches same-tab subscribers (`storage` only fires cross-tab).
    if (getActiveProjectIdSnapshot() === project.id) clearActiveProject()
    const nextParams = new URLSearchParams(searchParams)
    if (nextParams.get(ACTIVE_PROJECT_QUERY_PARAM) === project.id) {
      nextParams.delete(ACTIVE_PROJECT_QUERY_PARAM)
      setSearchParams(nextParams, { replace: true })
    }

    // Hoisted so the unmount cleanup can commit this instead of dropping it.
    let settled = false
    const flush = async () => {
      if (settled) return
      settled = true
      deleteTimers.current.delete(project.id)
      const res = await apiFetch<{ id: string; slug: string; name: string }>(
        `/v1/admin/projects/${project.id}`,
        {
          method: 'DELETE',
          body: JSON.stringify({ confirm_slug: project.slug }),
        },
      )
      if (!mountedRef.current) return
      if (!res.ok) {
        // Restore the row so the user can retry. The active-project
        // localStorage clear is intentionally NOT undone — the user's
        // intent was to leave that project anyway, and switching context
        // back automatically would mask the failure.
        setPendingDeleteIds((prev) => {
          const next = new Set(prev)
          next.delete(project.id)
          return next
        })
        toast.error(
          `Failed to delete ${project.name}`,
          res.error?.message,
        )
        return
      }
      setPendingDeleteIds((prev) => {
        const next = new Set(prev)
        next.delete(project.id)
        return next
      })
      reload()
    }

    const timer = setTimeout(() => void flush(), UNDO_WINDOW_MS)
    deleteTimers.current.set(project.id, { timer, flush })

    toast.push({
      tone: 'success',
      // Present tense — the DELETE has not been sent yet.
      title: `Deleting ${project.name}`,
      description:
        'Reports, fixes, keys, and integrations will be removed in a few seconds. Undo to keep it.',
      duration: UNDO_WINDOW_MS,
      action: {
        label: 'Undo',
        onClick: () => cancelScheduledDelete(project.id),
      },
    })
  }

  async function sendTestReport(projectId: string) {
    setBusyProject(projectId)
    try {
      await postTestReport(projectId)
    } finally {
      setBusyProject(null)
    }
  }

  function setActive(projectId: string, name: string) {
    setActiveProjectIdSnapshot(projectId)
    const next = new URLSearchParams(searchParams)
    next.set(ACTIVE_PROJECT_QUERY_PARAM, projectId)
    setSearchParams(next, { replace: true })
    toast.success(`Now viewing ${name}`)
  }

  if (loading)
    return <TableSkeleton rows={4} columns={4} showFilters={false} label="Loading apps" />
  if (error) return <PageLoadError error={error} resource="projects" onRetry={reloadAll} />

  // A just-made app reads "Setting up", like the banner (lib/newApps.ts).
  const { label: headerBadge, tone: bannerSeverity } = projectsHeaderStatus(stats)

  return (
    <div className={PAGE_CONTENT_STACK} data-testid="mushi-page-projects">
      <PageHeaderBar
        title={copy?.title ?? 'Manage apps'}
        strip={phone ? <SegmentedControl appearance="tabs" scrollable value={activeTab} onChange={setTab} options={tabOptions} ariaLabel="Manage apps sections" size="sm" /> : undefined}
        description={
          copy?.description ??
          'What each app needs, its SDK version and keys.'
        }
        helpTitle={copy?.help?.title ?? 'About managing apps'}
        helpWhatIsIt={
          copy?.help?.whatIsIt ??
          'An app here is one app or environment. Everything in Mushi Mushi — bugs, fixes, reports, integrations — belongs to an app.'
        }
        helpUseCases={
          copy?.help?.useCases ?? [
            'Add your main app (takes 30 seconds)',
            "Add staging as a separate app so test bugs don't mix with real ones",
            'Generate an API key, send a test report, and confirm SDK heartbeat before production',
          ]
        }
        helpHowToUse={
          copy?.help?.howToUse ?? PROJECTS_HELP_HOW_TO_USE
        }
      >
        {/* All good: the strip's "With reports" count says it; the badge shows only a state to act on (round 3). */}
        {statsReady && bannerSeverity !== 'ok' && (
          <Badge
            className={
              bannerSeverity === 'warn'
                ? CHIP_TONE.warn
                : bannerSeverity === 'brand'
                  ? 'bg-chrome text-fg-secondary'
                  : bannerSeverity === 'info'
                    ? CHIP_TONE.info
                    : 'bg-surface-overlay text-fg-muted'
            }
          >
            {headerBadge}
          </Badge>
        )}
        <FreshnessPill at={fetchedAt} isValidating={validating} />
        <Btn kind="bring" glyph="refresh" variant="ghost" size="sm" onClick={reloadAll} loading={validating}>
          Refresh
        </Btn>
      </PageHeaderBar>

      <PagePosture
        slots={[
          {
            priority: POSTURE_PRIORITY.status,
            show: statsReady,
            children: (
              <ProjectsStatusBanner
                stats={stats}
                activeTeamName={activeTeamName}
                roleHint={roleHint}
                onTab={setTab}
                activeTab={activeTab}
                onRefresh={reloadAll}
                refreshing={validating}
              />
            ),
          },
          {
            priority: POSTURE_PRIORITY.heroOrSnapshot,
            show: statsReady,
            children: (
              // Flat figures, no "Viewing" tile: the header switcher names the app (2026-11-18).
              <ProjectsSnapshotStrip stats={stats} />
            ),
          },
          {
            priority: POSTURE_PRIORITY.guide,
            show:
              statsReady &&
              activeTab === 'overview' &&
              !shouldHideGuideWhenBannerActive(true, ['healthy'], stats.topPriority),
            children: <ProjectsHubGuide topPriority={stats.topPriority} stats={stats} />,
          },
        ]}
      />

      {phone ? null : <div className="flex flex-wrap items-center gap-2">
        <SegmentedControl appearance="tabs"
          value={activeTab}
          onChange={setTab}
          options={tabOptions}
          ariaLabel="Manage apps sections"
          size="sm"
        />
        {/* Behind ⓘ, not a line of its own on Overview (round 3). */}
        {activeTab === 'overview' && stats.projectCount > 0 && <InfoHint content="To rename or delete an app, or get its key, open Your apps." />}
      </div>}

      {activeTab === 'overview' && stats.activeProjectId ? (
        <ProjectsSetupReadout
          activeProjectId={stats.activeProjectId}
          activeProjectName={stats.activeProjectName}
          // The active project's own keys, matching the prefixes listed
          // beside them (stats.* are workspace-wide totals).
          activeKeyCount={
            selectedProject?.id === stats.activeProjectId
              ? projectKeyCounts(selectedProject.api_keys).active
              : null
          }
          staleKeyCount={
            selectedProject?.id === stats.activeProjectId
              ? projectKeyCounts(selectedProject.api_keys).neverSeen
              : null
          }
          activeProjectSdkConnected={stats.activeProjectSdkConnected}
          keyPrefixes={
            selectedProject?.id === stats.activeProjectId
              ? selectedProject.api_keys.filter((k) => k.is_active).map((k) => k.key_prefix)
              : []
          }
          fetchedAt={fetchedAt}
          validating={validating}
        />
      ) : null}

      {activeTab === 'overview' && (
        <div className="space-y-4">
          {/* About the app in the readout above: without one there is no "this app". */}
          {stats.activeProjectId && <ReadOnlyLine />}
          {/* Rename and delete live on the list: said behind the ⓘ beside the tabs (audit 2026-11-11, round 3). */}
          {stats.projectCount === 0 && <CliSetupGuide projectId={activeProjectId} />}
          {/* Ingest is fine, but stuck reports still need you: warn, never a green "all good"
              above a table of 129 stuck (2026-11-18 round 2). Advanced mode's hero says the rest. */}
          {stuck.apps > 0 && stuck.worst ? (
            <div data-testid="projects-stuck-banner">
            <StatusBannerShell
              tone="warn"
              title={`${stuck.apps} ${stuck.apps === 1 ? 'app has' : 'apps have'} stuck reports`}
              subtitle={`${stuck.worst.project.name} has the most (${stuck.worst.stuck}).`}
              action={
                <Btn kind="open" to={stuckViewHref(null)} size="sm" variant={setupHasTheButton(stats) ? 'ghost' : 'primary'} data-testid="projects-stuck-open-inbox">
                  See what is stuck
                </Btn>
              }
            />
            </div>
          ) : stats.topPriority === 'healthy' && stuckBy ? (
            <RecommendedAction
              tone="success"
              title={projectsAllClearCopy(stats).title}
              description={projectsAllClearCopy(stats).description}
              cta={{ label: 'Open Reports', to: '/reports' }}
            />
          ) : null}
          <ProjectNextStepsPanel projects={projects} stuckBy={stuckBy} />
        </div>
      )}

      {activeTab === 'create' ? (
        <ProjectsCreatePanel
          createdProject={createdProject}
          onDismissCreated={() => {
            setCreatedProject(null)
            setTab('list')
          }}
          orgDataLoaded={orgDataLoaded}
          canManageProjects={canManageProjects}
          activeOrgRole={activeOrgRole as OrgRole}
          teamName={(orgData?.organizations?.length ?? 0) > 1 ? activeTeamName : null}
          onNavigateTeam={() => navigate('/organization/members')}
          newName={newName}
          onNewNameChange={setNewName}
          creating={creating}
          createError={createError}
          onCreate={() => void createProject()}
          onRetryCreate={() => void createProjectRaw(newName)}
          onClearCreateError={clearCreateError}
        />
      ) : activeTab === 'list' ? (
        <ProjectsListPanel
          projects={projects}
          activeProjectId={activeProjectId}
          selectedProject={selectedProject}
          adminHost={adminHost}
          busyProject={busyProject}
          revealedKeys={revealedKeys}
          sdkOpenOverride={sdkOpenOverride}
          keyScopePreset={keyScopePreset}
          defaultKeyScopePreset={defaultKeyScopePreset}
          renamingId={renamingId}
          renameDraft={renameDraft}
          renamingProject={renamingProject}
          pendingRevokeIds={pendingRevokeIds}
          onGoToCreateTab={() => setTab('create')}
          onSelectProject={setActive}
          onStartRename={startRename}
          onCancelRename={cancelRename}
          onRenameDraftChange={setRenameDraft}
          onSubmitRename={submitRename}
          onSendTestReport={sendTestReport}
          onGenerateKey={generateKey}
          onKeyScopePresetChange={(projectId, preset) =>
            setKeyScopePreset((prev) => ({ ...prev, [projectId]: preset }))
          }
          onDismissRevealedKey={(projectId) =>
            setRevealedKeys((prev) => {
              const { [projectId]: _, ...rest } = prev
              return rest
            })
          }
          onSdkOpenOverrideChange={(projectId, open) =>
            setSdkOpenOverride((prev) => {
              if (open === true && !(projectId in prev)) return prev
              return { ...prev, [projectId]: open }
            })
          }
          onRequestDelete={setPendingDelete}
          onRequestRevokeKey={requestRevokeKey}
          onReload={reloadAll}
        />
      ) : null}

      {/* The public demo app's delete is refused by the server (409 PUBLIC_DEMO_PROJECT); say why up front (UW-14). */}
      {pendingDelete && isPublicDemo(pendingDelete) && (
        <PublicDemoDeleteNotice name={pendingDelete.name} onClose={() => setPendingDelete(null)} />
      )}
      {pendingDelete && !isPublicDemo(pendingDelete) && (
        <DangerConfirm
          open={true}
          title={`Delete ${pendingDelete.name}?`}
          body="This permanently removes the project and every piece of data attached to it. This cannot be undone."
          consequences={[
            `${pluralizeWithCount(pendingDelete.report_count, 'report')} (and every comment, attachment, and fix attempt on them)`,
            `${pluralizeWithCount(pendingDelete.api_keys.length, 'API key')} (active and revoked)`,
            `${pluralizeWithCount(pendingDelete.member_count, 'project member')} role mapping`,
            'All integrations, settings, repo links, and per-project billing rows',
          ]}
          requiredText={pendingDelete.slug}
          inputLabel={`To confirm, type the project slug "${pendingDelete.slug}" below`}
          confirmLabel={`Delete ${pendingDelete.name}`}
          onConfirm={scheduleDeleteProject}
          onCancel={() => setPendingDelete(null)}
        />
      )}

      {/* Themed key-revoke confirm. Replaces window.confirm() so the
          dialog matches the rest of the app and is reachable from
          Playwright (the native dialog isn't part of the page DOM). */}
      {pendingRevoke && (
        <ConfirmDialog confirmKind="destructive"
          title="Revoke this API key?"
          body={`The key starting with ${pendingRevoke.keyPrefix}… will stop working after a short undo window. Any client still using it will start getting 401s. You can mint a replacement from the Generate key button after revoking.`}
          confirmLabel="Revoke key"
          cancelLabel="Keep key"
          tone="danger"
          onConfirm={scheduleRevokeKey}
          onCancel={() => setPendingRevoke(null)}
        >
          <RevokeKeyReasonField value={revokeReason} onChange={setRevokeReason} />
        </ConfirmDialog>
      )}
    </div>
  )
}
