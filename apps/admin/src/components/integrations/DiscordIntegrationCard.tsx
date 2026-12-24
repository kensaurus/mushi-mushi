/**
 * FILE: apps/admin/src/components/integrations/DiscordIntegrationCard.tsx
 * PURPOSE: Connect card for Discord incoming webhook notifications.
 *
 * OVERVIEW:
 * - Shows connected / not-connected status (discordConfigured from stats).
 * - Paste-webhook-URL form with Discord URL validation.
 * - "Send test" button calls POST /v1/admin/projects/:pid/integrations/discord/test.
 * - Health sparkline from integration probes.
 * - Clear-webhook (disconnect) control.
 *
 * DEPENDENCIES:
 * - apiFetch  (admin API client)
 * - discordWebhookUrl validator from lib/validators.ts
 * - HealthSparkline component
 * - useToast
 *
 * USAGE:
 *   <DiscordIntegrationCard
 *     projectId={project.id}
 *     discordConfigured={Boolean(settings?.discordConfigured)}
 *     latestProbe={latestByKind['discord']}
 *     sparkline={sparklineByKind['discord'] ?? []}
 *   />
 */

import { useState, useEffect } from 'react'
import { Btn, Input } from '../ui'
import { apiFetch } from '../../lib/supabase'
import { useToast } from '../../lib/toast'
import { describeApiFailure } from '../../lib/humanizeApiError'
import { ConfirmDialog } from '../ConfirmDialog'
import { ConnectionStatus } from '../ui/ConnectionStatus'
import { connectionFromProbe, newestProbe, probeFromTestSend, type ProbeLike } from '../../lib/integrationConnection'
import { discordWebhookUrl } from '../../lib/validators'
import { HealthSparkline } from './HealthSparkline'
import { CardHead } from './cardParts'
import type { HealthRow } from './types'

// ─── Friendly error translation for test failures ─────────────────────────────

function translateDiscordTestError(raw: string): string {
  if (!raw) return 'Discord test failed — check the webhook URL is active.'
  if (/\b401\b/.test(raw)) return 'Discord rejected the request — the webhook token may be invalid. Check the URL is copied correctly.'
  if (/\b403\b/.test(raw)) return 'Discord denied access — the webhook URL may have been revoked. Delete the webhook in Discord and create a new one.'
  if (/\b404\b/.test(raw)) return 'Webhook not found in Discord — it may have been deleted. Create a new incoming webhook and update the URL.'
  if (/\b429\b/.test(raw)) return 'Discord rate-limited the test — wait a moment and try again.'
  if (/\b5\d\d\b/.test(raw)) return 'Discord returned a server error — try again in a moment.'
  if (/did not answer|fetch|network|ENOTFOUND|ETIMEDOUT|ECONNREFUSED/i.test(raw)) return 'Discord did not answer. Check the webhook URL, then try again.'
  return 'Discord returned an error — check the webhook URL is valid and the channel still exists.'
}

// ─── URL validator instance ───────────────────────────────────────────────────

const validateDiscordUrl = discordWebhookUrl({ optional: true })

// ─── Props ────────────────────────────────────────────────────────────────────

interface Props {
  projectId: string | null
  /** Re-read the settings stats after a save or remove so every card agrees. */
  onChanged?: () => void
  discordConfigured: boolean
  latestProbe?: HealthRow
  sparkline?: HealthRow[]
}

// ─── Component ────────────────────────────────────────────────────────────────

