/**
 * FILE: apps/admin/src/components/integrations/TeamsIntegrationCard.tsx
 * PURPOSE: Connect card for Microsoft Teams incoming webhook notifications.
 *
 * OVERVIEW:
 * - Shows connected / not-connected status (teamsConfigured from stats).
 * - Paste-webhook-URL form with HTTPS URL validation.
 *   Supports both Power Automate "Post message in a chat or channel" webhooks
 *   and the legacy Office 365 Connector (incoming webhook) URLs.
 * - "Send test" button calls POST /v1/admin/projects/:pid/integrations/teams/test.
 * - Clear-webhook (disconnect) control.
 * - Step-by-step setup instructions for both webhook types.
 *
 * DEPENDENCIES:
 * - apiFetch  (admin API client)
 * - useToast
 *
 * USAGE:
 *   <TeamsIntegrationCard
 *     projectId={project.id}
 *     teamsConfigured={Boolean(settings?.teamsConfigured)}
 *   />
 */

import { useState, useEffect } from 'react'
import { Btn, Input } from '../ui'
import { apiFetch } from '../../lib/supabase'
import { useToast } from '../../lib/toast'
import { isNotificationWebhookHost } from '../../lib/notificationWebhookHosts'
import { describeApiFailure } from '../../lib/humanizeApiError'
import { ConfirmDialog } from '../ConfirmDialog'
import type { HealthRow } from './types'
import { ConnectionStatus } from '../ui/ConnectionStatus'
import { CardHead } from './cardParts'
import { connectionFromProbe, newestProbe, probeFromTestSend, type ProbeLike } from '../../lib/integrationConnection'

// ─── Simple HTTPS URL validator ───────────────────────────────────────────────

// Same host list the settings PATCH enforces, so a wrong URL is refused here
// with a reason instead of failing the save with a server error.
function validateTeamsUrl(url: string): string | null {
  const trimmed = url.trim()
  if (!trimmed) return null
  try {
    const u = new URL(trimmed)
    if (u.protocol !== 'https:') return 'URL must start with https://'
    if (!isNotificationWebhookHost('teams_webhook_url', u.hostname)) {
      return 'That is not a Teams webhook URL. Use the Power Automate or Incoming Webhook URL (on office.com, logic.azure.com or powerplatform.com).'
    }
    return null
  } catch {
    return 'Enter a valid HTTPS webhook URL'
  }
}

// ─── Friendly error translation for test failures ─────────────────────────────

function translateTeamsTestError(raw: string): string {
  if (!raw) return 'Teams test failed — check the webhook URL is active.'
  if (/\b403\b/.test(raw)) return 'Teams rejected the message — the webhook URL may have expired or been revoked. Create a new webhook and paste the updated URL.'
  if (/\b404\b/.test(raw)) return 'Webhook not found in Teams — the connector may have been deleted. Create a new incoming webhook and update the URL.'
  if (/\b410\b/.test(raw)) return 'This webhook URL has been retired by Teams. Create a new Power Automate flow or Incoming Webhook connector and replace the URL.'
  if (/\b5\d\d\b/.test(raw)) return 'Teams returned a server error — try again in a moment.'
  if (/did not answer|fetch|network|ENOTFOUND|ETIMEDOUT|ECONNREFUSED/i.test(raw)) return 'Teams did not answer. Check the webhook URL, then try again.'
  return 'Teams returned an error — check the webhook URL is valid and still active, then try again.'
}

// ─── Props ────────────────────────────────────────────────────────────────────

interface Props {
  projectId: string | null
  /** Re-read the settings stats after a save or remove so every card agrees. */
  onChanged?: () => void
  teamsConfigured: boolean
  /** Latest health row for kind `teams` (test sends are recorded there). */
  latestProbe?: HealthRow
}

// ─── Component ────────────────────────────────────────────────────────────────

