/**
 * FILE: apps/admin/src/components/rewards/tabs/SettingsTab.tsx
 * PURPOSE: The Rewards Settings tab.
 */

import { useState, useCallback } from 'react'
import { apiFetch } from '../../../lib/supabase'
import { usePageData } from '../../../lib/usePageData'
import { useForApp } from '../../../lib/useForApp'
import { useActiveProjectId } from '../../ProjectSwitcher'
import { useToast } from '../../../lib/toast'
import { Card, Section, Btn, Input, SecretInput, EmptyState, ErrorAlert, Tooltip } from '../../ui'
import { IconIntegrations, IconTrash } from '../../icons'
import { TableSkeleton } from '../../skeletons/TableSkeleton'
import { httpsUrl, token } from '../../../lib/validators'
import { plainApiError } from '../../../lib/humanizeApiError'
import {
  WebhookSecretReveal,
  revealedSecretFromMeta,
  type RevealedWebhookSecret,
} from '../WebhookSecretReveal'
import { useConfirmAction } from '../useConfirmAction'
import { describeWebhookTest, type WebhookTestSummary } from '../webhookTestOutcome'
import { DisputesSection } from './DisputesSection'
import { IdentityProvidersSection } from './IdentityProvidersSection'
import { HelpNote } from '../../ui/HelpNote'
import { PayoutLiabilitySection } from './PayoutLiabilitySection'

interface WebhookRow {
  id: string
  url: string
  events: string[]
  enabled: boolean
  last_delivered_at: string | null
  last_status: number | null
}

