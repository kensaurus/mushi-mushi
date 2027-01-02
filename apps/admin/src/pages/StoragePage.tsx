/**
 * FILE: apps/admin/src/pages/StoragePage.tsx
 * PURPOSE: BYO Storage configuration. The previous version only rendered cards
 *          for projects that already had a `project_storage_settings` row,
 *          which left brand-new accounts staring at a dead empty state. We now
 *          fetch the user's owned projects and render a configurable card per
 *          project, pre-filled with the cluster defaults. Saving any field
 *          PUTs to /v1/admin/storage/:projectId which upserts the row so the
 *          first save creates the override automatically.
 */

import { canManageProject, canChangeProject, type Project } from '../components/projects/project-models'
import { ReadOnlyLine } from '../components/ReadOnlyLine'
import { useEntitlements } from '../lib/useEntitlements'
import { NoAppState } from '../components/NoAppState'
import { useCallback, useMemo, useState } from 'react'
import { PAGE_CONTENT_STACK } from '../lib/pageLayout'
import { useSearchParams } from 'react-router-dom'
import { apiFetch } from '../lib/supabase'
import { usePageData } from '../lib/usePageData'
import { usePageCopy } from '../lib/copy'
import { usePublishPageContext } from '../lib/pageContext'
import { useRealtimeReload } from '../lib/realtime'
import { useActiveProjectId } from '../components/ProjectSwitcher'
import { StorageSnapshotStrip } from '../components/storage/StorageSnapshotStrip'
import { StatusBannerShell } from '../components/StatusBannerShell'
import { PanelGroup } from '../components/ui/page-layout'
import { IconChevronRight } from '../components/icons'
import { EMPTY_STORAGE_STATS, type StorageStats } from '../components/storage/types'
import { Btn, Badge, ErrorAlert, Input, DetailRows, SecretInput, Section, SelectField } from '../components/ui'
import { NumbersUnread } from '../components/ui/numbers-unread'
import { StatusPill, type RunStatus } from '../components/signal/StatusMark'
import { relativeTime } from '../lib/setupGuideSteps'
import { currentHealth, isStaleCheck, plainStorageError, sortStorageCards, storageFieldsFor, storageProblems } from '../lib/storageView'
import { SettingDefaultActions } from '../components/settings/SettingDefaultActions'
import { describeApiFailure } from '../lib/humanizeApiError'
import { PageHeaderBar } from '../components/PageHeaderBar'
import { PageState } from '../components/PageState'
import { TableSkeleton } from '../components/skeletons/TableSkeleton'
import { useToast } from '../lib/toast'
import { PageLoadError } from '../components/PageLoadError'
import { consoleDate } from '../lib/format'
import { Sign } from '../components/signal/Sign'

type Provider = 'supabase' | 's3' | 'r2' | 'gcs' | 'minio'

interface HealthDebugStep {
  step: string
  ok: boolean
  ms: number
  detail?: string
}

interface StorageSetting {
  project_id: string
  provider: Provider
  bucket: string
  region: string | null
  endpoint: string | null
  path_prefix: string
  signed_url_ttl_secs: number
  use_signed_urls: boolean
  access_key_vault_ref: string | null
  secret_key_vault_ref: string | null
  service_account_vault_ref: string | null
  kms_key_id: string | null
  encryption_required: boolean
  health_status: 'unknown' | 'healthy' | 'degraded' | 'failing'
  last_health_check_at: string | null
  last_health_error: string | null
  last_health_debug: HealthDebugStep[] | null
}

interface OwnedProject {
  id: string
  name: string
  /** The caller's role in the app's team; null or absent for a guest. */
  organization_role: Project['organization_role']
  can_manage?: Project['can_manage']
}

interface StorageUsageRow {
  project_id: string
  object_count: number
  last_write_at: string | null
}

/** Bucket state as a drawn mark: unknown is hollow "Not checked", never a ✓. */
const HEALTH_STATUS: Record<StorageSetting['health_status'], { status: RunStatus; label: string }> = {
  // A bucket is a connection: ConnectionStatus' words (docs/DESIGN-SYSTEM.md).
  unknown: { status: 'idle', label: 'Not checked yet' },
  healthy: { status: 'passed', label: 'Working' },
  degraded: { status: 'waiting', label: 'Needs attention' },
  failing: { status: 'failed', label: 'Needs attention' },
}

