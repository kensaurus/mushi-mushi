/**
 * FILE: apps/admin/src/components/integrations/LinearIntegrationCard.tsx
 *
 * First-class Linear integration card with:
 * - OAuth "Connect Linear workspace" flow (redirects to /v1/admin/linear-oauth/authorize)
 * - API key fallback, the team for new issues, and the signing secret of the webhook
 *   a Linear workspace admin adds (our sign-in may not create one)
 * - Health sparkline (linear probe from integration-probes)
 * - Pause and Resume, like the other trackers
 * - "Disconnect" button (clears vault refs via DELETE /v1/admin/linear-oauth/disconnect)
 *
 * LinearIntegrationCard is a "first-class" card (like SlackIntegrationCard), not a
 * RoutingProviderCard — it controls OAuth tokens and the two-way sync/agent features,
 * not just outbound routing.
 */

import { useState } from 'react'
import { Btn, CopyButton, Input, SecretInput } from '../ui'
import { apiFetch } from '../../lib/supabase'
import { RESOLVED_EXTERNAL_API_URL } from '../../lib/env'
import { ConnectionStatus } from '../ui/ConnectionStatus'
import { connectionFromProbe } from '../../lib/integrationConnection'
import { useToast } from '../../lib/toast'
import { HealthSparkline } from './HealthSparkline'
import { ConfirmDialog } from '../ConfirmDialog'
import { describeApiFailure } from '../../lib/humanizeApiError'
import { ADMIN_ONLY_HINT } from '../../lib/orgPermissions'
import { LINEAR_PAUSED } from './connectionGridModel'
import { CardHead, usePauseFocus } from './cardParts'
import type { HealthRow } from './types'
import { Sign } from '../signal/Sign'

const WEBHOOK_URL = RESOLVED_EXTERNAL_API_URL.replace(/\/api$/, '/webhooks-linear')

interface Props {
  projectId: string | null
  /** Whether any Linear credentials are configured (OAuth or API key). */
  linearConnected: boolean
  /** Workspace display name from project_settings.linear_workspace_name. */
  workspaceName?: string | null
  /** The Linear team (its UUID) that new issues go to. Without it none can be opened. */
  teamId?: string | null
  /** The signing secret of a Linear webhook is stored, so Linear can tell us about its issues. */
  hearsFromLinear?: boolean
  /** The team paused Linear: no new issues, no changes to existing ones. */
  paused?: boolean
  onTogglePause?: () => void
  latestProbe?: HealthRow
  sparkline?: HealthRow[]
  onReload?: () => void
  /** Runs the live Linear probe (records a health row). */
  onTest?: () => void
  testing?: boolean
  /** False for members and viewers: connect, save and disconnect are owner/admin only. */
  canManage?: boolean
}