export function DiscordIntegrationCard({
  projectId,
  discordConfigured,
  latestProbe,
  sparkline = [],
  onChanged,
}: Props) {
  const toast = useToast()

  const [connected, setConnected] = useState(discordConfigured)
  const [webhookUrl, setWebhookUrl] = useState('')
  const [urlError, setUrlError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [testing, setTesting] = useState(false)
  const [clearing, setClearing] = useState(false)
  const [confirmRemove, setConfirmRemove] = useState(false)
  const [localProbe, setLocalProbe] = useState<ProbeLike | undefined>(undefined)

  // Sync if parent re-fetches and the prop changes
  useEffect(() => { setConnected(discordConfigured) }, [discordConfigured])

  const probeStatus = latestProbe?.status

  // ── Validate on change ────────────────────────────────────────────────────

  function handleUrlChange(val: string) {
    setWebhookUrl(val)
    const err = validateDiscordUrl(val)
    setUrlError(err?.message ?? null)
  }

  // ── Save webhook URL ──────────────────────────────────────────────────────

  async function handleSave() {
    const trimmed = webhookUrl.trim()
    const err = validateDiscordUrl(trimmed)
    if (err) { setUrlError(err.message); return }
    if (!trimmed || !projectId) return

    setSaving(true)
    try {
      const res = await apiFetch('/v1/admin/settings', {
        method: 'PATCH',
        body: JSON.stringify({ discord_webhook_url: trimmed }),
      })
      if (res.ok) {
        setConnected(true)
        toast.success('Discord webhook saved — test it below.')
        setWebhookUrl('')
        setUrlError(null)
        onChanged?.()
      } else {
        const t = describeApiFailure(res.error, 'Could not save the Discord webhook')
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
        `/v1/admin/projects/${projectId}/integrations/discord/test`,
        { method: 'POST' },
      )
      if (res.ok) {
        setLocalProbe(probeFromTestSend(true, null))
        toast.success('Test message sent to Discord!')
      } else {
        const reason =
          res.error?.code === 'NO_WEBHOOK_CONFIGURED'
            ? describeApiFailure(res.error, '').description
            : translateDiscordTestError(res.error?.message ?? '')
        setLocalProbe(probeFromTestSend(false, reason))
        toast.error('Discord test failed', reason)
      }
    } catch {
      toast.error('Could not reach the Discord test endpoint — check your connection.')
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
        body: JSON.stringify({ discord_webhook_url: null }),
      })
      if (res.ok) {
        setConnected(false)
        setConfirmRemove(false)
        toast.success('Discord webhook removed.')
        onChanged?.()
      } else {
        const t = describeApiFailure(res.error, 'Could not remove the Discord webhook')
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
          ? { label: 'Replace webhook URL', kind: 'open' as const, glyph: 'edit' as const, onClick: () => document.getElementById('discord-webhook-url')?.focus() }
          : { label: 'Send test', kind: 'send' as const, onClick: () => void handleTest() }

  return (
    <div
      id="integrations-discord"
      className="layout-section space-y-4 scroll-mt-chrome"
    >
      <CardHead
        name="Discord"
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
        {sparkline.length > 0 && (
          <span
            className="hidden sm:flex"
            title={probeStatus ? `Discord health: ${probeStatus}` : undefined}
          >
            <HealthSparkline rows={sparkline} />
          </span>
        )}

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
        <label htmlFor="discord-webhook-url" className="block text-xs font-medium text-fg-secondary">
          {connected ? 'Replace webhook URL' : 'Incoming webhook URL'}
        </label>
        <div className="flex gap-2 items-start">
          <div className="flex-1 min-w-0">
            <Input
              id="discord-webhook-url"
              type="url"
              placeholder="https://discord.com/api/webhooks/…"
              value={webhookUrl}
              onChange={(e) => handleUrlChange(e.target.value)}
              error={urlError ?? undefined}
              className="font-mono text-xs"
              aria-describedby="discord-url-hint"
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
        <p id="discord-url-hint" className="text-xs text-fg-muted">
          In Discord: <strong>Server Settings → Integrations → Webhooks → New Webhook → Copy Webhook URL</strong>.
        </p>
      </div>

      {confirmRemove && (
        <ConfirmDialog confirmKind="destructive"
          title="Remove the Discord webhook?"
          body="Mushi Mushi stops posting to this Discord channel. The URL can't be shown again, so you'll need to copy it from Discord to reconnect."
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