/** What a row shows now. An old failure is checked, only long ago: "Not checked yet" stood beside "checked 228 days ago". */
function healthShown(status: StorageSetting['health_status'], checkedAt: string | null): { status: RunStatus; label: string } {
  const now = currentHealth(status, checkedAt)
  return now === 'unknown' && checkedAt ? { status: 'idle', label: 'Not checked lately' } : HEALTH_STATUS[now]
}

const PROVIDER_LABEL: Record<Provider, string> = {
  supabase: 'Supabase Storage',
  s3: 'AWS S3',
  r2: 'Cloudflare R2',
  gcs: 'Google Cloud Storage',
  minio: 'MinIO',
}

// New cards (no DB row yet) need a sensible baseline so the user can hit Save
// without filling every field. These match the cluster defaults.
function defaultsFor(projectId: string): StorageSetting {
  return {
    project_id: projectId,
    provider: 'supabase',
    bucket: 'mushi-public',
    region: null,
    endpoint: null,
    path_prefix: 'mushi-mushi/',
    signed_url_ttl_secs: 3600,
    use_signed_urls: true,
    access_key_vault_ref: null,
    secret_key_vault_ref: null,
    service_account_vault_ref: null,
    kms_key_id: null,
    encryption_required: false,
    health_status: 'unknown',
    last_health_check_at: null,
    last_health_error: null,
    last_health_debug: null,
  }
}

/**
 * Raw keys typed on the form. They are sent once on Save; the server stores
 * them in Vault and keeps only the name (the `*_vault_ref` columns).
 */
interface StorageSecretDraft {
  access_key?: string
  secret_key?: string
  service_account_json?: string
}

type StorageDraft = Partial<StorageSetting> & StorageSecretDraft

interface ValidationHint {
  field: string
  message: string
  blocking: boolean
}

function validateProvider(m: StorageSetting & StorageSecretDraft): ValidationHint[] {
  const hints: ValidationHint[] = []
  const p = m.provider
  // A key counts once it is saved (a ref exists) or typed on this form.
  const has = (ref: string | null, typed: string | undefined) => Boolean(ref) || Boolean(typed?.trim())

  if (p === 'minio' && !m.endpoint) {
    hints.push({ field: 'endpoint', message: 'MinIO requires an explicit endpoint URL.', blocking: true })
  }
  if (p === 'gcs' && !has(m.service_account_vault_ref, m.service_account_json)) {
    hints.push({ field: 'service_account_json', message: 'GCS needs the service-account key (JSON).', blocking: true })
  }
  if (['s3', 'r2', 'minio'].includes(p)) {
    if (!has(m.access_key_vault_ref, m.access_key)) {
      hints.push({ field: 'access_key', message: `${p.toUpperCase()} needs an access key ID.`, blocking: true })
    }
    if (!has(m.secret_key_vault_ref, m.secret_key)) {
      hints.push({ field: 'secret_key', message: `${p.toUpperCase()} needs a secret access key.`, blocking: true })
    }
  }
  if (p === 's3' && !m.region) {
    hints.push({ field: 'region', message: 'AWS S3 requires a region (e.g. us-east-1).', blocking: true })
  }
  if (p === 'r2' && m.region && m.region.toLowerCase() !== 'auto') {
    hints.push({ field: 'region', message: 'Cloudflare R2 ignores the region field — set it to "auto" or leave blank.', blocking: false })
  }
  return hints
}

/** Owners and admins of the app's team save its storage; unknown stays true and the server decides. */
function mayManageApp(p: OwnedProject): boolean {
  return (p.can_manage == null && !p.organization_role) || canManageProject(p)
}

/** The saved settings in words, for someone who may not change them. A key is only "Saved". */
function savedStorage(m: StorageSetting): Array<{ label: string; value: string }> {
  const fields = storageFieldsFor(m)
  return [
    { label: 'Provider', value: PROVIDER_LABEL[m.provider] },
    { label: 'Bucket', value: m.bucket },
    ...(fields.region ? [{ label: 'Region', value: m.region ?? 'Not set' }] : []),
    ...(fields.endpoint ? [{ label: 'Endpoint', value: m.endpoint ?? 'Not set' }] : []),
    { label: 'Path prefix', value: m.path_prefix || 'None' },
    { label: 'Signed links last', value: `${m.signed_url_ttl_secs} s` },
    ...(fields.accessKeys ? [{ label: 'Access keys', value: m.access_key_vault_ref && m.secret_key_vault_ref ? 'Saved' : 'Not set' }] : []),
    ...(fields.serviceAccount ? [{ label: 'Service-account key', value: m.service_account_vault_ref ? 'Saved' : 'Not set' }] : []),
    ...(fields.kms ? [{ label: 'KMS key', value: m.kms_key_id ?? 'None' }] : []),
    { label: 'Signed URLs', value: m.use_signed_urls ? 'On' : 'Off' },
    { label: 'Require encryption', value: m.encryption_required ? 'On' : 'Off' },
  ]
}