export function TeamsIntegrationCard({ projectId, teamsConfigured, latestProbe, onChanged }: Props) {
  const toast = useToast()

  const [connected, setConnected] = useState(teamsConfigured)
  const [webhookUrl, setWebhookUrl] = useState('')
  const [urlError, setUrlError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [testing, setTesting] = useState(false)
  const [clearing, setClearing] = useState(false)
  const [confirmRemove, setConfirmRemove] = useState(false)
  const [localProbe, setLocalProbe] = useState<ProbeLike | undefined>(undefined)
  const [showGuide, setShowGuide] = useState(false)

  // Sync if parent re-fetches and the prop changes
  useEffect(() => { setConnected(teamsConfigured) }, [teamsConfigured])

  // ── Validate on change ────────────────────────────────────────────────────

  function handleUrlChange(val: string) {
    setWebhookUrl(val)
    setUrlError(validateTeamsUrl(val))
  }

  // ── Save webhook URL ──────────────────────────────────────────────────────

  async function handleSave() {
    const trimmed = webhookUrl.trim()
    const err = validateTeamsUrl(trimmed)
    if (err) { setUrlError(err); return }
    if (!trimmed || !projectId) return

    setSaving(true)
    try {
      const res = await apiFetch('/v1/admin/settings', {
        method: 'PATCH',
        body: JSON.stringify({ teams_webhook_url: trimmed }),
      })
      if (res.ok) {
        setConnected(true)
        toast.success('Teams webhook saved — test it below.')
        setWebhookUrl('')
        setUrlError(null)
        onChanged?.()
      } else {
        const t = describeApiFailure(res.error, 'Could not save the Teams webhook')
        toast.error(t.title, t.description)
      }
    } finally {
      setSaving(false)
    }
  }

  // ── Send test message ─────────────────────────────────────────────────────

  async function handleTest() {
    if (!projectId) return
    setTesting(true)
    try {
      const res = await apiFetch(
        `/v1/admin/projects/${projectId}/integrations/teams/test`,
        { method: 'POST' },
      )
      if (res.ok) {
        setLocalProbe(probeFromTestSend(true, null))
        toast.success('Test message sent to Microsoft Teams!')
      } else {
        const reason =
          res.error?.code === 'NO_WEBHOOK_CONFIGURED'
            ? describeApiFailure(res.error, '').description
            : translateTeamsTestError(res.error?.message ?? '')
        setLocalProbe(probeFromTestSend(false, reason))
        toast.error('Teams test failed', reason)
      }
    } catch {
      toast.error('Could not reach the Teams test endpoint — check your connection.')
    } finally {
      setTesting(false)
    }
  }

  // ── Clear (disconnect) ────────────────────────────────────────────────────

  async function handleClear() {
    if (!projectId) return
    setClearing(true)
    try {
      const res = await apiFetch('/v1/admin/settings', {
        method: 'PATCH',
        body: JSON.stringify({ teams_webhook_url: null }),
      })
      if (res.ok) {
        setConnected(false)
        setConfirmRemove(false)
        toast.success('Teams webhook removed.')
        onChanged?.()
      } else {
        const t = describeApiFailure(res.error, 'Could not remove the Teams webhook')
        toast.error(t.title, t.description)
      }
    } finally {
      setClearing(false)
    }
  }

  // ── Render ────────────────────────────────────────────────────────────────

  // Webhook channels are only verified by a test send: a check holds 30 days.
  const probe = newestProbe(latestProbe, localProbe)
  const probed = connectionFromProbe({ configured: connected, probe, staleAfterMs: 30 * 24 * 60 * 60 * 1000 })
  const connection =
    probed.state === 'checking' ? { ...probed, detail: 'Webhook saved, but no test message sent yet.' } : probed
  const connectionAction =
    connection.state === 'not_connected'
      ? // The URL field and its Save sit right below; a second red button only moved focus there.
        undefined
      : connection.state === 'working'
        ? undefined
        : probe?.status === 'down' || probe?.status === 'degraded'
          ? { label: 'Replace webhook URL', kind: 'open' as const, glyph: 'edit' as const, onClick: () => document.getElementById('teams-webhook-url')?.focus() }
          : { label: 'Send test', kind: 'send' as const, onClick: () => void handleTest() }

  return (
    <div
      id="integrations-teams"
      className="layout-section space-y-4 scroll-mt-chrome"
    >
      <CardHead
        name="Microsoft Teams"
        raw={probed.raw && probed.raw !== connection.detail ? probed.raw : undefined}
        status={
          <ConnectionStatus
            state={testing ? 'checking' : connection.state}
            label={testing ? 'Sending a test…' : undefined}
            stale={connection.stale}
            detail={testing ? undefined : connection.detail}
            action={testing ? undefined : connectionAction}
          />
        }
      >
        {connected && connectionAction?.label !== 'Send test' && (
          <Btn kind="send"
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => void handleTest()}
            disabled={!projectId}
            loading={testing}
          >
            {testing ? 'Sending…' : 'Send test'}
          </Btn>
        )}
      </CardHead>

      {/* Saved webhook — remove control */}
      {connected && (
        <div className="flex items-center justify-between gap-3 border-t border-rule-subtle pt-3">
          <p className="text-xs text-fg-secondary min-w-0">An incoming webhook URL is saved.</p>
          <Btn kind="destructive"
            type="button"
            variant="danger"
            size="sm"
            onClick={() => setConfirmRemove(true)}
            className="shrink-0"
          >
            Remove
          </Btn>
        </div>
      )}

      {/* Webhook URL form */}
      <div className="space-y-1.5">
        <label htmlFor="teams-webhook-url" className="block text-xs font-medium text-fg-secondary">
          {connected ? 'Replace webhook URL' : 'Incoming webhook URL'}
        </label>
        <div className="flex gap-2 items-start">
          <div className="flex-1 min-w-0">
            <Input
              id="teams-webhook-url"
              type="url"
              placeholder="https://…webhook.office.com/webhookb2/…"
              value={webhookUrl}
              onChange={(e) => handleUrlChange(e.target.value)}
              error={urlError ?? undefined}
              className="font-mono text-xs"
              aria-describedby="teams-url-hint"
            />
          </div>
          <Btn kind="save"
            type="button"
            variant="accent"
            onClick={() => void handleSave()}
            disabled={!webhookUrl.trim() || Boolean(urlError) || !projectId}
            loading={saving}
            className="shrink-0"
          >
            {saving ? 'Saving…' : connected ? 'Update' : 'Save'}
          </Btn>
        </div>
        <p id="teams-url-hint" className="text-xs text-fg-muted">
          Supports both Power Automate &ldquo;Post to a channel&rdquo; and legacy Office 365 Connector webhooks.
        </p>
      </div>

      {/* Collapsible setup guide */}
      <details
        className="group"
        open={showGuide && !connected}
        onToggle={(e) => setShowGuide((e.target as HTMLDetailsElement).open)}
      >
        <summary className="flex cursor-pointer list-none items-center gap-1 text-xs text-fg-muted hover:text-fg transition-opacity focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus">
          <span className="transition-transform group-open:rotate-90" aria-hidden>›</span>
          {connected ? 'How to create a new webhook URL' : 'How to get a webhook URL'}
        </summary>
        <div className="mt-3 space-y-3 rounded-lg border border-edge-subtle bg-surface-hover/40 px-4 py-3 text-xs text-fg-muted">
          <div>
            <p className="font-semibold text-fg mb-1">Option A — Power Automate (recommended)</p>
            <ol className="list-decimal list-inside space-y-0.5 text-fg-muted">
              <li>Go to <strong>Power Automate</strong> → <em>Create</em> → <em>Instant cloud flow</em></li>
              <li>Choose trigger <strong>&ldquo;When an HTTP request is received&rdquo;</strong></li>
              <li>Add action <strong>&ldquo;Post message in a chat or channel&rdquo;</strong></li>
              <li>Copy the <strong>HTTP POST URL</strong> from the trigger step</li>
            </ol>
          </div>
          <div>
            <p className="font-semibold text-fg mb-1">Option B — Legacy Incoming Webhook Connector</p>
            <ol className="list-decimal list-inside space-y-0.5 text-fg-muted">
              <li>Right-click the Teams channel → <em>Manage channel</em> → <em>Connectors</em></li>
              <li>Search for <strong>&ldquo;Incoming Webhook&rdquo;</strong> and click <em>Configure</em></li>
              <li>Name it &ldquo;Mushi Mushi&rdquo;, then click <em>Create</em></li>
              <li>Copy the webhook URL and paste it above</li>
            </ol>
          </div>
        </div>
      </details>

      {confirmRemove && (
        <ConfirmDialog confirmKind="destructive"
          title="Remove the Teams webhook?"
          body="Mushi Mushi stops posting to this Teams channel. The URL can't be shown again, so you'll need to copy it from Teams to reconnect."
          confirmLabel="Remove webhook"
          cancelLabel="Keep it"
          tone="danger"
          loading={clearing}
          onConfirm={() => void handleClear()}
          onCancel={() => {
            if (!clearing) setConfirmRemove(false)
          }}
        />
      )}
    </div>
  )
}
