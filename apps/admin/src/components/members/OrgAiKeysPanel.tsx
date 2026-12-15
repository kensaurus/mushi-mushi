/**
 * FILE: apps/admin/src/components/members/OrgAiKeysPanel.tsx
 * PURPOSE: Members › AI keys (lead, 2026-12-05): an organization's keys
 *          without an app. A company organization with no apps had no page
 *          for its shared keys, so a dead key there could only be removed with
 *          SQL. Owners and admins remove a shared key here, and another
 *          owner's key for all apps once Mushi finds it dead (the server tests
 *          it first; org-byok-keys.ts).
 */

import { useState } from 'react'
import { apiFetch } from '../../lib/supabase'
import { usePageData } from '../../lib/usePageData'
import { Btn, ErrorAlert } from '../ui'
import { ConfirmDialog } from '../ConfirmDialog'
import { PanelSkeleton } from '../skeletons/PanelSkeleton'
import {
  keyCopiesSentence,
  keyCopyLinks,
  orgKeyHealthWord,
  orgKeyNoRemoveReason,
  orgKeyRemoveConfirm,
  orgKeyRemoveLabel,
  orgKeyScopeLine,
  type KeyCopies,
  type OrgAiKey,
  type OrgAiKeysResponse,
} from '../../lib/orgAiKeys'
import { HelpNote } from '../ui/HelpNote'

const TONE_CLASS: Record<'ok' | 'danger' | 'warn' | 'neutral', string> = {
  ok: 'text-ok',
  danger: 'text-danger',
  warn: 'text-warn',
  neutral: 'text-fg-muted',
}

export function OrgAiKeysPanel({ orgId }: { orgId: string }) {
  const { data, loading, error, reload } = usePageData<OrgAiKeysResponse>(`/v1/org/${orgId}/byok/keys`, { scope: 'none' })
  const [target, setTarget] = useState<OrgAiKey | null>(null)
  const [removing, setRemoving] = useState(false)
  const [notice, setNotice] = useState<{ ok: boolean; message: string; links: Array<{ label: string; to: string }> } | null>(null)

  if (loading && !data) return <PanelSkeleton />
  if (error && !data) return <ErrorAlert message="The organization's AI keys could not be loaded." onRetry={reload} />
  if (!data) return null
  const orgName = data.organization.name

  async function remove(key: OrgAiKey) {
    setRemoving(true)
    const res = await apiFetch<{ removed: boolean; alsoSavedIn?: KeyCopies; ownerEmailed?: boolean }>(`/v1/org/${orgId}/byok/keys/${key.id}`, { method: 'DELETE' })
    setRemoving(false)
    setTarget(null)
    if (res.ok) {
      const copies = res.data?.alsoSavedIn ?? null
      const emailed = res.data?.ownerEmailed === true ? ' Its owner was emailed.' : ''
      setNotice({ ok: true, message: [`${key.providerName} key removed.${emailed}`, keyCopiesSentence(copies)].filter(Boolean).join(' '), links: keyCopyLinks(copies) })
    } else {
      setNotice({ ok: false, message: res.error?.message ?? 'The key was not removed. Retry in a moment.', links: [] })
    }
    reload()
  }

  return (
    <section aria-labelledby="org-ai-keys-heading" className="space-y-3" data-testid="org-ai-keys">
      <div>
        <h2 id="org-ai-keys-heading" className="text-base font-semibold">AI keys of {orgName}</h2>
        <HelpNote>
          Keys shared by every app in {orgName}, and its owners&apos; keys for all their apps. A key for one app only is on that app&apos;s Settings, AI keys.
        </HelpNote>
      </div>

      {notice && (
        <div role="status" className={notice.ok ? 'text-sm text-fg' : 'text-sm text-danger'} data-testid="org-ai-keys-notice">
          <p>{notice.message}</p>
          {notice.links.map((l) => (
            <Btn kind="open" key={l.to} to={l.to} size="sm" variant="link">
              {l.label}
            </Btn>
          ))}
        </div>
      )}

      {data.keys.length === 0 ? (
        <p className="text-sm text-fg-muted" data-testid="org-ai-keys-empty">
          {data.organization.apps === 0
            ? `${orgName} has no apps and no shared AI keys. Keys are added from an app's Settings, AI keys.`
            : `No key is shared by ${orgName}. Add one from an app's Settings, AI keys, and choose "All apps".`}
        </p>
      ) : (
        <ul className="divide-y divide-edge-subtle border-y border-edge-subtle">
          {data.keys.map((k) => {
            const health = orgKeyHealthWord(k)
            const action = orgKeyRemoveLabel(k)
            return (
              <li key={k.id} className="flex flex-wrap items-start justify-between gap-3 p-3" data-testid={`org-ai-key-${k.id}`}>
                <div className="min-w-0">
                  <p className="text-sm font-medium">
                    {k.providerName} {k.keyHint ? <span className="text-fg-muted">{k.keyHint}</span> : null}
                  </p>
                  <p className="text-xs text-fg-muted">{orgKeyScopeLine(k, orgName)}</p>
                  <p className={`text-xs ${TONE_CLASS[health.tone]}`}>{health.word}</p>
                  {!action && <p className="text-xs text-fg-muted">{orgKeyNoRemoveReason(k)}</p>}
                </div>
                {action && (
                  <Btn kind="destructive" size="sm" variant="ghost" onClick={() => setTarget(k)} data-testid={`org-ai-key-remove-${k.id}`}>
                    {action}
                  </Btn>
                )}
              </li>
            )
          })}
        </ul>
      )}

      {target && (
        <ConfirmDialog confirmKind="destructive"
          title={target.removal === 'if_dead' ? `Remove this ${target.providerName} key if it no longer works?` : `Remove this ${target.providerName} key?`}
          body={orgKeyRemoveConfirm(target, orgName)}
          confirmLabel={target.removal === 'if_dead' ? 'Test and remove' : 'Remove key'}
          cancelLabel="Keep it"
          tone="danger"
          loading={removing}
          onConfirm={() => remove(target)}
          onCancel={() => setTarget(null)}
        />
      )}
    </section>
  )
}
