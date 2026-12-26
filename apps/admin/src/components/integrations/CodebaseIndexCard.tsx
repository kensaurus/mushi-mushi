/**
 * FILE: apps/admin/src/components/integrations/CodebaseIndexCard.tsx
 * PURPOSE: Phase 3 of the Mushi PDCA unblock — let the user turn on
 *          codebase RAG indexing for the active project without dropping into
 *          SQL. Without a `project_repos` row the fix-worker has no grounding
 *          and emits "INVESTIGATION_NEEDED.md" stubs.
 *
 * Data contract:
 *   - GET  /v1/admin/projects/:id/codebase/stats → indexed chunks,
 *          coverage in files (indexed / eligible, complete | filling |
 *          capped), the plan's file_cap, last_indexed_at (complete sweeps
 *          only) + index_swept_at (any sweep), repo_url, has_webhook_secret,
 *          path_globs, and push_webhook_path for PAT-connected repos
 *   - POST /v1/admin/projects/:id/codebase/enable → upserts project_repos,
 *          flips codebase_index_enabled, kicks an immediate sweep, and
 *          returns a freshly-generated webhook secret on first enable.
 *   - POST /v1/admin/projects/:id/codebase/rotate-secret → regenerates the
 *          webhook secret without re-enabling indexing.
 *   - GET  /v1/admin/projects/:id/autofix → autofix_enabled + can_toggle
 *          (owner or admin); POST .../autofix/toggle → { enabled }.
 */

import { useCallback, useEffect, useState } from 'react'
import { apiFetch } from '../../lib/supabase'
import { langVizColor } from '../../lib/vizTokens'

// JSX text nodes do NOT decode \u escapes — `Hello \u2014 world` renders
// the literal six chars `\u2014`. Keep these as JS constants and interpolate
// via `{EM_DASH}` so the displayed character is `—`.
const EM_DASH = '\u2014'
const ELLIPSIS = '\u2026'
const WARNING_SIGN = '\u26a0'
const WARNING_EMOJI = '\u26a0\ufe0f'
import {
  Card,
  Btn,
  Badge,
  Input,
  Toggle,
  FilterChip,
  RelativeTime,
  ResultChip,
  CopyButton,
  DetailRows,
  ErrorAlert,
  type DetailRowItem,
} from '../ui'
import { useToast } from '../../lib/toast'
import { ConfirmDialog } from '../ConfirmDialog'
import { describeApiFailure } from '../../lib/humanizeApiError'
import { ADMIN_ONLY_HINT } from '../../lib/orgPermissions'
import { GitHubAppInstallButton, GitHubPatDisclosure } from './GitHubAppInstallButton'
import { CHIP_TONE } from '../../lib/chipTone'
import { RESOLVED_EXTERNAL_API_URL } from '../../lib/env'
import {
  codeIndexUseOf,
  coverageView,
  fileCapHint,
  goesOnLine,
  indexedChunks,
  lastSweptAt,
  shouldPollCodebaseStats,
  type CodebaseStats,
} from '../../lib/codebaseCoverage'
import { githubAccessMissingSentence, plainIndexError, type GithubAccess } from '../../lib/githubAccess'
import { repoFullName } from '../../lib/githubConnect'
import { HelpNote } from '../ui/HelpNote'
import { MIN_BACKGROUND_REFRESH_MS, tabVisible } from '../../lib/useFocusRefresh'

