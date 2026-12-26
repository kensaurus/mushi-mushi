/**
 * FILE: apps/admin/src/components/repo/ProjectReposCard.tsx
 * PURPOSE: Multi-repo management card for the Repo page.
 *          Lists all project_repos rows, lets users add/edit/remove repos,
 *          and displays repo role, default branch, GitHub App and index
 *          status, path_globs, and the Open / Install links per repo.
 *
 *          Data: GET /v1/admin/repo/repos?project_id=...
 *          Mutations: POST / PUT / DELETE /v1/admin/repo/repos
 */

import { useCallback, useEffect, useState } from 'react'
import { apiFetch } from '../../lib/supabase'
import { useEntitlements } from '../../lib/useEntitlements'
import { Badge, Btn, Card, CodeValue, ErrorAlert, InfoHint, Tooltip } from '../ui'
import { ContainedBlock, SignalChip, ActionPill, ActionPillRow } from '../report-detail/ReportSurface'
import { githubAppConnectPath } from '../integrations/GitHubAppInstallButton'
import { IconGit, IconPencil, IconTrash } from '../icons'
import { REPO_ROLES, repoRoleMeta, type RepoRole } from '../../lib/repoRoles'
import { RepoIndexStatus } from './RepoIndexStatus'
import { ConfirmDialog } from '../ConfirmDialog'
import { repoActionErrorMessage } from '../../lib/repoBranches'
import { HelpNote } from '../ui/HelpNote'

interface ProjectRepo {
  id: string
  repo_url: string
  default_branch: string | null
  github_app_installation_id: string | null
  indexing_enabled: boolean | null
  last_indexed_at: string | null
  /** Last sweep, complete or partial (older servers omit it). */
  index_swept_at?: string | null
  index_coverage_state?: string | null
  index_files_indexed?: number | null
  index_files_eligible?: number | null
  role: string
  path_globs: string[] | null
  is_primary: boolean
  created_at: string
  updated_at: string | null
  /** Earlier names on GitHub, oldest first (older servers omit these three). */
  former_names?: string[] | null
  renamed_at?: string | null
  /** GitHub delivers for this repo under another installation, or for another repo under this name. */
  reconnect_needed_at?: string | null
}

interface Props {
  projectId: string
}

