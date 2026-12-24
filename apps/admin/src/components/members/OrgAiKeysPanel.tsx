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
import { Btn, ErrorAlert, InfoHint } from '../ui'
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
import { ListRow, ListRows } from '../ui/page-layout'
import { panelIcon } from '../ui/titleIcons'
import { StatusPill, type RunStatus } from '../signal/StatusMark'

/** The key's mark; its word comes with it (orgKeyHealthWord). */
const KEY_MARK: Record<'ok' | 'danger' | 'warn' | 'neutral', RunStatus> = { ok: 'passed', danger: 'failed', warn: 'slow', neutral: 'idle' }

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
    <section id="ai-keys" aria-labelledby="org-ai-keys-heading" className="layout-section scroll-mt-chrome space-y-2" data-testid="org-ai-keys">
      <div className="flex min-h-6 flex-wrap items-center gap-x-1">
        <h2 id="org-ai-keys-heading" className="flex items-center gap-2 text-sm font-semibold text-fg">
          {panelIcon('AI keys')}
          AI keys
        </h2>
        <InfoHint content={`Keys shared by every app in ${orgName}, and its owners' keys for all their apps. A key for one app only is in that app's Settings, AI keys.`} />
      </div>

      {notice && (
        <div role="status" className={notice.ok ? 'text-sm text-fg' : 'text-sm text-danger-foreground'} data-testid="org-ai-keys-notice">
          <p>{notice.message}</p>
          {notice.links.map((l) => (
            <Btn kind="open" key={l.to} to={l.to} size="sm" variant="link">
              {l.label}
            </Btn>
          ))}
        </div>
      )}

      {data.keys.length === 0 ? (
        <p className="text-sm text-fg-secondary" data-testid="org-ai-keys-empty">
          {data.organization.apps === 0
            ? `${orgName} has no apps and no shared AI keys. Keys are added from an app's Settings, AI keys.`
            : `No key is shared by ${orgName}. Add one from an app's Settings, AI keys, and choose "All apps".`}
        </p>
      ) : (
        <ListRows aria-label={`AI keys of ${orgName}`}>
          {data.keys.map((k) => {
            const health = orgKeyHealthWord(k)
            const action = orgKeyRemoveLabel(k)
            return (
              <ListRow
                key={k.id}
                data-testid={`org-ai-key-${k.id}`}
                mark={<span data-badge=""><StatusPill status={KEY_MARK[health.tone]} label={health.word} /></span>}
                title={<>{k.providerName} {k.keyHint ? <span className="font-normal text-fg-secondary">{k.keyHint}</span> : null}</>}
                sub={<span className="block whitespace-normal">{action ? orgKeyScopeLine(k, orgName) : `${orgKeyScopeLine(k, orgName)}. ${orgKeyNoRemoveReason(k)}`}</span>}
                actions={action ? (
                  <Btn kind="destructive" size="sm" variant="ghost" onClick={() => setTarget(k)} data-testid={`org-ai-key-remove-${k.id}`}>
                    {action}
                  </Btn>
                ) : null}
              />
            )
          })}
        </ListRows>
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