export function LinearIntegrationCard({
  projectId,
  linearConnected,
  workspaceName,
  teamId: initialTeamId,
  hearsFromLinear = false,
  paused: pausedRow = false,
  onTogglePause,
  latestProbe,
  sparkline = [],
  onReload,
  onTest,
  testing = false,
  canManage = true,
}: Props) {
  const toast = useToast()

  // Each can be saved on its own. A null team is untouched and shows the stored one.
  const [apiKey, setApiKey] = useState('')
  const [webhookSecret, setWebhookSecret] = useState('')
  const [teamDraft, setTeamDraft] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const changes: Record<string, string> = {}
  if (apiKey.trim()) changes.linear_api_key_ref = apiKey.trim()
  if (webhookSecret.trim()) changes.linear_webhook_secret_ref = webhookSecret.trim()
  if (teamDraft !== null && teamDraft.trim() !== (initialTeamId ?? '')) changes.linear_team_id = teamDraft.trim()
  const hasChanges = Object.keys(changes).length > 0

  // Disconnect
  const [disconnecting, setDisconnecting] = useState(false)
  const [confirmDisconnect, setConfirmDisconnect] = useState(false)

  // OAuth connect
  const [connecting, setConnecting] = useState(false)

  const probeStatus = latestProbe?.status

  const handleOAuthConnect = async () => {
    if (!projectId) return
    // Fetch the Linear authorize URL over an authenticated request (apiFetch
    // attaches the Bearer token + X-Mushi-Project-Id header), then navigate.
    // A direct window.location navigation to the jwtAuth-gated route can't send
    // the Authorization header and would 401 before reaching Linear.
    setConnecting(true)
    try {
      const res = await apiFetch<{ url: string }>('/v1/admin/linear-oauth/authorize', { cache: 'no-store' })
      if (res.ok && res.data?.url) {
        window.location.href = res.data.url
      } else {
        const t = describeApiFailure(res.error, 'Could not start Linear connection')
        toast.error(t.title, t.description)
        setConnecting(false)
      }
    } catch {
      toast.error('Could not start Linear connection')
      setConnecting(false)
    }
  }

  const handleSave = async () => {
    if (!hasChanges || !projectId) return
    setSaving(true)
    try {
      const res = await apiFetch(`/v1/admin/integrations/platform/linear`, {
        method: 'PUT',
        body: JSON.stringify(changes),
      })
      if (res.ok) {
        toast.success('Linear settings saved')
        setApiKey('')
        setWebhookSecret('')
        setTeamDraft(null)
        onReload?.()
      } else {
        const t = describeApiFailure(res.error, 'Could not save the Linear settings')
        toast.error(t.title, t.description)
      }
    } finally {
      setSaving(false)
    }
  }

  const handleDisconnect = async () => {
    if (!projectId) return
    setDisconnecting(true)
    try {
      const res = await apiFetch(`/v1/admin/linear-oauth/disconnect`, { method: 'DELETE' })
      if (res.ok) {
        toast.success('Linear disconnected', 'Credentials have been cleared.')
        setConfirmDisconnect(false)
        onReload?.()
      } else {
        const t = describeApiFailure(
          res.error,
          res.error?.code === 'SECRETS_NOT_DELETED' ? 'Some Linear keys are still stored' : 'Could not disconnect Linear',
        )
        toast.error(t.title, t.description)
      }
    } finally {
      setDisconnecting(false)
    }
  }

  const paused = linearConnected && pausedRow
  const { card, statusRow, press: togglePause } = usePauseFocus(paused, () => onTogglePause?.())
  const connection = paused
    ? { state: 'paused' as const, detail: LINEAR_PAUSED, raw: undefined, stale: undefined }
    : connectionFromProbe({ configured: linearConnected, probe: latestProbe })
  const probeFailing = latestProbe?.status === 'down' || latestProbe?.status === 'degraded'
  const connectionAction =
    connection.state === 'not_connected'
      ? canManage ? { label: 'Connect workspace', kind: 'send' as const, glyph: 'link' as const, external: true, onClick: () => void handleOAuthConnect() } : undefined
      : paused
        ? canManage && onTogglePause ? { label: 'Resume', kind: 'save' as const, glyph: 'play' as const, onClick: togglePause } : undefined
      : connection.state === 'attention' && probeFailing
        ? canManage ? { label: 'Reconnect', kind: 'send' as const, glyph: 'link' as const, external: true, onClick: () => void handleOAuthConnect() } : undefined
        : connection.state !== 'working' && onTest
          ? { label: connection.state === 'checking' ? 'Test now' : 'Test again', kind: 'run' as const, glyph: 'refresh' as const, onClick: onTest }
          : undefined

  return (
    <div
      ref={card}
      id="integrations-linear"
      className="layout-section space-y-4 scroll-mt-chrome"
    >
      <CardHead
        name="Linear"
        statusRef={statusRow}
        raw={connection.raw && connection.raw !== connection.detail ? connection.raw : undefined}
        note={linearConnected && workspaceName ? <p className="text-xs text-fg-secondary wrap-anywhere">Workspace: {workspaceName}</p> : null}
        status={
          <ConnectionStatus
            state={testing || connecting ? 'checking' : connection.state}
            label={connecting ? 'Connecting…' : testing ? 'Testing…' : undefined}
            stale={connection.stale}
            detail={testing || connecting ? undefined : connection.detail}
            action={testing || connecting ? undefined : connectionAction}
          />
        }
      >
        {!paused && sparkline.length > 0 && (
          <span
            className="hidden sm:flex"
            title={probeStatus ? `Linear health: ${probeStatus}` : undefined}
          >
            <HealthSparkline rows={sparkline} />
          </span>
        )}

        {/* The status line has Test only while a check is due. */}
        {linearConnected && onTest && connectionAction?.kind !== 'run' && (
          <Btn kind="run" glyph="refresh" type="button" variant="ghost" size="sm" onClick={onTest} disabled={testing} loading={testing}>
            Test
          </Btn>
        )}

        {/* While paused, the status line has Resume. */}
        {linearConnected && !paused && onTogglePause && (
          <Btn kind="save" glyph="pause" type="button" variant="ghost" size="sm" onClick={togglePause} disabled={!canManage} title={canManage ? undefined : ADMIN_ONLY_HINT} data-pause="">
            Pause
          </Btn>
        )}

        {linearConnected && (
          <Btn kind="destructive"
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setConfirmDisconnect(true)}
            disabled={!canManage}
            title={canManage ? undefined : ADMIN_ONLY_HINT}
          >
            Disconnect
          </Btn>
        )}

        {/* Not repeated when the status line already offers it; while paused, Resume is the way on. */}
        {linearConnected && !paused && connectionAction?.label !== 'Reconnect' && (
        <Btn external kind="send" glyph="link"
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => void handleOAuthConnect()}
          disabled={!projectId || connecting || !canManage}
          loading={connecting}
          title={canManage ? 'Reconnect to refresh permissions' : ADMIN_ONLY_HINT}
        >
          {connecting ? 'Connecting…' : 'Reconnect'}
        </Btn>
        )}
      </CardHead>

      {/* Connected features summary */}
      {linearConnected && (
        <div className="space-y-1 border-t border-rule-subtle pt-3 text-xs">
          <p className="font-medium text-fg">What Linear does for this project</p>
          <ul className="text-fg-secondary leading-relaxed space-y-0.5">
            {paused
              ? <li>Opens and completes no issues while it is paused</li>
              : <>
                  {initialTeamId
                    ? <li><Sign char="✓" className="text-ok" />{' '}Opens an issue for a new critical or high report</li>
                    : <li><Sign char="○" className="text-fg-secondary" />{' '}Cannot open issues yet: save the team ID below</li>}
                  <li><Sign char="✓" className="text-ok" />{' '}Completes the issue when its report is marked fixed</li>
                </>}
            {hearsFromLinear
              ? <li><Sign char="✓" className="text-ok" />{' '}Marks the report fixed when its issue is completed in Linear</li>
              : <li><Sign char="○" className="text-fg-secondary" />{' '}Does not hear about issues completed in Linear yet: add a webhook below</li>}
          </ul>
        </div>
      )}

      <details className="group">
        <summary className="cursor-pointer text-xs text-fg-tertiary hover:text-fg-secondary transition-opacity list-none flex items-center gap-1">
          <span className="group-open:rotate-90 transition-transform inline-block">›</span>
          Team, webhook and API key
        </summary>
        <div className="mt-3 space-y-3">
          <label className="block text-xs text-fg-secondary space-y-1">
            <span className="block">Team ID</span>
            <Input
              type="text"
              placeholder="Team UUID"
              className="font-mono text-xs"
              value={teamDraft ?? initialTeamId ?? ''}
              onChange={(e) => setTeamDraft(e.target.value)}
            />
            <span className="block text-fg-muted">New issues go to this Linear team. Without it none can be opened.</span>
          </label>

          <div className="space-y-1">
            <label className="block text-xs text-fg-secondary space-y-1">
              <span className="block">Webhook signing secret</span>
              <SecretInput
                placeholder={hearsFromLinear ? 'Saved. Paste a new one to replace it' : 'Paste the secret from Linear'}
                className="text-xs"
                value={webhookSecret}
                onChange={(e) => setWebhookSecret(e.target.value)}
              />
            </label>
            <p className="text-xs text-fg-muted leading-snug">
              With it, completing an issue in Linear marks its report fixed. A Linear workspace admin adds the
              webhook under Settings, API, New webhook, for Issues, with this address:
            </p>
            <div className="flex items-center gap-1.5 min-w-0">
              <code className="text-xs font-mono text-fg-secondary truncate bg-surface-hover rounded px-1.5 py-0.5 min-w-0">
                {WEBHOOK_URL}
              </code>
              <CopyButton value={WEBHOOK_URL} label="Copy webhook URL" />
            </div>
          </div>

          <div className="space-y-1">
            <label className="block text-xs text-fg-secondary space-y-1">
              <span className="block">API key, instead of the Linear sign-in</span>
              <SecretInput
                placeholder="lin_api_…"
                className="text-xs"
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
              />
            </label>
            <p className="text-xs text-fg-muted leading-snug">
              Make a personal key at{' '}
              <a
                href="https://linear.app/settings/api"
                target="_blank"
                rel="noopener noreferrer"
                className="underline hover:no-underline"
              >
                linear.app/settings/api
              </a>
              .
            </p>
          </div>

          <Btn kind="save"
            type="button"
            variant="ghost"
            size="sm"
            disabled={!hasChanges || !canManage}
            title={canManage ? undefined : ADMIN_ONLY_HINT}
            loading={saving}
            onClick={() => void handleSave()}
          >
            {saving ? 'Saving…' : 'Save'}
          </Btn>
        </div>
      </details>

      {confirmDisconnect && (
        <ConfirmDialog confirmKind="destructive"
          title="Disconnect Linear?"
          body="Mushi Mushi forgets this project's Linear credentials. New reports stop creating Linear issues and status sync stops until you reconnect. Issues already in Linear stay there."
          confirmLabel="Disconnect"
          cancelLabel="Keep connected"
          tone="danger"
          loading={disconnecting}
          onConfirm={() => void handleDisconnect()}
          onCancel={() => {
            if (!disconnecting) setConfirmDisconnect(false)
          }}
        />
      )}
    </div>
  )
}
