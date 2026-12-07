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
import { Btn, Card } from '../ui'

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
    return `Two-step sign-in is optional. ${n} member${n === 1 ? ' has' : 's have'} not set it up; they will be asked to on their next visit if you require it.`
  }
  return 'Two-step sign-in is optional for this team.'
}

export function TeamSignInRulesCard({ orgId }: { orgId: string | null }) {
  const { data, reload } = usePageData<TeamSecurity>(orgId ? `/v1/org/${orgId}/security` : null)
  const [saving, setSaving] = useState(false)
  const toast = useToast()
  if (!orgId || !data) return null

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
    <Card className="p-4" data-testid="team-sign-in-rules">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold text-fg">Sign-in rules</h2>
          <p className="text-xs text-fg-muted">{teamSignInLine(data)}</p>
        </div>
        {data.canManage && (
          data.yourSessionIsTwoStep ? (
            <Btn kind={data.requireMfa ? 'destructive' : 'save'} glyph={data.requireMfa ? 'stop' : undefined} size="sm" variant={data.requireMfa ? 'ghost' : 'primary'} loading={saving} onClick={() => void toggle()}>
              {data.requireMfa ? 'Make optional' : 'Require two-step sign-in'}
            </Btn>
          ) : (
            <Btn kind="open" size="sm" variant="ghost" to="/settings?tab=security">
              Set up yours first
            </Btn>
          )
        )}
      </div>
    </Card>
  )
}
