/**
 * FILE: apps/admin/src/components/sso/SsoDomainsCard.tsx
 * PURPOSE: Sign-in domains and their DNS proof (ADR 0093). A domain routes
 *          single sign-on only after its TXT record is found; until then it
 *          shows the record to add and a Check button. Owners and admins
 *          add, check and remove; members see the status only.
 */
import { useState } from 'react'
import { apiFetch } from '../../lib/supabase'
import { usePageData } from '../../lib/usePageData'
import { useToast } from '../../lib/toast'
import { Btn, CodeValue, Input, Section } from '../ui'
import { NumbersUnread } from '../ui/numbers-unread'
import { StatusPill, type RunStatus } from '../signal/StatusMark'
import { HelpNote } from '../ui/HelpNote'

export interface SsoDomain {
  domain: string
  status: 'pending' | 'verified' | 'lapsed'
  verifiedAt: string | null
  lastCheckedAt: string | null
  lastCheckError: string | null
  recordName: string
  recordType: 'TXT'
  recordValue: string | null
}

const STATUS_LABEL: Record<SsoDomain['status'], string> = {
  pending: 'Not verified',
  verified: 'Verified',
  lapsed: 'Record missing',
}

const STATUS_MARK: Record<SsoDomain['status'], RunStatus> = {
  pending: 'waiting',
  verified: 'passed',
  lapsed: 'failed',
}

export function SsoDomainsCard({ onChanged }: { onChanged?: () => void }) {
  const { data, error, reload } = usePageData<{ domains: SsoDomain[]; canManage: boolean }>('/v1/admin/sso/domains')
  const domains = data?.domains ?? []
  const canManage = data?.canManage ?? false
  const [newDomain, setNewDomain] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const toast = useToast()

  const refresh = () => {
    reload()
    onChanged?.()
  }

  const add = async () => {
    const domain = newDomain.trim()
    if (!domain) return
    setBusy('add')
    const res = await apiFetch<SsoDomain>('/v1/admin/sso/domains', { method: 'POST', body: JSON.stringify({ domain }) })
    setBusy(null)
    if (!res.ok) {
      toast.error('Could not add the domain', res.error?.message)
      return
    }
    setNewDomain('')
    refresh()
  }

  const check = async (domain: string) => {
    setBusy(domain)
    const res = await apiFetch<SsoDomain>('/v1/admin/sso/domains/verify', { method: 'POST', body: JSON.stringify({ domain }) })
    setBusy(null)
    if (res.ok) toast.success(`${domain} is verified`, 'People with this email domain can now sign in with SSO.')
    else toast.error(`${domain} is not verified yet`, res.error?.message)
    refresh()
  }

  const remove = async (domain: string) => {
    setBusy(domain)
    const res = await apiFetch(`/v1/admin/sso/domains/${encodeURIComponent(domain)}`, { method: 'DELETE' })
    setBusy(null)
    if (!res.ok) toast.error('Could not remove the domain', res.error?.message)
    refresh()
  }

  return (
    <div id="sso-domains" className="scroll-mt-16" data-testid="sso-domains">
    <Section title="Sign-in domains">
      <div className="space-y-3">
        {/* Text walls round 3 regression: the setup step stays on screen as one line. */}
        <HelpNote lead={<>People with an e-mail address there go to your provider. Add the TXT record to your DNS, then press Check.</>} className="text-sm text-fg-secondary" label="Why a TXT record">
            A domain sends people to your identity provider only after you prove you own it. We check again every day.
          </HelpNote>

      {!data ? (
        <NumbersUnread what="your sign-in domains" failed={Boolean(error)} onRetry={reload} />
      ) : domains.length === 0 ? (
        <p className="text-sm text-fg-secondary">No domains yet.</p>
      ) : (
        <ul className="divide-y divide-edge-subtle">
          {domains.map((d) => (
            <li key={d.domain} className="space-y-1.5 py-2 first:pt-0" data-testid={`sso-domain-${d.domain}`}>
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-medium text-fg">{d.domain}</span>
                <StatusPill status={STATUS_MARK[d.status]} label={STATUS_LABEL[d.status]} />
                {canManage && (
                  <span className="ml-auto flex gap-1">
                    {d.status !== 'verified' && (
                      <Btn kind="run" variant="ghost" size="sm" onClick={() => void check(d.domain)} loading={busy === d.domain} disabled={busy !== null}>
                        Check
                      </Btn>
                    )}
                    <Btn kind="destructive" size="sm" variant="ghost" onClick={() => void remove(d.domain)} disabled={busy !== null}>
                      Remove
                    </Btn>
                  </span>
                )}
              </div>
              {d.status !== 'verified' && d.recordValue && (
                <div
                  // mushi-mushi-allowlist: label / value columns (auto + the rest of the row)
                  className="grid gap-1 sm:grid-cols-[auto_1fr] sm:items-center text-sm"
                >
                  <span className="text-fg-secondary">Name</span>
                  <CodeValue value={d.recordName} tone="url" />
                  <span className="text-fg-secondary">TXT value</span>
                  <CodeValue value={d.recordValue} tone="hash" />
                </div>
              )}
              {d.lastCheckError && d.status !== 'verified' && (
                <p className="text-sm text-fg-secondary">{d.lastCheckError}</p>
              )}
            </li>
          ))}
        </ul>
      )}

      {canManage && (
        <div className="flex flex-wrap items-end gap-2">
          <Input
            label="Add a domain"
            placeholder="acme.com"
            value={newDomain}
            onChange={(e) => setNewDomain(e.target.value)}
          />
          <Btn kind="save" glyph="plus" onClick={() => void add()} loading={busy === 'add'} disabled={busy !== null || !newDomain.trim()}>
            Add domain
          </Btn>
        </div>
      )}
      </div>
    </Section>
    </div>
  )
}
