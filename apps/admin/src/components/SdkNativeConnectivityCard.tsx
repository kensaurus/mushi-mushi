/**
 * FILE: apps/admin/src/components/SdkNativeConnectivityCard.tsx
 * PURPOSE: Diagnose and one-click-fix "SDK CI secrets missing — banner disabled
 *          in downloaded app" — the exact class of misconfiguration that caused
 *          the glot.it Capacitor banner to never appear in Play/App Store builds.
 *
 * Data flow:
 *   1. Fetches GET /v1/admin/projects/:id/sdk-diagnostics (authoritative CI check
 *      + heartbeat telemetry + config flags) on mount.
 *   2. Shows a status badge (healthy / ci-secret-missing / native-never-seen /
 *      banner-disabled / unknown).
 *   3. Primary CTA: POST /v1/admin/projects/:id/sync-ci-secrets — mints a fresh
 *      project-scoped API key and writes the required env vars into GitHub
 *      Actions as secrets/variables via the sealed-box flow.
 *   4. Fallback CTA: shows copy-pastable `gh secret set` / `gh variable set`
 *      commands when no GitHub token is available (or when GitHub returns 403).
 *   5. Always surfaces the freshly-minted raw API key once so the user can save
 *      it manually.
 *
 * Used by: ConnectPage (native CI section)
 */

import { useEffect, useRef, useState } from 'react'
import { Card, Btn, Tooltip, CopyButton, Badge } from './ui'
import { IconAlertTriangle, IconCheck, IconGit, IconKey, IconRefresh } from './icons'
import { apiFetch } from '../lib/supabase'
import { mayManageActiveOrg } from '../lib/orgPermissions'
import { useEntitlements } from '../lib/useEntitlements'
import { useCiSecretSync } from '../lib/useCiSecretSync'
import { ConfirmDialog } from './ConfirmDialog'
import { RESOLVED_EXTERNAL_API_URL } from '../lib/env'
import { docsUrl } from '../lib/docsUrl'
import { describeActionError } from '../lib/actionError'
import { sdkCiStatusMeta, type SdkDiagnosticsResult, type SdkDiagnosticStatus } from '../lib/sdkCiSecrets'
import { repoFullName } from '../lib/githubConnect'
import { bundlerKindForFramework, mushiEnvVarsForBundler, mushiEnvVarsForProject } from '../lib/projectMushiEnv'
import { CHIP_TONE, runStatusChipTone } from '../lib/chipTone'
import { HelpNote } from './ui/HelpNote'

// ---------------------------------------------------------------------------
// Status visual helpers
// ---------------------------------------------------------------------------

const STATUS_ICON: Record<SdkDiagnosticStatus, React.ReactNode> = {
  healthy: <IconCheck className="h-4 w-4 text-ok shrink-0" aria-hidden />,
  'ci-secret-missing': <IconAlertTriangle className="h-4 w-4 text-danger-foreground shrink-0" aria-hidden />,
  'native-never-seen': <IconAlertTriangle className="h-4 w-4 text-warn shrink-0" aria-hidden />,
  'banner-disabled': <IconAlertTriangle className="h-4 w-4 text-warn shrink-0" aria-hidden />,
  unknown: <IconRefresh className="h-4 w-4 text-fg-muted shrink-0" aria-hidden />,
}

