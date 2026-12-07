/**
 * FILE: apps/admin/src/components/StatusBannerAction.tsx
 * PURPOSE: Consistent CTA for page status banners — primary for warn/danger
 *          (action required), ghost for informational states.
 */

import { Btn } from './ui'
import type { ButtonKind } from '../lib/buttonKind'
import type { StatusBannerTone } from './StatusBannerShell'

interface StatusBannerActionProps {
  /** Most banner actions switch a tab or open a page. Refresh is `bring`; a job is `run`. */
  kind?: ButtonKind
  label: string
  to?: string
  onClick?: () => void
  tone?: StatusBannerTone
  emphasis?: 'auto' | 'primary' | 'ghost'
  loading?: boolean
  disabled?: boolean
}

export function StatusBannerAction({
  kind = 'open',
  label,
  to,
  onClick,
  tone = 'info',
  emphasis = 'auto',
  loading,
  disabled,
}: StatusBannerActionProps) {
  const variant =
    emphasis === 'auto'
      ? tone === 'danger' || tone === 'warn'
        ? 'primary'
        : 'ghost'
      : emphasis

  return (
    <Btn kind={kind} size="sm" variant={variant} to={to} onClick={onClick} loading={loading} disabled={disabled}>
      {label}
    </Btn>
  )
}
