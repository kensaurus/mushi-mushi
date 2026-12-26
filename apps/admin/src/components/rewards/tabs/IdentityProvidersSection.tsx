/**
 * FILE: apps/admin/src/components/rewards/tabs/IdentityProvidersSection.tsx
 * PURPOSE: Identity providers on the Rewards Settings tab.
 */

import { useState, useCallback } from 'react'
import { apiFetch } from '../../../lib/supabase'
import { usePageData } from '../../../lib/usePageData'
import { useToast } from '../../../lib/toast'
import { Card, Section, Badge, Btn, Input, EmptyState, ErrorAlert, SelectField, Tooltip } from '../../ui'
import { IconShield, IconTrash } from '../../icons'
import { TableSkeleton } from '../../skeletons/TableSkeleton'
import { plainApiError } from '../../../lib/humanizeApiError'
import { HelpNote } from '../../ui/HelpNote'
import { useConfirmAction } from '../useConfirmAction'

interface ProjectOption {
  id: string
  name: string
}

interface IdentityProvider {
  id: string
  project_id: string
  provider: 'apple' | 'google' | 'supabase' | 'custom'
  jwks_url: string
  audience: string | null
  issuer: string | null
  enabled: boolean
  created_at: string
}

const PROVIDER_DEFAULTS: Record<string, { jwks_url: string; issuer: string; label: string }> = {
  apple:    { label: 'Apple Sign In',  jwks_url: 'https://appleid.apple.com/auth/keys', issuer: 'https://appleid.apple.com' },
  google:   { label: 'Google Sign In', jwks_url: 'https://www.googleapis.com/oauth2/v3/certs', issuer: 'https://accounts.google.com' },
  supabase: { label: 'Supabase Auth',  jwks_url: '', issuer: '' },
  custom:   { label: 'Custom OIDC',    jwks_url: '', issuer: '' },
}