export function ProjectReposCard({ projectId }: Props) {
  // The server takes a repo change from a member, an admin or an owner, never from a viewer.
  const { canEditProject } = useEntitlements()
  const [repos, setRepos] = useState<ProjectRepo[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  // A failed save or remove is shown next to the form and keeps the draft;
  // only a failed load replaces the card (console QA 20: "[object Object]").
  const [actionError, setActionError] = useState<string | null>(null)
  const [removeTarget, setRemoveTarget] = useState<ProjectRepo | null>(null)
  const [removing, setRemoving] = useState(false)
  const [adding, setAdding] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  const blankDraft = () => ({
    repoUrl: '',
    role: 'monorepo' as RepoRole,
    pathGlobs: '',
    defaultBranch: 'main',
    isPrimary: repos.length === 0,
  })

  const [draft, setDraft] = useState(blankDraft)

  const load = useCallback(async () => {
    if (!projectId) return
    setLoading(true)
    const res = await apiFetch<ProjectRepo[]>(
      `/v1/admin/repo/repos?project_id=${projectId}`,
      { cache: 'no-store' },
    )
    setLoading(false)
    if (res.ok && res.data) {
      setRepos(res.data)
      setError(null)
    } else {
      setError(res.error?.message ?? "Couldn't load the linked repos.")
    }
  }, [projectId])

  useEffect(() => { void load() }, [load])

  const openAdd = () => {
    setActionError(null)
    setDraft(blankDraft())
    setAdding(true)
    setEditingId(null)
  }

  const openEdit = (repo: ProjectRepo) => {
    setActionError(null)
    setDraft({
      repoUrl: repo.repo_url,
      role: repo.role as RepoRole,
      pathGlobs: (repo.path_globs ?? []).join(', '),
      defaultBranch: repo.default_branch ?? 'main',
      isPrimary: repo.is_primary,
    })
    setEditingId(repo.id)
    setAdding(false)
  }

  const cancelForm = () => { setAdding(false); setEditingId(null); setActionError(null) }

  const buildPayload = () => ({
    projectId,
    repoUrl: draft.repoUrl,
    role: draft.role,
    pathGlobs: draft.pathGlobs
      ? draft.pathGlobs.split(',').map(s => s.trim()).filter(Boolean)
      : [],
    defaultBranch: draft.defaultBranch || 'main',
    isPrimary: draft.isPrimary,
  })

  const saveAdd = async () => {
    setSaving(true)
    const res = await apiFetch('/v1/admin/repo/repos', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(buildPayload()),
    })
    setSaving(false)
    if (res.ok) { setAdding(false); setActionError(null); void load() }
    else setActionError(repoActionErrorMessage('add', res.error))
  }

  const saveEdit = async () => {
    if (!editingId) return
    setSaving(true)
    const res = await apiFetch(`/v1/admin/repo/repos/${editingId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(buildPayload()),
    })
    setSaving(false)
    if (res.ok) { setEditingId(null); setActionError(null); void load() }
    else setActionError(repoActionErrorMessage('save', res.error))
  }

  const removeRepo = async (repoId: string) => {
    setRemoving(true)
    const res = await apiFetch(
      `/v1/admin/repo/repos/${repoId}?project_id=${projectId}`,
      { method: 'DELETE' },
    )
    setRemoving(false)
    setRemoveTarget(null)
    if (res.ok) { setActionError(null); void load() }
    else setActionError(repoActionErrorMessage('remove', res.error))
  }

  if (loading) {
    return <Card className="p-3"><p className="text-xs text-fg-faint">Loading repos…</p></Card>
  }
  if (error) {
    return <ErrorAlert message={error} onRetry={load} />
  }

  const showForm = adding || Boolean(editingId)

  return (
    <Card className="p-3 space-y-3">
      <div className="flex items-center justify-between">
        <h3 className="text-xs font-semibold text-fg-secondary flex items-center gap-1.5">
          <IconGit />
          Linked repos ({repos.length})
        </h3>
        <ActionPillRow className="shrink-0">
          <ActionPill to="/integrations/config" tone="neutral">Manage</ActionPill>
          {canEditProject && !showForm && (
            <Btn kind="save" glyph="edit" size="sm" variant="ghost" onClick={openAdd}>+ Add repo</Btn>
          )}
        </ActionPillRow>
      </div>

      {repos.length === 0 && !showForm && (
        <p className="text-xs text-fg-faint italic">
          {canEditProject ? 'No repos linked yet. Add your primary repo so Mushi Mushi can open fix PRs.' : 'No repos linked yet.'}
        </p>
      )}

      <div className="space-y-2">
        {repos.map((repo) => (
          <div key={repo.id} className="border border-edge-subtle rounded-md p-2.5 space-y-1.5">
            <div className="flex items-center gap-2 flex-wrap justify-between">
              <div className="flex items-center gap-2 min-w-0 flex-1">
                {repo.is_primary && (
                  <Badge tone="brand" className="text-3xs">primary</Badge>
                )}
                <RepoRoleBadge role={repo.role} />
                <div className="min-w-0 flex-1">
                  <CodeValue value={repo.repo_url} tone="url" />
                </div>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                {canEditProject && editingId !== repo.id && (
                  <>
                    <Tooltip content="Edit repo">
                      <Btn kind="save" glyph="none"
                        size="sm"
                        variant="ghost"
                        className="px-2"
                        aria-label={`Edit ${repo.repo_url}`}
                        onClick={() => openEdit(repo)}
                      >
                        <IconPencil />
                      </Btn>
                    </Tooltip>
                    <Tooltip content="Remove repo">
                      <Btn kind="destructive" glyph="none"
                        size="sm"
                        variant="ghost"
                        className="px-2"
                        aria-label={`Remove ${repo.repo_url}`}
                        onClick={() => setRemoveTarget(repo)}
                      >
                        <IconTrash />
                      </Btn>
                    </Tooltip>
                  </>
                )}
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {repo.default_branch && <SignalChip tone="neutral">default: {repo.default_branch}</SignalChip>}
              {repo.github_app_installation_id ? (
                <SignalChip tone="ok">GitHub App installed</SignalChip>
              ) : (
                <SignalChip tone="warn">No GitHub App installation</SignalChip>
              )}
              <RepoIndexStatus repo={repo} variant="chip" />
              <ActionPillRow className="ml-auto">
                {/* Only when the App slug is configured: a hard-coded slug 404s on GitHub. */}
                {canEditProject && !repo.github_app_installation_id && githubAppConnectPath(projectId) && (
                  <ActionPill to={githubAppConnectPath(projectId)!} tone="brand">
                    Connect GitHub
                  </ActionPill>
                )}
                <ActionPill href={repo.repo_url} tone="neutral">Open on GitHub ↗</ActionPill>
              </ActionPillRow>
            </div>
            <RepoNameNotice repo={repo} />
            {repo.path_globs && repo.path_globs.length > 0 && (
              <p className="text-xs text-fg-faint">globs: {repo.path_globs.join(', ')}</p>
            )}

            {editingId === repo.id && (
              <RepoForm
                draft={draft}
                onChange={setDraft}
                onSave={() => void saveEdit()}
                onCancel={cancelForm}
                saving={saving}
                isEdit
                error={actionError}
                currentPrimary={repos.find((r) => r.is_primary && r.id !== repo.id)?.repo_url ?? null}
              />
            )}
          </div>
        ))}
      </div>

      {adding && (
        <ContainedBlock tone="muted" label="Add repo">
          <RepoForm
            draft={draft}
            onChange={setDraft}
            onSave={() => void saveAdd()}
            onCancel={cancelForm}
            saving={saving}
            error={actionError}
            currentPrimary={repos.find((r) => r.is_primary)?.repo_url ?? null}
          />
        </ContainedBlock>
      )}

      {actionError && !showForm ? (
        <p role="alert" className="text-xs text-danger">{actionError}</p>
      ) : null}

      {removeTarget ? (
        <ConfirmDialog confirmKind="destructive"
          title="Remove this repo?"
          body={`Mushi Mushi stops sending fixes to ${removeTarget.repo_url} and drops its index settings here. Pull requests already opened on it stay on GitHub.${removeTarget.is_primary ? ' It is the primary repo, so mark another one as primary afterwards.' : ''}`}
          confirmLabel="Remove repo"
          tone="danger"
          loading={removing}
          onConfirm={() => removeRepo(removeTarget.id)}
          onCancel={() => {
            if (!removing) setRemoveTarget(null)
          }}
        />
      ) : null}

      {canEditProject && repos.length > 0 && !showForm && (
        <HelpNote>
          <strong>Multi-repo tip:</strong> add a backend repo to fan out fix PRs across all
          codebases in one fix. Set <code>path_globs</code> (e.g.{' '}
          <code>src/**,api/**</code>) so the fix worker targets the right files. The same globs
          also limit which files the codebase index holds.
        </HelpNote>
      )}
    </Card>
  )
}

/** A rename stays on the row for this long; a missing connection stays until somebody connects again. */
const RENAME_NOTICE_MS = 30 * 24 * 60 * 60 * 1000

function RepoNameNotice({ repo }: { repo: ProjectRepo }) {
  if (repo.reconnect_needed_at) {
    return (
      <p role="status" className="text-xs text-warn">
        This repo moved or was made again on GitHub. Connect GitHub again to keep fixes running.
      </p>
    )
  }
  const from = repo.former_names?.at(-1)
  if (!from || !repo.renamed_at || Date.now() - Date.parse(repo.renamed_at) > RENAME_NOTICE_MS) return null
  return (
    <p role="status" className="text-xs text-fg-muted">
      Renamed on GitHub from {from}.{' '}
      <InfoHint content={`Mushi Mushi follows the new name. If a worker runs this app, run this in its clone: git remote set-url origin ${repo.repo_url}`} />
    </p>
  )
}

interface FormDraft {
  repoUrl: string
  role: RepoRole
  pathGlobs: string
  defaultBranch: string
  isPrimary: boolean
}

function RepoForm({
  draft,
  onChange,
  onSave,
  onCancel,
  saving,
  isEdit = false,
  error = null,
  currentPrimary = null,
}: {
  draft: FormDraft
  onChange: (d: FormDraft) => void
  onSave: () => void
  onCancel: () => void
  saving: boolean
  isEdit?: boolean
  /** Why the last save failed, shown here so the draft is not lost. */
  error?: string | null
  /** The repo that is primary now, if another one. */
  currentPrimary?: string | null
}) {
  const set = <K extends keyof FormDraft>(k: K, v: FormDraft[K]) => onChange({ ...draft, [k]: v })

  return (
    <div className="space-y-2 pt-2">
      <div>
        <label className="block text-2xs font-medium text-fg-muted mb-0.5">Repo URL *</label>
        <input
          type="url"
          value={draft.repoUrl}
          onChange={(e) => set('repoUrl', e.target.value)}
          placeholder="https://github.com/org/repo"
          className="w-full rounded-sm border border-edge bg-surface-raised text-xs px-2 py-1 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-brand/50"
        />
      </div>
      <div className="grid grid-cols-2 gap-2">
        <div>
          <label className="block text-2xs font-medium text-fg-muted mb-0.5">Role</label>
          <select
            value={draft.role}
            onChange={(e) => set('role', e.target.value as RepoRole)}
            className="w-full rounded-sm border border-edge bg-surface-raised text-xs px-2 py-1"
          >
            {REPO_ROLES.map((r) => <option key={r} value={r}>{repoRoleMeta(r).label}</option>)}
          </select>
        </div>
        <div>
          <label className="block text-2xs font-medium text-fg-muted mb-0.5">Default branch</label>
          <input
            type="text"
            value={draft.defaultBranch}
            onChange={(e) => set('defaultBranch', e.target.value)}
            placeholder="main"
            className="w-full rounded-sm border border-edge bg-surface-raised text-xs px-2 py-1"
          />
        </div>
      </div>
      <div>
        <label className="block text-2xs font-medium text-fg-muted mb-0.5">
          Path globs (comma-separated)
        </label>
        <input
          type="text"
          value={draft.pathGlobs}
          onChange={(e) => set('pathGlobs', e.target.value)}
          placeholder="src/**, api/**"
          className="w-full rounded-sm border border-edge bg-surface-raised text-xs px-2 py-1"
        />
        <p className="text-3xs text-fg-faint mt-0.5">Leave blank to match all files. Also limits which files are indexed.</p>
      </div>
      <label className="flex items-center gap-2 cursor-pointer">
        <input
          type="checkbox"
          checked={draft.isPrimary}
          onChange={(e) => set('isPrimary', e.target.checked)}
          className="accent-brand"
        />
        <span className="text-2xs text-fg-secondary">Mark as primary repo (fix worker defaults here)</span>
      </label>
      {draft.isPrimary && currentPrimary ? (
        <p className="text-3xs text-fg-faint">
          Saving moves “primary” from {currentPrimary} to this repo.
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="text-xs text-danger">{error}</p>
      ) : null}
      <ActionPillRow>
        <Btn kind="save" glyph="plus"
          size="sm"
          variant="primary"
          onClick={onSave}
          loading={saving}
          disabled={!draft.repoUrl || saving}
        >
          {isEdit ? 'Save changes' : 'Add repo'}
        </Btn>
        <ActionPill tone="neutral" onClick={onCancel}>Cancel</ActionPill>
      </ActionPillRow>
    </div>
  )
}

function RepoRoleBadge({ role }: { role: string }) {
  const { label, Icon, tone } = repoRoleMeta(role)
  return (
    <Badge tone={tone} className="text-3xs gap-1">
      <Icon size={11} />
      {label}
    </Badge>
  )
}