const STATUS_CHIP_CLASS: Record<SdkDiagnosticStatus, string> = {
  healthy: runStatusChipTone('healthy'),
  'ci-secret-missing': CHIP_TONE.danger,
  'native-never-seen': CHIP_TONE.warn,
  'banner-disabled': CHIP_TONE.warn,
  unknown: CHIP_TONE.neutral,
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export interface SdkNativeConnectivityCardProps {
  projectId: string
  projectSlug?: string | null
}

export function SdkNativeConnectivityCard({ projectId, projectSlug }: SdkNativeConnectivityCardProps) {
  const [diag, setDiag] = useState<SdkDiagnosticsResult | null>(null)
  const [loading, setLoading] = useState(true)
  const [fetchError, setFetchError] = useState<string | null>(null)
  const [showFallback, setShowFallback] = useState(false)
  const [showRawKey, setShowRawKey] = useState(false)
  const [showPlaybook, setShowPlaybook] = useState(false)
  // Sync writes GitHub and then revokes the previous CI key: confirm first (QA bug 30).
  const [confirmSync, setConfirmSync] = useState(false)
  const diagRef = useRef(false)

  const { state: syncState, sync, reset } = useCiSecretSync(projectId)

  // Fetch diagnostics on mount + after a successful sync.
  useEffect(() => {
    if (diagRef.current) return
    diagRef.current = true

    let cancelled = false
    async function load() {
      setLoading(true)
      setFetchError(null)
      const res = await apiFetch<SdkDiagnosticsResult>(`/v1/admin/projects/${projectId}/sdk-diagnostics`)
      if (cancelled) return
      if (res.ok && res.data) {
        setDiag(res.data)
      } else {
        setFetchError(describeActionError(res.error, 'Could not check this project\u2019s native build setup. Retry in a moment.'))
      }
      setLoading(false)
    }

    void load()
    return () => {
      cancelled = true
      // Reset so re-mounts (StrictMode double-invoke, projectId changes) can re-fetch.
      diagRef.current = false
    }
  }, [projectId])

  // Re-fetch after a successful sync so the status updates.
  const prevSyncStatus = useRef(syncState.status)
  useEffect(() => {
    const prev = prevSyncStatus.current
    prevSyncStatus.current = syncState.status
    if (prev !== 'idle' && (syncState.status === 'ok' || syncState.status === 'partial')) {
      diagRef.current = false
      setLoading(true)
      apiFetch<SdkDiagnosticsResult>(`/v1/admin/projects/${projectId}/sdk-diagnostics`).then((res) => {
        if (res.ok && res.data) setDiag(res.data)
        setLoading(false)
      })
    }
  }, [syncState.status, projectId])

  // The server read the repo's package.json: its stack beats the slug guess
  // (an Expo, Vite, or Nuxt app used to be told to add NEXT_PUBLIC_* names,
  // and a Next app used to be told to add bare MUSHI_* names). An unknown
  // stack gets the NEXT_PUBLIC_ names (ADR 0072: never a guess from the app's name).
  const detectedKind = diag?.stackSource === 'repo' ? bundlerKindForFramework(diag.stack) : 'none'
  const envVars = detectedKind === 'none'
    ? mushiEnvVarsForProject()
    : mushiEnvVarsForBundler(detectedKind)
  const status: SdkDiagnosticStatus = diag?.status ?? 'unknown'
  const meta = sdkCiStatusMeta(status, diag?.hasGithubToken ?? false, projectSlug, {
    nativeEverSeen: diag?.nativeEverSeen ?? false,
    launcherMode: diag?.launcherMode ?? null,
    env: envVars,
  })

  // Determine fallback commands to display (from sync result or diag).
  const fallback = syncState.fallback ?? null
  const minted = syncState.rawKey ? { rawKey: syncState.rawKey, prefix: syncState.keyPrefix } : null

  // Writing the secrets makes a new key: for the app's owners and admins.
  const mayManage = mayManageActiveOrg(useEntitlements().projectRole)
  const isSyncing = syncState.status === 'syncing'
  const syncDone = syncState.status === 'ok' || syncState.status === 'partial'
  // GitHub took none of the values (a rate limit, an archived repo): not a success.
  const nothingWritten = syncDone && !syncState.written?.length && !!syncState.failed?.length
  const syncFailed = ['forbidden', 'no-repo', 'failed'].includes(syncState.status)

  return (
    <Card>
      <div className="p-4 space-y-4">
        {/* Header — dynamic headline matches SdkHealthSummary voice */}
        <div className="flex flex-wrap items-start gap-3">
          <IconGit className="h-5 w-5 text-fg-muted shrink-0 mt-0.5" aria-hidden />
          <div className="min-w-0 flex-1 space-y-1">
            {!loading && diag ? (
              <>
                <p className="text-sm font-medium text-fg">{meta.headline}</p>
                <p className="text-xs text-fg-muted">{meta.subtitle}</p>
              </>
            ) : (
              <>
                <p className="text-sm font-medium text-fg">Checking native build setup…</p>
                <p className="text-xs text-fg-muted">
                  Verifying GitHub Actions secrets for{' '}
                  <span className="font-medium">{envVars.stackLabel}</span> builds.{' '}
                  <a
                    href={docsUrl(envVars.stackLabel.startsWith('Expo') ? '/sdks/react-native' : '/sdks/capacitor')}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="underline underline-offset-2 hover:text-fg focus-visible:ring-2 focus-visible:ring-focus"
                  >
                    Docs →
                  </a>
                </p>
              </>
            )}
          </div>
          {!loading && diag && (
            <Badge
              className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium shrink-0 ${STATUS_CHIP_CLASS[status]}`}
              role="status"
            >
              {STATUS_ICON[status]}
              {meta.chipLabel}
            </Badge>
          )}
          {loading && (
            <span className="inline-flex items-center gap-1.5 text-xs text-fg-muted shrink-0" aria-busy="true">
              <span className="h-3 w-3 shrink-0 rounded-full border-2 border-current/30 border-t-current motion-safe:animate-spin" aria-hidden />
              Checking…
            </span>
          )}
        </div>

        {/* Error state */}
        {fetchError && !loading && (
          <p className="text-xs text-danger-foreground">{fetchError}</p>
        )}

        {/* Diagnosis detail — missing vars only; playbook holds fix steps */}
        {!loading && diag && status !== 'healthy' && diag.missingVars && diag.missingVars.length > 0 && (
          <Card  className="p-3 text-xs space-y-1.5">
            <p className="text-fg-muted">Missing from GitHub Actions:</p>
            <ul className="space-y-0.5">
              {diag.missingVars.map((v) => (
                <li key={v}>
                  <code className={`font-mono text-2xs ${CHIP_TONE.neutral} text-danger-foreground rounded px-1 py-px`}>
                    {v}
                  </code>
                </li>
              ))}
            </ul>
          </Card>
        )}

        {!loading && diag && meta.playbookSteps.length > 0 && status !== 'healthy' && (
          <div className="space-y-2">
            <button
              type="button"
              className="flex w-full items-center gap-1.5 text-xs font-medium text-fg-secondary hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
              onClick={() => setShowPlaybook((v) => !v)}
              aria-expanded={showPlaybook}
            >
              <span className="text-fg-faint" aria-hidden>{showPlaybook ? '▴' : '▾'}</span>
              How to fix
            </button>
            {showPlaybook && (
              <ol className="list-decimal pl-4 space-y-1.5 text-2xs text-fg-secondary">
                {meta.playbookSteps.map((step) => (
                  <li key={step}>{step}</li>
                ))}
              </ol>
            )}
          </div>
        )}

        {/* Healthy summary */}
        {!loading && diag && status === 'healthy' && (
          <div className={`flex items-center gap-2 rounded-sm px-3 py-2 text-xs ${CHIP_TONE.ok}`}>
            <IconCheck className="h-3.5 w-3.5 shrink-0" aria-hidden />
            <span>{meta.subtitle}</span>
          </div>
        )}

        {/* Sync result */}
        {syncDone && (
          <div className={`rounded-sm px-3 py-2 text-xs space-y-1 ${nothingWritten ? CHIP_TONE.warn : CHIP_TONE.ok}`}>
            <p className="font-medium">
              {syncState.written && syncState.written.length > 0
                ? `Written to GitHub: ${syncState.written.join(', ')}`
                : nothingWritten
                  ? 'Nothing was written to GitHub.'
                  : 'Sync complete (all vars already present or written).'}
            </p>
            {syncState.failed && syncState.failed.length > 0 && (
              <p className="text-warn-foreground">
                {nothingWritten ? '' : 'Partial: '}{syncState.failed.map((f) => f.name).join(', ')} could not be written.{' '}
                {[...new Set(syncState.failed.map((f) => f.reason))].join(' ')}{' '}
                Use the copy commands below.
              </p>
            )}
            {syncState.priorKeysRevoked === null ? (
              <p className="text-warn-foreground">
                The previous CI key could not be revoked and still works. Revoke it under Manage apps →
                Your apps → Keys once your new store build ships.
              </p>
            ) : syncState.priorKeysRevoked && syncState.priorKeysRevoked.length > 0 ? (
              <p>
                Revoked the previous CI key{syncState.priorKeysRevoked.length === 1 ? '' : 's'}{' '}
                {syncState.priorKeysRevoked.map((p) => `${p}…`).join(', ')}. Ship a new store build so
                installed apps pick up the new key.
              </p>
            ) : (
              <p>The previous CI key was left active because the new key was not written to GitHub.</p>
            )}
          </div>
        )}

        {/* Forbidden / no-repo result → show guided fallback */}
        {(syncFailed) && syncState.errorMessage && (
          <div className={`rounded-sm px-3 py-2 text-xs ${CHIP_TONE.warn}`}>
            <p className="font-medium">
              {syncState.errorCode === 'GH_SECRETS_FORBIDDEN'
                ? 'GitHub returned 403 — write permission denied.'
                : syncState.errorCode === 'NO_GITHUB_REPO' || syncState.errorCode === 'GH_NO_TOKEN'
                  ? 'No GitHub repo or token configured for this project.'
                  : syncState.errorMessage}
            </p>
            {syncState.errorCode === 'GH_SECRETS_FORBIDDEN' && (
              <p className="mt-1 text-fg-muted">
                Auto-write requires a fine-grained PAT with{' '}
                <strong className="font-medium">Actions secrets: Read and write</strong> stored in
                Integrations → GitHub. The Mushi Mushi GitHub App only has{' '}
                <code className="font-mono">Contents: write</code> and{' '}
                <code className="font-mono">Pull requests: write</code> — it does not have{' '}
                <code className="font-mono">Secrets: write</code>. To enable true auto-write, either
                add a fine-grained PAT in{' '}
                <strong className="font-medium">Integrations → GitHub</strong>, or use the
                manual commands below.
              </p>
            )}
            {syncState.errorCode !== 'GH_SECRETS_FORBIDDEN' && (
              <p className="mt-1 text-fg-muted">
                Use the manual commands below to set secrets in your terminal.
              </p>
            )}
          </div>
        )}

        {/* Freshly minted key — show once */}
        {minted && (
          <Card  className="px-3 py-2 space-y-1.5">
            <p className="text-xs font-medium text-fg-secondary flex items-center gap-1.5">
              <IconKey className="h-3.5 w-3.5 text-warn" aria-hidden />
              New API key minted — copy it now
            </p>
            {showRawKey ? (
              <div className="flex items-center gap-2">
                <code className={`flex-1 min-w-0 truncate rounded ${CHIP_TONE.neutral} px-2 py-1 font-mono text-2xs`}>
                  {minted.rawKey}
                </code>
                <CopyButton value={minted.rawKey ?? ''} label="Copy API key" copiedLabel="Copied" size="sm" />
              </div>
            ) : (
              <div className="flex items-center gap-2">
                <code className={`flex-1 min-w-0 truncate rounded ${CHIP_TONE.neutral} px-2 py-1 font-mono text-2xs`}>
                  {minted.prefix}…<span className="opacity-40">{'█'.repeat(24)}</span>
                </code>
                <Btn kind="open" size="sm" variant="ghost" onClick={() => setShowRawKey(true)}>
                  Reveal
                </Btn>
              </div>
            )}
            <p className="text-xs text-fg-faint">
              This is the only time the full key is shown. It has already been written to
              GitHub Actions if the sync succeeded. Store it securely.
            </p>
          </Card>
        )}

        {/* Fallback commands */}
        {(fallback || (syncFailed && diag) || (showFallback && diag)) && (
          <div className="space-y-2">
            <button
              type="button"
              className="flex w-full items-center gap-1.5 text-xs text-fg-muted hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
              onClick={() => setShowFallback((v) => !v)}
              aria-expanded={showFallback}
            >
              <span className="text-fg-faint" aria-hidden>{showFallback ? '▴' : '▾'}</span>
              {showFallback ? 'Hide' : 'Show'} manual setup commands
            </button>

            {showFallback && fallback && (
              <Card  className="space-y-2 p-3">
                <p className="text-xs font-medium text-fg-secondary">
                  Run these commands in your terminal (requires{' '}
                  <a
                    href="https://cli.github.com"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="underline underline-offset-2"
                  >
                    gh CLI
                  </a>
                  ):
                </p>
                <div className="space-y-1.5">
                  {fallback.commands.map((cmd) => (
                    <div key={cmd} className="flex items-center gap-2">
                      <code className={`flex-1 min-w-0 truncate rounded ${CHIP_TONE.neutral} px-2 py-1 font-mono text-2xs`}>
                        {cmd}
                      </code>
                      <CopyButton value={cmd} label="Copy command" copiedLabel="Copied" size="sm" />
                    </div>
                  ))}
                </div>
                {fallback.envBlock && (
                  <div className="space-y-1">
                    <p className="text-xs text-fg-muted">
                      Add to your CI workflow <code className="font-mono">env:</code> block:
                    </p>
                    <div className="flex items-start gap-2">
                      <pre
                        tabIndex={0}
                        role="region"
                        aria-label="CI env block"
                        className="mushi-code-block mushi-code-body flex-1 min-w-0 overflow-x-auto rounded px-2 py-1.5 font-mono text-2xs text-fg leading-relaxed whitespace-pre focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                      >
                        {fallback.envBlock}
                      </pre>
                      <CopyButton value={fallback.envBlock} label="Copy env block" copiedLabel="Copied" size="sm" />
                    </div>
                  </div>
                )}
                <p className="text-xs text-fg-faint">
                  After setting secrets, trigger a new native build (CI push) to bake them in.
                  OTA updates cannot retrofit secrets into an already-installed store binary.
                </p>
              </Card>
            )}

            {showFallback && !fallback && diag && (
              <FallbackCommandsFromDiag
                repoUrl={diag.repoUrl ?? null}
                projectId={projectId}
                projectSlug={projectSlug}
                requiredVars={diag.requiredVars}
                missingVars={diag.missingVars ?? diag.requiredVars}
                // The endpoint this console talks to, so a self-hosted install
                // never points native builds at Mushi Cloud (QA bug 139).
                endpoint={RESOLVED_EXTERNAL_API_URL}
              />
            )}
          </div>
        )}

        {/* CTAs */}
        {!mayManage && diag && status !== 'healthy' ? <p className="text-xs text-fg-secondary">An owner or admin of this app sets this up.</p> : null}
        {mayManage && <div className="flex flex-wrap items-center gap-2 pt-1">
          {status === 'banner-disabled' ? (
            <Btn kind="open" to="/projects" size="sm" variant="primary">
                {meta.cta}
              </Btn>
          ) : (
            <Tooltip
              content={
                !diag?.hasGithubToken
                  ? 'No GitHub token stored — use the manual commands instead.'
                  : 'Mints a fresh API key and writes it directly to your GitHub Actions secrets.'
              }
              side="top"
            >
              <Btn kind={diag?.hasGithubToken ? 'send' : 'open'} glyph={diag?.hasGithubToken ? (syncDone ? 'refresh' : 'plane') : 'down'}
                size="sm"
                variant="primary"
                loading={isSyncing}
                disabled={!diag}
                onClick={() => {
                  // Without a GitHub token the button says "Copy setup commands":
                  // open them instead of sitting disabled (QA bug 141).
                  if (!diag?.hasGithubToken) {
                    setShowFallback(true)
                    return
                  }
                  setConfirmSync(true)
                }}
              >
                {meta.cta}
              </Btn>
            </Tooltip>
          )}

          {diag?.hasGithubToken && (diag?.repoUrl || fallback) && !showFallback && status !== 'banner-disabled' && (
            <Btn kind="open"
              size="sm"
              variant="ghost"
              onClick={() => setShowFallback(true)}
            >
              {hasGithubTokenFallbackLabel(diag?.hasGithubToken ?? false)}
            </Btn>
          )}
        </div>}

        {confirmSync && diag && (
          <ConfirmDialog confirmKind="send"
            title="Write new CI secrets to GitHub?"
            body={
              'Mushi Mushi creates a new SDK key and writes it to GitHub Actions. Only after GitHub accepts it does Mushi Mushi ' +
              'revoke the previous CI key. Store builds already installed with the old key stop sending bug reports ' +
              'until you ship a new build.'
            }
            details={
              <ul className="list-disc space-y-0.5 pl-4">
                <li>
                  Repo: <code>{repoLabel(diag.repoUrl)}</code>
                </li>
                <li>
                  Writes: <code>{diag.requiredVars.join(', ')}</code>
                </li>
                <li>Revokes: older keys labelled ci-auto, once the new key is in GitHub</li>
              </ul>
            }
            confirmLabel="Write secrets"
            tone="danger"
            onCancel={() => setConfirmSync(false)}
            onConfirm={() => {
              setConfirmSync(false)
              reset()
              setShowFallback(false)
              setShowRawKey(false)
              void sync()
            }}
          />
        )}

        {/* Required env vars hint */}
        {diag && (
          <p className="text-xs text-fg-faint">
            Required vars for{' '}
            <span className="font-medium">{envVars.stackLabel}</span>:{' '}
            {diag.requiredVars.map((v, i) => (
              <span key={v}>
                <code className="font-mono">{v}</code>
                {i < diag.requiredVars.length - 1 && ', '}
              </span>
            ))}
          </p>
        )}
      </div>
    </Card>
  )
}

// ---------------------------------------------------------------------------
// Inline fallback commands when no sync has been run yet
// ---------------------------------------------------------------------------

function repoLabel(repoUrl: string | null | undefined): string {
  if (!repoUrl) return 'no repo linked'
  return repoFullName(repoUrl) ?? repoUrl
}

function hasGithubTokenFallbackLabel(hasToken: boolean): string {
  return hasToken ? 'Show manual commands' : 'Copy setup commands'
}

function FallbackCommandsFromDiag({
  repoUrl,
  requiredVars,
  missingVars,
  projectId,
  projectSlug: _slug,
  endpoint,
}: {
  repoUrl: string | null
  requiredVars: string[]
  missingVars: string[]
  projectId: string
  projectSlug?: string | null
  endpoint: string
}) {
  const repo = repoFullName(repoUrl) ?? repoUrl ?? 'your-org/your-repo'
  const relevant = missingVars.length > 0 ? missingVars : requiredVars

  // Build simple commands — user must supply the API key value manually here
  // since we haven't minted one (no sync run yet).
  const commands = relevant.map((name) => {
    if (name.toLowerCase().includes('key')) {
      return `gh secret set ${name} --body "<your-mushi-api-key>" --repo ${repo}`
    }
    if (name.toLowerCase().includes('endpoint')) {
      return `gh variable set ${name} --body "${endpoint}" --repo ${repo}`
    }
    return `gh variable set ${name} --body "${projectId}" --repo ${repo}`
  })

  return (
    <Card  className="space-y-2 p-3">
      <p className="text-xs font-medium text-fg-secondary">Manual setup commands (no API key pre-filled):</p>
      {!repoUrl && (
        // Text walls round 3 regression: a step the commands need, so it stays on screen.
        <p className="text-xs text-fg-secondary">
          Replace <code>your-org/your-repo</code> with your repo, or link it under GitHub above.
        </p>
      )}
      <div className="space-y-1.5">
        {commands.map((cmd) => (
          <div key={cmd} className="flex items-center gap-2">
            <code className={`flex-1 min-w-0 truncate rounded ${CHIP_TONE.neutral} px-2 py-1 font-mono text-2xs`}>
              {cmd}
            </code>
            <CopyButton value={cmd} label="Copy" copiedLabel="Copied" size="sm" />
          </div>
        ))}
      </div>
      {/* Text walls round 3 regression: the step stays visible; the why opens behind the (i). */}
      <HelpNote lead={<>Until then, run these commands yourself.</>} className="text-2xs text-fg-secondary" label="Until when">With a GitHub token stored, "Sync CI secrets" mints a key and writes these for you.</HelpNote>
    </Card>
  )
}