/** @internal Exported for tests only. */
export function IdentityProvidersSection({ canEdit }: { canEdit: boolean }) {
  const toast = useToast()
  const { data: providers, loading, error, reload: reloadProviders } = usePageData<IdentityProvider[]>('/v1/admin/rewards/identity-providers')
  // GET /v1/admin/projects answers { projects, admin_host, … }, not an array:
  // mapping the object threw and the error boundary replaced the whole tab.
  const { data: projectsPayload } = usePageData<{ projects?: ProjectOption[] }>('/v1/admin/projects?view=switcher')
  const projects = projectsPayload?.projects ?? []

  const [showForm, setShowForm] = useState(false)
  const [saving, setSaving] = useState(false)
  const [form, setForm] = useState({
    project_id: '',
    provider: 'supabase' as IdentityProvider['provider'],
    jwks_url: PROVIDER_DEFAULTS.supabase.jwks_url,
    audience: '',
    issuer: PROVIDER_DEFAULTS.supabase.issuer,
  })

  const setProvider = useCallback((p: IdentityProvider['provider']) => {
    const defaults = PROVIDER_DEFAULTS[p]
    setForm((prev) => ({ ...prev, provider: p, jwks_url: defaults.jwks_url, issuer: defaults.issuer }))
  }, [])

  const saveProvider = useCallback(async () => {
    if (!form.project_id || !form.jwks_url) { toast.error('Project and JWKS URL are required'); return }
    setSaving(true)
    const res = await apiFetch('/v1/admin/rewards/identity-providers', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ project_id: form.project_id, provider: form.provider, jwks_url: form.jwks_url, audience: form.audience || null, issuer: form.issuer || null }),
    })
    setSaving(false)
    if (res.ok) { toast.success('Identity provider saved'); setShowForm(false); reloadProviders() }
    else toast.error(plainApiError(res.error, 'Could not save the identity provider. Check the JWKS URL and try again.'))
  }, [form, reloadProviders, toast])

  const toggleProvider = useCallback(async (id: string, enabled: boolean) => {
    const res = await apiFetch(`/v1/admin/rewards/identity-providers/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled }),
    })
    if (res.ok) reloadProviders()
    else toast.error(plainApiError(res.error, 'Could not update the provider. Try again.'))
  }, [reloadProviders, toast])

  const deleteProvider = useCallback(async (id: string) => {
    const res = await apiFetch(`/v1/admin/rewards/identity-providers/${id}`, { method: 'DELETE' })
    if (res.ok) { toast.success('Provider removed'); reloadProviders() }
    else toast.error(plainApiError(res.error, 'Could not remove the provider. Try again.'))
  }, [reloadProviders, toast])
  const confirmProvider = useConfirmAction()

  if (loading) return <TableSkeleton rows={2} />
  if (error) return <ErrorAlert message={error} />

  return (
    <Section
      title="Identity verification"
      icon={<IconShield />}
      action={
        canEdit ? (
          <Btn kind="save" glyph="plus" variant="ghost" size="sm" onClick={() => setShowForm(!showForm)}>
            Add provider
          </Btn>
        ) : undefined
      }
    >
      {/* The money rule stays on screen (text walls round 3, regression fix). */}
      <div className="mb-3 flex flex-wrap items-center gap-1 text-xs text-fg-secondary">
        <span>
          A verified JWT is <strong>required</strong> before any monetary payout.
        </span>
        <HelpNote>Configure JWKS endpoints for Apple, Google, or Supabase sign-in. The verified JWT is the KYC/AML gate for payouts.</HelpNote>
      </div>

      {showForm && (
        <Card className="p-3 mb-3 space-y-2.5">
          <SelectField
            label="Project"
            value={form.project_id}
            onChange={(ev) => setForm((p) => ({ ...p, project_id: ev.target.value }))}
          >
            <option value="">— select project —</option>
            {projects.map((proj) => (
              <option key={proj.id} value={proj.id}>{proj.name}</option>
            ))}
          </SelectField>
          <SelectField
            label="Provider"
            value={form.provider}
            onChange={(ev) => setProvider(ev.target.value as IdentityProvider['provider'])}
          >
            {Object.entries(PROVIDER_DEFAULTS).map(([key, meta]) => (
              <option key={key} value={key}>{meta.label}</option>
            ))}
          </SelectField>
          <Input
            label="JWKS URL (HTTPS)"
            placeholder="https://…/.well-known/jwks.json"
            value={form.jwks_url}
            onChange={(ev) => setForm((p) => ({ ...p, jwks_url: ev.target.value }))}
          />
          <Input
            label="Audience (optional)"
            placeholder="e.g. com.yourapp.bundle"
            value={form.audience}
            onChange={(ev) => setForm((p) => ({ ...p, audience: ev.target.value }))}
          />
          <Input
            label="Issuer (optional)"
            placeholder="e.g. https://accounts.google.com"
            value={form.issuer}
            onChange={(ev) => setForm((p) => ({ ...p, issuer: ev.target.value }))}
          />
          <p className="text-xs text-fg-secondary">JWKS payloads are cached for 6 hours to avoid rate-limit issues.</p>
          <div className="flex gap-2 justify-end pt-1">
            <Btn kind="quiet" variant="cancel" size="sm" onClick={() => setShowForm(false)}>Cancel</Btn>
            <Btn kind="save" variant="primary" size="sm" loading={saving} onClick={saveProvider}>Save</Btn>
          </div>
        </Card>
      )}

      {(providers ?? []).length === 0 && !showForm && (
        <EmptyState
          title="No identity providers configured"
          description="Add an Apple, Google, or Supabase JWKS endpoint to unlock monetary payouts."
        />
      )}

      {(providers ?? []).map((p) => (
        <div key={p.id} className="flex items-center justify-between py-2.5 border-b border-edge-subtle last:border-0">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="text-xs font-medium text-fg capitalize">{p.provider}</span>
              <Badge tone={p.enabled ? 'ok' : 'neutral'}>
                {p.enabled ? 'Active' : 'Disabled'}
              </Badge>
            </div>
            <div className="text-xs text-fg-secondary mt-0.5 truncate max-w-xs font-mono">{p.jwks_url}</div>
            {p.audience && <div className="text-xs text-fg-secondary">aud: {p.audience}</div>}
          </div>
          {canEdit && (
            <div className="flex items-center gap-1.5 shrink-0">
              <Btn kind={p.enabled ? 'destructive' : 'save'} variant="ghost" size="sm" onClick={() => toggleProvider(p.id, !p.enabled)}>
                {p.enabled ? 'Disable' : 'Enable'}
              </Btn>
              <Tooltip content="Remove provider">
                <Btn kind="destructive" glyph="none"
                  variant="ghost"
                  size="sm"
                  className="px-2"
                  aria-label={`Remove ${p.provider} provider`}
                  onClick={() => confirmProvider.ask({
                    title: `Remove the ${p.provider} identity provider?`,
                    body: 'Monetary payouts need a verified sign-in. Without a provider, payouts for this project stop until you add one again.',
                    confirmLabel: 'Remove provider',
                    run: () => deleteProvider(p.id),
                  })}
                >
                  <IconTrash />
                </Btn>
              </Tooltip>
            </div>
          )}
        </div>
      ))}
      {confirmProvider.dialog}
    </Section>
  )
}
