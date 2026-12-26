/**
 * FILE: apps/admin/src/components/security/TeamSignInRulesCard.tsx
 * PURPOSE: The team setting "Require two-step sign-in" (ADR 0093). The API
 *          enforces it on every console request; this card shows it and lets
 *          owners and admins change it from a two-step session.
 */
import { useState } from 'react'
import { apiFetch } from '../../lib/supabase'
import { usePageData } from '../../lib/usePageData'
import { useToast } from '../../lib/toast'
import { Btn } from '../ui'
import { NumbersUnread } from '../ui/numbers-unread'
import { SettingsRow, SettingValue } from '../settings/SettingsRow'

interface TeamSecurity {
  requireMfa: boolean
  changedAt: string | null
  canManage: boolean
  yourSessionIsTwoStep: boolean
  membersWithoutTwoStep: number | null
}

/** The card's one status line. */
function teamSignInLine(s: TeamSecurity): string {
  if (s.requireMfa) return 'Everyone in this team signs in with a code from an authenticator app.'
  if (s.membersWithoutTwoStep && s.membersWithoutTwoStep > 0) {
    const n = s.membersWithoutTwoStep
    return `Optional. ${n} member${n === 1 ? ' has' : 's have'} not set it up; they will be asked to on their next visit if you require it.`
  }
  return 'Optional for this team.'
}

export function TeamSignInRulesCard({ orgId }: { orgId: string | null }) {
  const { data, error, reload } = usePageData<TeamSecurity>(orgId ? `/v1/org/${orgId}/security` : null)
  const [saving, setSaving] = useState(false)
  const toast = useToast()
  if (!orgId) return null
  if (!data) return error ? <NumbersUnread what="whether this team requires two-step sign-in" failed onRetry={reload} /> : null

  const toggle = async () => {
    setSaving(true)
    const res = await apiFetch<{ requireMfa: boolean }>(`/v1/org/${orgId}/security`, {
      method: 'PATCH',
      body: JSON.stringify({ requireMfa: !data.requireMfa }),
    })
    setSaving(false)
    if (!res.ok) {
      toast.error('Could not change the sign-in rule', res.error?.message)
      return
    }
    toast.success(res.data?.requireMfa ? 'Two-step sign-in is now required' : 'Two-step sign-in is now optional')
    reload()
  }

  return (
    <div data-testid="team-sign-in-rules">
      <SettingsRow
        title="Two-step sign-in"
        purpose={<span className="text-fg-secondary">{teamSignInLine(data)}</span>}
        action={
          !data.canManage ? (
            <SettingValue>{data.requireMfa ? 'Required' : 'Optional'}</SettingValue>
          ) : data.yourSessionIsTwoStep ? (
            <Btn kind={data.requireMfa ? 'destructive' : 'save'} glyph={data.requireMfa ? 'stop' : undefined} size="sm" variant="ghost" loading={saving} onClick={() => void toggle()}>
              {data.requireMfa ? 'Make optional' : 'Require it for everyone'}
            </Btn>
          ) : (
            <Btn kind="open" size="sm" variant="ghost" to="/settings?tab=security">
              Set up yours first
            </Btn>
          )
        }
      />
    </div>
  )
}