export function SettingsTab({ canEdit }: { canEdit: boolean }) {
  const toast = useToast()
  const { data: webhooks, loading, error, reload } = usePageData<WebhookRow[]>('/v1/admin/rewards/webhooks')
  const [showNewWebhook, setShowNewWebhook] = useState(false)
  const [webhookUrl, setWebhookUrl] = useState('')
  const [webhookSecret, setWebhookSecret] = useState('')
  const [saving, setSaving] = useState(false)
  const [testing, setTesting] = useState(false)
  // One-time signing secret from the create response (meta.secret). State
  // only: never logged or stored, gone on dismiss or unmount.
  const activeProjectId = useActiveProjectId() ?? 'none'
  const [revealedSecret, setRevealedSecret] = useForApp<RevealedWebhookSecret>(activeProjectId)
  const confirmWebhook = useConfirmAction()

  const createWebhook = useCallback(async () => {
    const urlErr = httpsUrl({ optional: false })(webhookUrl.trim())
    if (urlErr) { toast.error(urlErr.message); return }
    if (webhookSecret.trim()) {
      const secretErr = token({ minLength: 16, optional: false })(webhookSecret.trim())
      if (secretErr) { toast.error(secretErr.message); return }
    }
    setSaving(true)
    const res = await apiFetch('/v1/admin/rewards/webhooks', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        url: webhookUrl.trim(),
        ...(webhookSecret.trim() ? { secret: webhookSecret.trim() } : {}),
        events: ['reward.tier_changed'],
      }),
    })
    setSaving(false)
    if (res.ok) {
      // A blank secret is minted server-side and returned only here.
      const minted = webhookSecret.trim() ? null : revealedSecretFromMeta(webhookUrl.trim(), res.meta)
      setRevealedSecret(minted, activeProjectId)
      toast.success(minted ? 'Webhook created — copy its signing secret below' : 'Webhook created')
      setShowNewWebhook(false); setWebhookUrl(''); setWebhookSecret(''); reload()
    }
    else toast.error(plainApiError(res.error, 'Could not create the webhook. Try again.'))
  }, [webhookUrl, webhookSecret, reload, toast, activeProjectId, setRevealedSecret])

  const deleteWebhook = useCallback(async (id: string) => {
    const res = await apiFetch(`/v1/admin/rewards/webhooks/${id}`, { method: 'DELETE' })
    if (res.ok) { toast.success('Webhook deleted'); reload() }
    else toast.error(plainApiError(res.error, 'Could not delete the webhook. Try again.'))
  }, [reload, toast])

  const testWebhooks = useCallback(async () => {
    setTesting(true)
    const res = await apiFetch<WebhookTestSummary>('/v1/admin/rewards/webhooks/test', { method: 'POST' })
    setTesting(false)
    // Refresh the per-row "Last: …" status, then report each endpoint's answer.
    reload()
    if (!res.ok) { toast.error(plainApiError(res.error, 'Could not send the test event. Try again.')); return }
    const outcome = describeWebhookTest(res.data)
    if (outcome.ok) toast.success(outcome.title)
    else toast.error(outcome.title, outcome.detail)
  }, [reload, toast])

  if (loading) return <TableSkeleton rows={3} />
  if (error) return <ErrorAlert message={error} />

  return (
    <div className="space-y-4">
      <Section
        title="Host webhooks"
        icon={<IconIntegrations />}
        action={
          canEdit ? (
            <Btn kind="save" glyph="plus" variant="ghost" size="sm" onClick={() => setShowNewWebhook(!showNewWebhook)}>
              Add webhook
            </Btn>
          ) : undefined
        }
      >
        <HelpNote className="mb-3">
          Receive a signed POST when a user's tier changes. Use this to apply credits, badges, or Pro access in your app.
        </HelpNote>

        {revealedSecret && (
          <WebhookSecretReveal revealed={revealedSecret} onDismiss={() => setRevealedSecret(null)} />
        )}

        {showNewWebhook && (
          <Card className="p-3 mb-3 space-y-2.5">
            <Input
              label="Endpoint URL (HTTPS)"
              placeholder="https://yourapp.com/api/mushi/reward-webhook"
              value={webhookUrl}
              onChange={(ev) => setWebhookUrl(ev.target.value)}
              validate={httpsUrl({ optional: false })}
            />
            <SecretInput
              label="Signing secret (≥ 16 chars, optional)"
              placeholder="Leave blank to auto-generate — shown once after save"
              value={webhookSecret}
              onChange={(ev) => setWebhookSecret(ev.target.value)}
              validate={token({ minLength: 16, optional: true })}
            />
            {/* A secret shown once: that warning stays visible (text walls round 3, regression fix). */}
            <HelpNote lead={<>The secret is shown once after saving: copy it immediately.</>} className="text-xs text-fg-secondary">
                Leave blank to auto-generate a secret. Wire it as <code className="font-mono text-fg-secondary">MUSHI_REWARD_WEBHOOK_SECRET</code> in your server environment to verify the HMAC signature.
              </HelpNote>
            <div className="flex gap-2 justify-end pt-1">
              <Btn kind="quiet" variant="cancel" size="sm" onClick={() => setShowNewWebhook(false)}>Cancel</Btn>
              <Btn kind="save" variant="primary" size="sm" loading={saving} onClick={createWebhook}>Save</Btn>
            </div>
          </Card>
        )}

        {(webhooks ?? []).length === 0 && !showNewWebhook && (
          <EmptyState title="No webhooks yet" description="Add one to receive tier-change events in your app." />
        )}

        {(webhooks ?? []).map((w) => (
          <div key={w.id} className="flex items-center justify-between py-2.5 border-b border-edge-subtle last:border-0">
            <div className="min-w-0">
              <div className="text-xs font-medium text-fg truncate max-w-sm font-mono">{w.url}</div>
              <div className="text-xs text-fg-secondary mt-0.5">
                Events: {w.events.join(', ')} ·{' '}
                {w.last_status != null ? (
                  <span className={w.last_status >= 200 && w.last_status < 300 ? 'text-ok' : 'text-danger'}>
                    Last: {w.last_status}
                  </span>
                ) : 'Never delivered'}
              </div>
            </div>
            {canEdit && (
              <Tooltip content="Remove webhook">
                <Btn kind="destructive" glyph="none"
                  variant="ghost"
                  size="sm"
                  className="px-2"
                  aria-label={`Remove webhook ${w.url}`}
                  onClick={() => confirmWebhook.ask({
                    title: 'Remove this webhook?',
                    body: `${w.url} stops receiving tier-change events, and its signing secret is gone for good.`,
                    confirmLabel: 'Remove webhook',
                    run: () => deleteWebhook(w.id),
                  })}
                >
                  <IconTrash />
                </Btn>
              </Tooltip>
            )}
          </div>
        ))}

        {canEdit && (webhooks ?? []).length > 0 && (
          <div className="flex justify-end pt-2">
            <Btn kind="send" variant="ghost" size="sm" loading={testing} onClick={testWebhooks}>
              Send test event
            </Btn>
          </div>
        )}
      </Section>

      {confirmWebhook.dialog}
      <IdentityProvidersSection canEdit={canEdit} />
      <PayoutLiabilitySection />
      <DisputesSection canEdit={canEdit} />
    </div>
  )
}