const SUPPORTED_EXTENSIONS = ['ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'py', 'pyi', 'go', 'rs']
const PATH_GLOB_PRESETS = ['src/**', 'app/**', 'apps/*/src/**', 'packages/*/src/**']

interface AutofixState {
  autofix_enabled: boolean
  /** Only a project owner or admin may flip autofix; members see it read-only. */
  can_toggle: boolean
}

interface EnableResponse {
  repo_url: string
  default_branch: string
  webhook_secret: string
  webhook_secret_issued: boolean
  indexed_files_eta_seconds: number
}

interface RotateSecretResponse {
  webhook_secret: string
}

interface Props {
  projectId: string
  /** False for members and viewers: enable, reconfigure and rotate are owner/admin only. */
  canManage?: boolean
  /** The app's GitHub status (lib/githubAccess.ts), the same one the GitHub card shows. */
  githubAccess?: GithubAccess | null
}

/**
 * @internal Exported for unit tests only.
 * The card's rows. The last error reads in plain English, its raw text kept in
 * the hint for support; a "no token" error from before GitHub access was
 * given reads as fixed, not as a live error.
 */
export function buildStatsRows(stats: CodebaseStats, hasFiles: boolean, access: GithubAccess | null = null): DetailRowItem[] {
  const rows: DetailRowItem[] = [
    {
      label: 'Repo',
      value: stats.repo_url ?? '\u2014',
      mono: true,
      tone: 'info',
      copyable: !!stats.repo_url,
      hint: 'GitHub repository indexed by the Mushi Mushi RAG sweeper.',
    },
    {
      label: 'Branch',
      value: stats.default_branch ?? 'main',
      mono: true,
      hint: 'Branch the sweeper pulls from on each push.',
    },
    {
      label: 'Indexed chunks',
      value: indexedChunks(stats).toLocaleString(),
      mono: true,
      tone: hasFiles ? 'ok' : 'warn',
      hint: 'Searchable pieces of code (functions and blocks) in the index. A file is split into several; coverage below counts files.',
    },
  ]
  if (stats.coverage) {
    const view = coverageView(stats.coverage, stats.file_cap)
    rows.push({ label: 'Coverage', value: view.value, mono: true, tone: view.tone, hint: view.hint })
  }
  rows.push({
    label: 'Plan limit',
    value: `${stats.file_cap.toLocaleString()} files`,
    mono: true,
    hint: fileCapHint(stats.file_cap_source),
  })
  if (stats.path_globs && stats.path_globs.length > 0) {
    rows.push({
      label: 'Path filter',
      value: stats.path_globs.join(', '),
      mono: true,
      hint: 'Only files matching these globs are indexed. Empty = all supported extensions.',
    })
  }
  const swept = lastSweptAt(stats)
  if (swept) {
    rows.push({
      label: 'Last sweep',
      value: stats.last_index_error ? <RelativeTime value={swept} /> : <><RelativeTime value={swept} />, OK</>,
      hint: stats.coverage && stats.coverage.state !== 'complete'
        ? 'When the most recent sweep finished. It covered part of the repo; see Coverage.'
        : 'When the most recent successful sweep finished.',
    })
  }
  if (stats.last_index_error) {
    const plain = plainIndexError(stats.last_index_error, repoFullName(stats.repo_url))
    const fixedSince = access?.state === 'connected' && /^no_token\b/i.test(stats.last_index_error.trim())
    rows.push({
      label: fixedSince ? 'Last sweep said' : 'Last error',
      value: fixedSince ? 'It could not read the repo then. GitHub access is ready now: the next sweep reads it.' : plain.text,
      tone: fixedSince ? 'info' : 'danger',
      wrap: true,
      hint: `For support, the sweep's own words: ${plain.code}`,
    })
  }
  return rows
}

export function CodebaseIndexCard({ projectId, canManage = true, githubAccess = null }: Props) {
  const toast = useToast()
  const [stats, setStats] = useState<CodebaseStats | null>(null)
  const [loading, setLoading] = useState(true)
  const [editing, setEditing] = useState(false)
  const [saving, setSaving] = useState(false)
  const [repoUrl, setRepoUrl] = useState('')
  const [branch, setBranch] = useState('main')
  const [installationId, setInstallationId] = useState('')
  const [pathGlobs, setPathGlobs] = useState('')
  const [issuedSecret, setIssuedSecret] = useState<string | null>(null)
  const [rotatingSec, setRotatingSec] = useState(false)
  const [confirmRotate, setConfirmRotate] = useState(false)
  const [enableError, setEnableError] = useState<string | null>(null)
  const [rotateError, setRotateError] = useState<string | null>(null)
  // Autofix toggle lives next to codebase indexing because they're the
  // two flags that gate `/v1/admin/fixes/dispatch`. Splitting them across
  // pages was the exact pain point that forced the earlier SQL-flip workaround.
  const [autofixEnabled, setAutofixEnabled] = useState<boolean | null>(null)
  const [autofixCanToggle, setAutofixCanToggle] = useState(false)
  const [autofixSaving, setAutofixSaving] = useState(false)

  const loadStats = useCallback(async () => {
    const [statsRes, autofixRes] = await Promise.all([
      apiFetch<CodebaseStats>(`/v1/admin/projects/${projectId}/codebase/stats`),
      apiFetch<AutofixState>(`/v1/admin/projects/${projectId}/autofix`),
    ])
    if (statsRes.ok && statsRes.data) {
      setStats(statsRes.data)
      if (statsRes.data.repo_url) setRepoUrl(statsRes.data.repo_url)
      if (statsRes.data.default_branch) setBranch(statsRes.data.default_branch)
      if (statsRes.data.installation_id != null)
        setInstallationId(String(statsRes.data.installation_id))
      if (statsRes.data.path_globs) setPathGlobs(statsRes.data.path_globs.join(', '))
    }
    if (autofixRes.ok && autofixRes.data) {
      setAutofixEnabled(autofixRes.data.autofix_enabled)
      setAutofixCanToggle(autofixRes.data.can_toggle === true)
    }
    setLoading(false)
  }, [projectId])

  useEffect(() => {
    void loadStats()
  }, [loadStats])

  const toggleAutofix = async (next: boolean) => {
    if (autofixSaving) return
    const previous = autofixEnabled
    setAutofixEnabled(next)
    setAutofixSaving(true)
    const res = await apiFetch<Pick<AutofixState, 'autofix_enabled'>>(
      `/v1/admin/projects/${projectId}/autofix/toggle`,
      { method: 'POST', body: JSON.stringify({ enabled: next }) },
    )
    setAutofixSaving(false)
    if (!res.ok) {
      setAutofixEnabled(previous)
      toast.error('Could not update autofix', res.error?.message ?? res.error?.code)
      return
    }
    toast.success(
      next ? 'Autofix enabled' : 'Autofix paused',
      next
        ? 'Starting a fix from Bugs works again.'
        : 'Bugs are still sorted and explained; starting a fix stays off until you turn it back on.',
    )
  }

  useEffect(() => {
    if (!shouldPollCodebaseStats(stats, editing)) return
    const t = setInterval(() => {
      if (tabVisible()) void loadStats()
    }, MIN_BACKGROUND_REFRESH_MS)
    return () => clearInterval(t)
  }, [editing, stats, loadStats])

  const enable = async () => {
    if (!repoUrl.trim()) {
      toast.error('Repo URL required', 'Paste the https://github.com/owner/repo URL')
      return
    }
    setSaving(true)
    const globList = pathGlobs
      .split(',')
      .map(s => s.trim())
      .filter(Boolean)
    const res = await apiFetch<EnableResponse>(`/v1/admin/projects/${projectId}/codebase/enable`, {
      method: 'POST',
      body: JSON.stringify({
        repo_url: repoUrl.trim(),
        default_branch: branch.trim() || 'main',
        installation_id: installationId.trim() || null,
        path_globs: globList.length > 0 ? globList : null,
      }),
    })
    setSaving(false)
    if (!res.ok) {
      const t = describeApiFailure(res.error, 'Could not turn on codebase indexing')
      toast.error(t.title, t.description)
      setEnableError(t.description)
      return
    }
    setEnableError(null)
    toast.success('Codebase indexing enabled', 'Sweep kicked \u2014 files will appear below')
    if (res.data?.webhook_secret_issued) setIssuedSecret(res.data.webhook_secret)
    setEditing(false)
    void loadStats()
  }

  const rotateSecret = async () => {
    if (rotatingSec) return
    setRotatingSec(true)
    const res = await apiFetch<RotateSecretResponse>(
      `/v1/admin/projects/${projectId}/codebase/rotate-secret`,
      { method: 'POST' },
    )
    setRotatingSec(false)
    setConfirmRotate(false)
    if (!res.ok) {
      const t = describeApiFailure(res.error, 'Could not rotate the webhook secret')
      toast.error(t.title, t.description)
      setRotateError(t.description)
      return
    }
    setRotateError(null)
    setIssuedSecret(res.data?.webhook_secret ?? null)
    toast.success('Webhook secret rotated', 'A new one-time secret has been generated. Update it in GitHub now.')
  }

  if (loading) {
    return (
      <Card className="p-3">
        <div className="h-4 w-40 rounded bg-surface-overlay animate-pulse" />
      </Card>
    )
  }

  const use = stats ? codeIndexUseOf(stats.code_index_use, stats.codebase_index_enabled) : 'none'
  // Also a repo added by hand, which never set the setting; a repo that is switched off is off, whatever it says.
  const enabled = use === 'repo' || (use === 'unknown' && !!stats?.codebase_index_enabled)
  const hasFiles = stats ? indexedChunks(stats) > 0 : false
  // No connected repo, but files sent with `mushi index`: diagnoses read them.
  const uploaded = use === 'upload'
  const goesOn = enabled && stats ? goesOnLine(stats) : null
  // "Still filling, the hourly sweep adds more" and the line above say the same: one of them.
  const coverageCallout = stats?.coverage && !(goesOn && stats.coverage.state === 'filling') ? coverageView(stats.coverage, stats.file_cap).callout : null

  return (
    <Card className="p-3 space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h4 className="text-xs font-semibold text-fg">Codebase indexing</h4>
          {use === 'unknown'
            ? <Badge tone="warn">Not checked</Badge>
            : enabled
              ? <Badge tone="ok">On</Badge>
              : uploaded
                ? <Badge tone="ok">Uploaded code</Badge>
                : <Badge tone="warn">Off</Badge>}
          {enabled && !hasFiles && (
            <ResultChip tone="running">{`Indexing${ELLIPSIS}`}</ResultChip>
          )}
        </div>
        <div className="flex items-center gap-1.5">
          {enabled && stats?.has_webhook_secret && (
            <>
              {rotateError && (
                <span className="text-2xs text-danger">{rotateError}</span>
              )}
              <Btn kind="destructive" glyph="key"
                variant="ghost"
                size="sm"
                onClick={() => setConfirmRotate(true)}
                loading={rotatingSec}
                disabled={!canManage}
                title={canManage ? undefined : ADMIN_ONLY_HINT}
              >
                Rotate secret
              </Btn>
            </>
          )}
          {!editing && (
            <Btn kind="save"
              variant="ghost"
              size="sm"
              onClick={() => setEditing(true)}
              disabled={!canManage}
              title={canManage ? undefined : ADMIN_ONLY_HINT}
            >
              {enabled ? 'Reconfigure' : uploaded ? 'Connect a repo' : 'Enable'}
            </Btn>
          )}
        </div>
      </div>

      <HelpNote>
        Lets the fix agent read your repo&apos;s real files instead of guessing. Without a connected
        repo, a fix attempt can only leave notes on what to look at. While a repo&apos;s indexing is off, a fix still reads
        the files it may change straight from GitHub.
      </HelpNote>
      {uploaded && (
        <p className="text-xs text-fg-secondary" data-testid="codebase-uploaded">
          Diagnoses read the files you sent with <code className="font-mono">mushi index</code>. Send them again after bigger
          changes.
        </p>
      )}

      {/* What gets indexed disclosure */}
      <details className="text-2xs text-fg-muted">
        <summary className="cursor-pointer select-none hover:text-fg-secondary transition-opacity">
          What gets indexed?
        </summary>
        <div className="mt-1.5 pl-2 border-l border-edge-subtle space-y-1">
          <p>
            <span className="font-medium text-fg-secondary">Supported extensions: </span>
            {SUPPORTED_EXTENSIONS.map(ext => (
              <code key={ext} className="font-mono bg-surface-overlay px-0.5 rounded-sm mr-1">
                .{ext}
              </code>
            ))}
          </p>
          {stats && (
            <p>
              <span className="font-medium text-fg-secondary">File limit: </span>
              {stats.file_cap.toLocaleString()} files on {stats.plan_id ? `the ${stats.plan_id} plan` : 'this project'}.{' '}
              {fileCapHint(stats.file_cap_source)} Each sweep fetches a batch of files, and the hourly sweep
              continues until the repo or the limit is covered.
              {stats.at_file_cap && (
                <span className="text-warn ml-1">
                  {WARNING_SIGN} Limit reached {EM_DASH} some files were not indexed. Add a path filter to narrow the scope.
                </span>
              )}
            </p>
          )}
          {stats?.push_webhook_path && (
            <p data-testid="codebase-push-webhook">
              <span className="font-medium text-fg-secondary">Push indexing with a Personal Access Token: </span>
              in GitHub, open the repo&apos;s Settings {EM_DASH} Webhooks and add{' '}
              <code className="font-mono bg-surface-overlay px-0.5 rounded-sm wrap-anywhere">{`${RESOLVED_EXTERNAL_API_URL}${stats.push_webhook_path}`}</code>{' '}
              with content type <code className="font-mono bg-surface-overlay px-0.5 rounded-sm">application/json</code>, the
              webhook secret from this card, and the <span className="font-medium">Pushes</span> and{' '}
              <span className="font-medium">Check runs</span> events. Each push to the default branch then re-indexes the
              changed files. The GitHub App does this without a webhook.
            </p>
          )}
          {Object.keys(stats?.language_distribution ?? {}).length > 0 && (
            <div>
              <span className="font-medium text-fg-secondary">Languages indexed: </span>
              <LanguageSparkline distribution={stats?.language_distribution ?? {}} />
            </div>
          )}
        </div>
      </details>

      {githubAccess?.state === 'repo_no_access' && (
        <p className="flex items-start gap-1.5 text-xs text-warn-foreground" role="status" data-testid="codebase-access-missing">
          <span aria-hidden="true">{WARNING_SIGN}</span>
          <span>
            {githubAccessMissingSentence(githubAccess.repo)}{' '}
            <a href="#connect-github" className="font-medium underline underline-offset-2">Finish connecting</a>
          </span>
        </p>
      )}

      {stats?.repo_url && (
        <DetailRows items={buildStatsRows(stats, hasFiles, githubAccess)} />
      )}

      {goesOn && (
        <p className={`rounded ${CHIP_TONE.info} px-2 py-1.5 text-xs`} data-testid="codebase-goes-on">{goesOn}</p>
      )}

      {enabled && hasFiles && coverageCallout && (
        <div
          className={`flex items-start gap-2 rounded ${coverageCallout.tone === 'warn' ? CHIP_TONE.warn : CHIP_TONE.info} px-2 py-1.5 text-2xs`}
          data-testid="codebase-coverage-callout"
        >
          {coverageCallout.tone === 'warn' && <span aria-hidden="true">{WARNING_SIGN}</span>}
          <span>{coverageCallout.text}</span>
        </div>
      )}

      <AutofixToggleRow
        enabled={autofixEnabled}
        saving={autofixSaving}
        canToggle={autofixCanToggle}
        onToggle={(next) => void toggleAutofix(next)}
        codebaseReady={(enabled || uploaded) && hasFiles}
      />

      {editing && (
        <div className="space-y-2 pt-1 border-t border-edge-subtle">
          {/* GitHub App is the preferred auth path — fewer permissions, no expiry */}
          <GitHubAppInstallButton
            projectId={projectId}
            hasInstallation={!!stats?.installation_id}
          />
          <GitHubPatDisclosure>
            <div className="grid grid-cols-2 gap-2">
              <Input
                label="GitHub App install ID (manual)"
                placeholder="e.g. 78245120"
                value={installationId}
                onChange={(e) => setInstallationId(e.currentTarget.value)}
              />
            </div>
          </GitHubPatDisclosure>
          <Input
            label="GitHub repo URL"
            placeholder="e.g. https://github.com/your-org/your-repo"
            value={repoUrl}
            onChange={(e) => setRepoUrl(e.currentTarget.value)}
          />
          <div className="grid grid-cols-2 gap-2">
            <Input
              label="Default branch"
              placeholder="main"
              value={branch}
              onChange={(e) => setBranch(e.currentTarget.value)}
            />
          </div>
          <div>
            <Input
              label="Path filter (advanced, optional)"
              placeholder="e.g. src/**, apps/*/src/**"
              value={pathGlobs}
              onChange={(e) => setPathGlobs(e.currentTarget.value)}
            />
            <div className="flex flex-wrap gap-1 mt-1">
              {PATH_GLOB_PRESETS.map(preset => {
                const globs = pathGlobs.split(',').map(s => s.trim()).filter(Boolean)
                return (
                  <FilterChip
                    key={preset}
                    label={preset}
                    active={globs.includes(preset)}
                    onClick={() => setPathGlobs(p => p ? `${p}, ${preset}` : preset)}
                    hint={`Add ${preset} to path filter`}
                  />
                )
              })}
            </div>
            <HelpNote className="mt-1">
              Comma-separated glob patterns. Leave blank to index all supported extensions.
              Use presets above to quickly add common source directories.
            </HelpNote>
          </div>
          <p className="text-xs text-fg-muted">
            Leave the install ID blank to fall back to the project&apos;s GitHub PAT.
          </p>
          {enableError && (
            <ErrorAlert title="Enable failed" message={enableError} />
          )}
          <div className="flex items-center justify-end gap-2">
            <Btn kind="quiet" variant="cancel" size="sm" onClick={() => setEditing(false)} disabled={saving}>Cancel</Btn>
            <Btn kind="run" variant="primary" size="sm" onClick={() => void enable()} loading={saving}>
              {enabled ? 'Save & re-sweep' : 'Index now'}
            </Btn>
          </div>
        </div>
      )}

      {confirmRotate && (
        <ConfirmDialog confirmKind="destructive"
          title="Rotate the GitHub webhook secret?"
          body="The old secret stops working at once: push indexing and CI check-run updates fail until you paste the new secret into your GitHub repo's webhook settings. This is the same secret the GitHub card uses. The new one is shown only once."
          confirmLabel="Rotate secret"
          cancelLabel="Keep current secret"
          tone="danger"
          loading={rotatingSec}
          onConfirm={() => void rotateSecret()}
          onCancel={() => {
            if (!rotatingSec) setConfirmRotate(false)
          }}
        />
      )}
      {issuedSecret && (
        <WebhookSecretReveal secret={issuedSecret} onDismiss={() => setIssuedSecret(null)} />
      )}
    </Card>
  )
}

/** Mini horizontal bar chart of language distribution. */
function LanguageSparkline({ distribution }: { distribution: Record<string, number> }) {
  const total = Object.values(distribution).reduce((a, b) => a + b, 0)
  if (total === 0) return null
  return (
    <div className="flex items-center gap-1 flex-wrap mt-0.5">
      {Object.entries(distribution)
        .slice(0, 8)
        .map(([lang, count]) => {
          const langColor = langVizColor(lang)
          return (
          <span
            key={lang}
            className="inline-flex items-center gap-1 rounded-full px-1.5 py-px text-2xs"
            style={{
              backgroundColor: `color-mix(in oklch, ${langColor} 13%, transparent)`,
              color: langColor,
              border: `1px solid color-mix(in oklch, ${langColor} 27%, transparent)`,
            }}
            title={`${count} files`}
          >
            <span
              className="inline-block h-1.5 w-1.5 rounded-full"
              style={{ backgroundColor: langColor }}
            />
            {lang} {Math.round((count / total) * 100)}%
          </span>
        )})}
    </div>
  )
}

function AutofixToggleRow({
  enabled,
  saving,
  canToggle,
  onToggle,
  codebaseReady,
}: {
  enabled: boolean | null
  saving: boolean
  /** From GET /autofix `can_toggle`: the API refuses anyone but an owner or admin. */
  canToggle: boolean
  onToggle: (next: boolean) => void
  codebaseReady: boolean
}) {
  const isOn = enabled === true
  return (
    <div className="flex items-start justify-between gap-3 pt-2 border-t border-edge-subtle">
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2">
          <span className="text-xs font-semibold text-fg">Automatic fixes</span>
          <Badge tone={isOn ? 'ok' : 'warn'}>
            {enabled == null ? '\u2014' : isOn ? 'On' : 'Off'}
          </Badge>
        </div>
        <HelpNote className="mt-0.5">
          Whether Mushi Mushi starts fixes for sorted bugs. Turn it off to pause every fix button without
          removing your GitHub or AI keys.
        </HelpNote>
        {enabled != null && !canToggle && (
          <HelpNote className="mt-0.5">
            Only a project owner or admin can turn autofix on or off. Ask one of them to change it.
          </HelpNote>
        )}
        {!codebaseReady && isOn && (
          <p className="text-xs text-warn mt-0.5">
            Heads up: codebase indexing isn&apos;t finished yet {EM_DASH} fixes will be skipped with
            a &ldquo;no relevant code&rdquo; result until the sweep completes.
          </p>
        )}
      </div>
      <Toggle
        ariaLabel="Toggle autofix dispatcher"
        checked={isOn}
        onChange={onToggle}
        disabled={saving || enabled == null || !canToggle}
      />
    </div>
  )
}

function WebhookSecretReveal({ secret, onDismiss }: { secret: string; onDismiss: () => void }) {
  const toast = useToast()
  const [copied, setCopied] = useState(false)
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(secret)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
      toast.success('Webhook secret copied', 'Paste into GitHub \u2192 Settings \u2192 Webhooks \u2192 Secret')
    } catch {
      toast.error('Clipboard blocked', 'Select the text and copy manually.')
    }
  }
  return (
    <div className="mt-2 pt-2 border-t border-edge-subtle bg-warn-muted/20 rounded-sm px-3 pb-2">
      <div className="text-2xs text-warn font-semibold mb-2">
        {WARNING_EMOJI} One-time webhook secret {EM_DASH} copy now, will not be shown again
      </div>
      <pre className="mushi-code-block mushi-code-body font-mono text-xs text-fg px-2 py-1 rounded-sm block whitespace-pre-wrap wrap-anywhere select-all">
        {secret}
      </pre>
      <div className="mt-2 flex items-center gap-2">
        <CopyButton
          onCopy={copy}
          copied={copied}
          label="Copy webhook secret"
          copiedLabel="Webhook secret copied"
        />
        <Btn kind="quiet" variant="cancel" size="sm" onClick={onDismiss}>I&apos;ve stored it {EM_DASH} hide</Btn>
        <a
          href="https://docs.github.com/en/webhooks/using-webhooks/validating-webhook-deliveries"
          target="_blank"
          rel="noreferrer"
          className="text-2xs text-accent hover:underline ml-auto"
        >
          How GitHub validates this →
        </a>
      </div>
    </div>
  )
}
