/**
 * "Shipped in PR #N" for a fix whose PR closed without merging because its
 * change shipped in another PR, such as a batch (F1, 2026-12-04). The person
 * names that PR; Mushi checks it is merged and mentions this fix, then marks
 * the bug fixed and records the link. Used by the fix row's details and the
 * report page (lib/shippedIn.ts decides when it shows).
 */

import { useState } from 'react'
import { Btn, Input } from '../ui'
import { apiFetch } from '../../lib/supabase'
import { useToast } from '../../lib/toast'
import { describeShippedIn, type CiRefreshResult } from '../../lib/fixRetry'
import { shippedInPr, type ShippedInFields } from '../../lib/shippedIn'

export function ShippedInForm({
  fixId,
  prNumber,
  onLinked,
  variant = 'primary',
  testIdPrefix = 'fix',
}: {
  fixId: string
  /** The fix's own (closed) PR, named in the sentence when known. */
  prNumber?: number | null
  onLinked?: () => void
  /** 'ghost' where the page already has its main button. */
  variant?: 'primary' | 'ghost'
  testIdPrefix?: string
}) {
  const toast = useToast()
  const [pr, setPr] = useState('')
  const [busy, setBusy] = useState(false)
  const n = Number(pr.replace(/^#/, '').trim())
  const valid = Number.isSafeInteger(n) && n > 0
  const link = async () => {
    if (!valid || busy) return
    setBusy(true)
    try {
      const res = await apiFetch<CiRefreshResult>(`/v1/admin/fixes/${fixId}/refresh-ci`, { method: 'POST', body: JSON.stringify({ shippedIn: n }) })
      const out = describeShippedIn(n, res)
      if (out.tone === 'success') toast.success(out.title, out.description)
      else toast.error(out.title, out.description)
      if (res.ok && res.data?.shipped?.linked) onLinked?.()
    } catch {
      toast.error(`Not linked to #${n}`, 'Check your connection and try again.')
    } finally {
      setBusy(false)
    }
  }
  const own = prNumber ? `PR #${prNumber}` : 'This PR'
  return (
    <form
      className="flex flex-wrap items-end gap-2 border-t border-rule-subtle pt-2 text-xs"
      data-testid={`${testIdPrefix}-shipped-in`}
      onSubmit={(e) => {
        e.preventDefault()
        void link()
      }}
    >
      <p className="w-full text-fg-secondary">{own} closed without merging. If its change shipped in another PR, such as a batch, link that PR.</p>
      <div className="w-28">
        <Input label="Shipped in PR #" inputMode="numeric" value={pr} onChange={(e) => setPr(e.target.value)} placeholder="1339" />
      </div>
      <Btn size="sm" variant={variant} type="submit" disabled={!valid} loading={busy} data-testid={`${testIdPrefix}-shipped-in-link`}>
        Link
      </Btn>
    </form>
  )
}

/** "Shipped in PR #N ↗" once the fix is linked to the merged PR that shipped it; nothing before. */
export function ShippedInLink({ fix, className = '', testId = 'fix-shipped-in-pr' }: { fix: ShippedInFields; className?: string; testId?: string }) {
  const via = shippedInPr(fix)
  if (!via) return null
  const text = `Shipped in PR #${via.number}`
  return via.url ? (
    <a
      href={via.url}
      target="_blank"
      rel="noopener noreferrer"
      className={`text-accent hover:text-accent-hover underline ${className}`}
      onClick={(e) => e.stopPropagation()}
      data-testid={testId}
    >
      {text} ↗
    </a>
  ) : (
    <span className={className} data-testid={testId}>
      {text}
    </span>
  )
}