export function StoragePage() {
  const copy = usePageCopy('/storage')
  const activeProjectId = useActiveProjectId()
  const { canEditProject } = useEntitlements()
  const [searchParams, setSearchParams] = useSearchParams()

  const statsPath = activeProjectId ? '/v1/admin/storage/stats' : null
  const {
    data: statsData,
    loading: statsLoading,
    error: statsError,
    reload: reloadStats,
  } = usePageData<StorageStats>(statsPath)
  const stats = statsData ?? EMPTY_STORAGE_STATS

  const settingsQuery = usePageData<{ settings: StorageSetting[] }>(
    activeProjectId ? '/v1/admin/storage' : null,
  )
  const projectsQuery = usePageData<{ projects: OwnedProject[] }>(
    activeProjectId ? '/v1/admin/projects' : null,
  )
  const usageQuery = usePageData<{ usage: StorageUsageRow[] }>(
    activeProjectId ? '/v1/admin/storage/usage' : null,
  )
  const settings = settingsQuery.data?.settings ?? []
  const projects = projectsQuery.data?.projects ?? []
  const loading = settingsQuery.loading || projectsQuery.loading
  const error = settingsQuery.error ?? projectsQuery.error
  const reloadAll = useCallback(() => {
    reloadStats()
    settingsQuery.reload()
    projectsQuery.reload()
    usageQuery.reload()
  }, [reloadStats, settingsQuery, projectsQuery, usageQuery])

  useRealtimeReload(['project_storage_settings'], reloadAll, { projectId: activeProjectId })

  // Null until the counts are read: an app then shows no count, never "0".
  const usageByProject = useMemo(
    () => (usageQuery.data ? new Map(usageQuery.data.usage.map((u) => [u.project_id, u])) : null),
    [usageQuery.data],
  )

  // Drafts only carry fields the user has touched. We merge them on top of the
  // existing setting (or the defaults for un-configured projects) at render.
  const [drafts, setDrafts] = useState<Record<string, StorageDraft>>({})
  const [savingId, setSavingId] = useState<string | null>(null)
  const [checkingId, setCheckingId] = useState<string | null>(null)
  // Live debug steps from the most recent health probe (not yet persisted to DB)
  const [liveDebug, setLiveDebug] = useState<Record<string, HealthDebugStep[]>>({})
  // Which cards have their debug panel open
  const [debugOpen, setDebugOpen] = useState<Record<string, boolean>>({})
  // One app's form open at a time (`?app=` keeps it across reloads and links).
  const openAppId = searchParams.get('app')
  const setOpenApp = useCallback(
    (id: string | null) => {
      const next = new URLSearchParams(searchParams)
      if (id) next.set('app', id)
      else next.delete('app')
      // The tab of the two-tab page, in an old link.
      next.delete('tab')
      setSearchParams(next, { replace: true, preventScrollReset: true })
    },
    [searchParams, setSearchParams],
  )
  const toast = useToast()

  // Show one card per owned project. Projects with an existing row use their
  // saved values; the rest get a synthesised "default" row that the user can
  // edit and save (the PUT endpoint upserts so the first save creates the row).
  const cards: Array<{ setting: StorageSetting; existing: boolean }> = useMemo(() => {
    const byId = new Map(settings.map((s) => [s.project_id, s]))
    return projects.map((p) => {
      const existing = byId.get(p.id)
      return existing
        ? { setting: existing, existing: true }
        : { setting: defaultsFor(p.id), existing: false }
    })
  }, [settings, projects])

  const mayFix = (id: string) => {
    const app = projects.find((p) => p.id === id)
    return !app || mayManageApp(app)
  }
  const mayCheckApp = (id: string) => {
    const app = projects.find((p) => p.id === id)
    return !app || canChangeProject(app)
  }
  const nameOf = useCallback((id: string) => projects.find((p) => p.id === id)?.name ?? id, [projects])
  const sortedCards = useMemo(() => sortStorageCards(cards, (c) => nameOf(c.setting.project_id)), [cards, nameOf])
  // One source for "failing": the saved rows themselves, drawn as rows at the top.
  const problems = useMemo(() => storageProblems(settings, nameOf), [settings, nameOf])
  const worst = problems[0]

  const draftFor = (projectId: string): StorageDraft => drafts[projectId] ?? {}
  const merged = (s: StorageSetting): StorageSetting & StorageSecretDraft => ({ ...s, ...draftFor(s.project_id) })

  const updateDraft = (projectId: string, patch: StorageDraft) => {
    setDrafts((prev) => ({ ...prev, [projectId]: { ...(prev[projectId] ?? {}), ...patch } }))
  }

  const save = async (projectId: string, isFirstSave: boolean) => {
    const patch = drafts[projectId] ?? {}
    const payload = isFirstSave
      ? { ...defaultsFor(projectId), ...patch }
      : patch
    if (!payload || Object.keys(payload).length === 0) return
    setSavingId(projectId)
    const res = await apiFetch(`/v1/admin/storage/${projectId}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    })
    setSavingId(null)
    if (!res.ok) {
      const t = describeApiFailure(res.error, 'Could not save storage settings')
      toast.error(t.title, t.description)
      return
    }
    toast.success(isFirstSave ? 'Storage configured' : 'Storage settings saved')
    setDrafts((prev) => ({ ...prev, [projectId]: {} }))
    reloadAll()
  }

  const checkHealth = async (projectId: string) => {
    setCheckingId(projectId)
    const res = await apiFetch<{ healthy: boolean; error: string | null; debug: HealthDebugStep[] }>(
      `/v1/admin/storage/${projectId}/health`,
      { method: 'POST' },
    )
    setCheckingId(null)

    if (res.data?.debug) {
      setLiveDebug((prev) => ({ ...prev, [projectId]: res.data!.debug }))
      // Auto-open the debug panel so the user sees the output immediately
      setDebugOpen((prev) => ({ ...prev, [projectId]: true }))
    }

    if (res.data?.healthy) {
      toast.success('Health check passed', 'Bucket is reachable and accepts writes.')
    } else {
      const errMsg = res.data?.error ?? describeApiFailure(res.error, 'Health check failed').description
      toast.error('Health check failed', errMsg)
    }
    reloadAll()
  }

  // Failing buckets by currentHealth (an old failed check is not counted; walk r9 #36).
  usePublishPageContext({
    route: '/storage',
    title: 'Storage',
    summary: 'Where each app keeps its screenshots, how many it has and whether its bucket answers.',
    filters: { app: openAppId ?? undefined, project_id: activeProjectId ?? undefined },
  })

  /** Failing buckets lead the page, worst first: check it again, or open its settings. */
  const problemRows =
    problems.length > 0 ? (
      <ul className="space-y-2" aria-label="Storage problems" data-testid="storage-problems">
        {problems.map((pr, i) => {
          // A failure from a check over a week old reads "Not checked lately", with its age first
          // (lib/storageView currentHealth, walk r9 #36).
          const shown = healthShown(pr.status, pr.checkedAt)
          return (
          <li key={pr.projectId} data-stale={pr.stale ? 'yes' : 'no'}>
            <StatusBannerShell
              tone={pr.stale ? 'neutral' : pr.status === 'failing' ? 'danger' : 'warn'}
              title={`${pr.name}: ${shown.label.toLowerCase()}`}
              subtitle={
                pr.stale && pr.checkedAt ? (
                  <>
                    The last check, {relativeTime(pr.checkedAt) ?? consoleDate(pr.checkedAt)}, had a problem. Check it again.
                    {pr.error ? <span className="block">That check said: {pr.error}</span> : null}
                  </>
                ) : (
                  <>
                    {pr.error}
                    {pr.checkedAt ? <> Checked {relativeTime(pr.checkedAt) ?? consoleDate(pr.checkedAt)}.</> : null}
                  </>
                )
              }
              action={
                <span className="flex flex-wrap gap-2">
                  {/* The worst one's check is the section's own button. */}
                  {i > 0 && mayCheckApp(pr.projectId) ? (
                    <Btn kind="run" size="sm" variant="ghost" onClick={() => checkHealth(pr.projectId)} loading={checkingId === pr.projectId} disabled={checkingId !== null}>
                      Check again
                    </Btn>
                  ) : null}
                  {mayFix(pr.projectId) ? <Btn kind="open" size="sm" variant="ghost" onClick={() => setOpenApp(pr.projectId)}>Open its settings</Btn> : null}
                </span>
              }
            />
          </li>
          )
        })}
      </ul>
    ) : null

  const renderProjectCard = ({ setting: s, existing }: { setting: StorageSetting; existing: boolean }) => {
        const m = merged(s)
        const dirty = Object.keys(draftFor(s.project_id)).length > 0
        const projectName = projects.find((p) => p.id === s.project_id)?.name ?? s.project_id
        const hints = validateProvider(m)
        const blockingHints = hints.filter((h) => h.blocking)
        const warnHints = hints.filter((h) => !h.blocking)
        const saveBlocked = existing ? (!dirty || blockingHints.length > 0) : blockingHints.length > 0
        const debugSteps = liveDebug[s.project_id] ?? s.last_health_debug ?? null
        const isDebugOpen = debugOpen[s.project_id] ?? false
        const fields = storageFieldsFor(m)
        const app = projects.find((p) => p.id === s.project_id)
        const mayCheck = mayCheckApp(s.project_id)
        const mayManage = !app || mayManageApp(app)

        return (
          <div key={s.project_id} className="pb-3 pt-2 md:pl-5" role="group" aria-label={`Storage settings for ${projectName}`}>
            <div className="mb-2 text-xs text-fg-secondary">
              App ID <code className="font-mono wrap-anywhere">{s.project_id}</code>
            </div>
            {!mayManage ? (
              <>
                <DetailRows items={savedStorage(m)} />
                <p className="mt-2 text-sm text-fg-secondary">An owner or admin of this app changes where its screenshots are stored.</p>
              </>
            ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <SelectField className="min-h-9"
                label="Provider"
                helpId="storage.provider"
                value={m.provider}
                onChange={(e) => updateDraft(s.project_id, { provider: e.target.value as Provider })}
              >
                <option value="supabase">Supabase Storage (default)</option>
                <option value="s3">AWS S3</option>
                <option value="r2">Cloudflare R2</option>
                <option value="gcs">Google Cloud Storage</option>
                <option value="minio">MinIO (self-hosted)</option>
              </SelectField>
              <Input
                label="Bucket"
                helpId="storage.bucket"
                value={m.bucket}
                onChange={(e) => updateDraft(s.project_id, { bucket: e.target.value })}
              />
              {fields.region ? (
                <Input
                  label="Region"
                  helpId="storage.region"
                  value={m.region ?? ''}
                  placeholder={m.provider === 'r2' ? 'auto' : 'us-east-1'}
                  onChange={(e) => updateDraft(s.project_id, { region: e.target.value || null as unknown as string })}
                />
              ) : null}
              {fields.endpoint ? (
                <Input
                  label="Endpoint (S3-compatible only)"
                  helpId="storage.endpoint"
                  value={m.endpoint ?? ''}
                  placeholder="https://s3.us-east-1.amazonaws.com"
                  onChange={(e) => updateDraft(s.project_id, { endpoint: e.target.value || null as unknown as string })}
                />
              ) : null}
              <Input
                label="Path prefix"
                helpId="storage.path_prefix"
                value={m.path_prefix}
                placeholder="mushi-mushi/"
                onChange={(e) => updateDraft(s.project_id, { path_prefix: e.target.value })}
              />
              {/* The default sits under its own field, not orphaned in the next grid cell. */}
              <div className="space-y-1">
                <Input
                  label="Signed URL TTL (seconds)"
                  helpId="storage.signed_url_ttl_secs"
                  type="number"
                  value={String(m.signed_url_ttl_secs)}
                  onChange={(e) => updateDraft(s.project_id, { signed_url_ttl_secs: parseInt(e.target.value, 10) || 3600 })}
                />
                <SettingDefaultActions
                  id={`ttl-${s.project_id}`}
                  current={m.signed_url_ttl_secs}
                  defaultValue={3600}
                  format={(v) => `${v} s`}
                  onApply={(v) => updateDraft(s.project_id, { signed_url_ttl_secs: v })}
                />
              </div>
              {/* Raw keys: the server stores them in Vault and keeps only the
                  name. These fields never show a saved key back. */}
              {fields.accessKeys ? (
                <>
                  <SecretInput
                    label="Access key ID"
                    helpId="storage.access_key_ref"
                    value={m.access_key ?? ''}
                    placeholder={m.access_key_vault_ref ? 'Saved. Paste to replace' : 'AKIA…'}
                    onChange={(e) => updateDraft(s.project_id, { access_key: e.target.value })}
                  />
                  <SecretInput
                    label="Secret access key"
                    helpId="storage.secret_key_ref"
                    value={m.secret_key ?? ''}
                    placeholder={m.secret_key_vault_ref ? 'Saved. Paste to replace' : 'Your secret access key'}
                    onChange={(e) => updateDraft(s.project_id, { secret_key: e.target.value })}
                  />
                </>
              ) : null}
              {fields.serviceAccount ? (
                <SecretInput
                  label="GCS service-account key (JSON)"
                  value={m.service_account_json ?? ''}
                  placeholder={m.service_account_vault_ref ? 'Saved. Paste to replace' : '{"type": "service_account", …}'}
                  onChange={(e) => updateDraft(s.project_id, { service_account_json: e.target.value })}
                />
              ) : null}
              {fields.kms ? (
                <Input
                  label="KMS Key ID (optional)"
                  helpId="storage.kms_key_id"
                  value={m.kms_key_id ?? ''}
                  onChange={(e) => updateDraft(s.project_id, { kms_key_id: e.target.value || null as unknown as string })}
                />
              ) : null}
              <div className="flex flex-wrap gap-x-6 gap-y-2 md:col-span-2">
                <label className="flex items-center gap-2 text-sm cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={m.use_signed_urls}
                    onChange={(e) => updateDraft(s.project_id, { use_signed_urls: e.target.checked })}
                    className="h-3.5 w-3.5 rounded border-edge-subtle accent-brand"
                  />
                  <span>
                    Use signed URLs
                    <span className="ml-1 text-fg-secondary">(serve uploads via short-lived links)</span>
                  </span>
                </label>
                <label className="flex items-center gap-2 text-sm cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={m.encryption_required}
                    onChange={(e) => updateDraft(s.project_id, { encryption_required: e.target.checked })}
                    className="h-3.5 w-3.5 rounded border-edge-subtle accent-brand"
                  />
                  <span>
                    Require encryption
                    <span className="ml-1 text-fg-secondary">(reject uploads without server-side encryption)</span>
                  </span>
                </label>
              </div>
            </div>
            )}

            {mayManage && (blockingHints.length > 0 || warnHints.length > 0) && (
              <div className="mt-3 space-y-1">
                {blockingHints.map((h) => (
                  <p key={h.field} className="text-sm text-danger-foreground flex items-start gap-1">
                    <Sign char="✕" className="mt-0.5" />
                    {h.message}
                  </p>
                ))}
                {warnHints.map((h) => (
                  <p key={h.field} className="text-sm text-warn-foreground flex items-start gap-1">
                    <span className="shrink-0 font-bold">!</span>
                    {h.message}
                  </p>
                ))}
              </div>
            )}

            {existing && s.last_health_error && !problems.some((p) => p.projectId === s.project_id) ? (
              <p className="mt-2 text-sm text-danger-foreground">Last error: {plainStorageError(s.last_health_error, s.provider)}</p>
            ) : null}

            {existing && debugSteps && debugSteps.length > 0 && (
              <div className="mt-3">
                <Btn
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="text-2xs text-fg-muted hover:text-fg flex items-center gap-1 !px-0 !py-0 !border-0 !bg-transparent hover:!bg-transparent shadow-none hover:-translate-y-0"
                  onClick={() => setDebugOpen((prev) => ({ ...prev, [s.project_id]: !prev[s.project_id] }))}
                >
                  <span aria-hidden="true" className={`inline-flex motion-safe:transition-transform ${isDebugOpen ? 'rotate-90' : ''}`}>
                    <IconChevronRight size={12} />
                  </span>
                  <span>{isDebugOpen ? 'Hide' : 'Show'} debug log</span>
                  <span>({debugSteps.length} steps)</span>
                </Btn>
                {isDebugOpen && (
                  <ul className="mt-1 divide-y divide-edge-subtle" aria-label="Steps of the last health check">
                    {debugSteps.map((step, i) => (
                      <li key={i} className="flex flex-wrap items-center gap-x-3 gap-y-0.5 py-1.5 text-xs">
                        <Badge tone={step.ok ? 'ok' : 'danger'}>{step.ok ? 'Passed' : 'Failed'}</Badge>
                        <span className="font-medium text-fg">{step.step}</span>
                        <span className="tabular-nums text-fg-secondary">{step.ms} ms</span>
                        {step.detail ? <span className="basis-full text-fg-secondary wrap-anywhere">{step.detail}</span> : null}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}

            <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
              {!existing && mayManage ? (
                <span className="text-sm text-fg-secondary">Save first to run a health check.</span>
              ) : null}
              {mayCheck && (existing || mayManage) && <Btn kind="run"
                variant="ghost"
                size="sm"
                onClick={() => checkHealth(s.project_id)}
                disabled={!existing || savingId === s.project_id || checkingId === s.project_id}
                loading={checkingId === s.project_id}
                title={!existing ? 'Save the configuration first to enable health checks' : undefined}
              >
                Health check
              </Btn>}
              {mayManage && <Btn kind="save"
                size="sm"
                onClick={() => save(s.project_id, !existing)}
                disabled={saveBlocked || savingId === s.project_id || checkingId === s.project_id}
                loading={savingId === s.project_id}
              >
                {existing ? 'Save' : 'Save & enable'}
              </Btn>}
            </div>
          </div>
        )
  }

  /** One row per app: where it stores, how many screenshots, the last one, its state. The form opens on click. */
  const total = usageByProject && projects.length > 1 ? projects.reduce((n, p) => n + (usageByProject.get(p.id)?.object_count ?? 0), 0) : null
  const storageList = (
    <Section title="Your apps" action={total !== null ? <span className="text-sm text-fg-secondary"><span className="font-semibold tabular-nums text-fg">{total.toLocaleString()}</span> screenshots in all</span> : undefined}>
      <ul className="divide-y divide-edge-subtle" aria-label="Storage per app" data-testid="storage-app-list">
        {sortedCards.map((card) => {
          const st = card.setting
          const m = merged(st)
          const name = nameOf(st.project_id)
          const open = openAppId === st.project_id
          const isActive = st.project_id === activeProjectId
          const health = healthShown(st.health_status, st.last_health_check_at)
          const stale = isStaleCheck(st.last_health_check_at)
          const usage = usageByProject?.get(st.project_id)
          const count = usage?.object_count ?? 0
          return (
            <li key={st.project_id}>
              <button
                type="button"
                data-testid={`storage-app-${st.project_id}`}
                aria-expanded={open}
                onClick={() => setOpenApp(open ? null : st.project_id)}
                // mushi-mushi-allowlist: row columns line up with the table header
                className="grid w-full min-w-0 grid-cols-[1fr_auto] items-center gap-x-3 gap-y-1 py-2 text-left text-sm hover:bg-surface-overlay focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/50 lg:grid-cols-[minmax(8rem,1.2fr)_minmax(9rem,1.4fr)_9rem_8rem_8.5rem]"
              >
                <span className="flex min-w-0 items-center gap-1.5 font-medium text-fg">
                  <span aria-hidden="true" className={`inline-flex shrink-0 text-fg-secondary motion-safe:transition-transform ${open ? 'rotate-90' : ''}`}>
                    <IconChevronRight size={14} />
                  </span>
                  <span className="min-w-0 truncate max-lg:whitespace-normal max-lg:wrap-break-word">{name}</span>
                  {isActive ? <span className="shrink-0 text-xs font-normal text-fg-secondary">This app</span> : null}
                </span>
                <span className="justify-self-end lg:order-last">
                  {card.existing ? (
                    <StatusPill status={health.status} label={health.label} />
                  ) : (
                    <span className="text-fg-secondary whitespace-nowrap">Built-in</span>
                  )}
                </span>
                <span className="min-w-0 text-fg-secondary max-lg:col-span-full max-lg:pl-5">
                  <span className="block truncate">{PROVIDER_LABEL[m.provider]}{card.existing ? `, ${m.bucket}` : ''}</span>
                  {card.existing && st.last_health_check_at ? (
                    <span className={`block text-xs whitespace-nowrap ${stale ? 'text-warn-foreground' : ''}`}>
                      checked {relativeTime(st.last_health_check_at) ?? consoleDate(st.last_health_check_at)}
                    </span>
                  ) : null}
                </span>
                {usageByProject ? (
                  <>
                    <span className="text-fg-secondary max-lg:pl-5 lg:text-right" data-testid="storage-count">
                      {count > 0 ? <><span className="font-semibold tabular-nums text-fg">{count.toLocaleString()}</span> {count === 1 ? 'screenshot' : 'screenshots'}</> : 'No screenshots yet'}
                    </span>
                    <span className="whitespace-nowrap text-fg-secondary">
                      {usage?.last_write_at ? (
                        <time dateTime={usage.last_write_at} title={`Last screenshot saved ${consoleDate(usage.last_write_at, { time: true })}`}>
                          saved {relativeTime(usage.last_write_at) ?? consoleDate(usage.last_write_at)}
                        </time>
                      ) : null}
                    </span>
                  </>
                ) : (
                  <><span className="max-lg:hidden" /><span className="max-lg:hidden" /></>
                )}
              </button>
              {open ? renderProjectCard(card) : null}
            </li>
          )
        })}
      </ul>
    </Section>
  )

  if (!activeProjectId) {
    return (
      <div className={PAGE_CONTENT_STACK} data-testid="mushi-page-storage">
        <PageHeaderBar
          title={copy?.title ?? 'Storage'}

          helpTitle={copy?.help?.title ?? 'About storage'}
          helpWhatIsIt={
            copy?.help?.whatIsIt ??
            "Per-project storage backend for screenshots and attachments. Defaults to the cluster's Supabase Storage."
          }
          helpUseCases={
            copy?.help?.useCases ?? [
              'Pin screenshots to your existing AWS account for invoice consolidation',
              'Use Cloudflare R2 to dodge S3 egress fees on heavy report volumes',
              'Self-host with MinIO inside an air-gapped enterprise network',
            ]
          }
          helpHowToUse={
            copy?.help?.howToUse ??
            'Open an app to choose its provider and bucket. Health check writes a test file and shows each step.'
          }
        />
        <NoAppState purpose="set where its screenshots are stored" />
      </div>
    )
  }

  if ((statsLoading && !statsData) || loading) {
    return <PageState><TableSkeleton rows={5} columns={4} showFilters label="Loading storage" /></PageState>
  }
  if (statsError) {
    return <PageState><PageLoadError error={statsError} resource="storage stats" onRetry={reloadAll} /></PageState>
  }
  if (error) {
    return <ErrorAlert message={error} onRetry={reloadAll} />
  }

  return (
    <div className="space-y-4">
      <PageHeaderBar
        title={copy?.title ?? 'Storage'}
        projectScope={stats.projectName ?? undefined}

        helpTitle={copy?.help?.title ?? 'About storage'}
        helpWhatIsIt={
          copy?.help?.whatIsIt ??
          "Per-project storage backend for screenshots and attachments. Defaults to the cluster's Supabase Storage."
        }
        helpUseCases={
          copy?.help?.useCases ?? [
            'Pin screenshots to your existing AWS account for invoice consolidation',
            'Use Cloudflare R2 to dodge S3 egress fees on heavy report volumes',
            'Self-host with MinIO inside an air-gapped enterprise network',
          ]
        }
        helpHowToUse={
          copy?.help?.howToUse ??
          'Open an app to choose its provider and bucket. Health check writes a test file and shows each step.'
        }
      />

      <ReadOnlyLine />
      <PanelGroup>
      {problemRows ? (
        <Section
          title="Needs attention"
          action={worst && mayCheckApp(worst.projectId) ? (
            <Btn kind="run" size="sm" variant="primary" onClick={() => checkHealth(worst.projectId)} loading={checkingId === worst.projectId} disabled={checkingId !== null}>
              {problems.length > 1 ? `Check ${worst.name} again` : 'Check again'}
            </Btn>
          ) : undefined}
        >
          {problemRows}
        </Section>
      ) : null}

      {/* The rows above already say it when this app is one of them. */}
      {problems.some((p) => p.projectId === activeProjectId) ? null : (
        <StorageSnapshotStrip
          stats={stats}
          onOpenSettings={() => setOpenApp(activeProjectId)}
          onHealthCheck={activeProjectId && canEditProject ? () => checkHealth(activeProjectId) : undefined}
          mayConfigure={activeProjectId ? mayFix(activeProjectId) : false}
          checking={checkingId === activeProjectId}
        />
      )}

      {usageByProject ? null : <NumbersUnread what="how many screenshots each app has" failed={Boolean(usageQuery.error)} onRetry={usageQuery.reload} />}

      {cards.length === 0 ? <NoAppState fallback="none" purpose="set where its screenshots are stored" /> : storageList}
      </PanelGroup>
    </div>
  )
}
