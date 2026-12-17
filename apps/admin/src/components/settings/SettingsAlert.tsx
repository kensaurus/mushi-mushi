/**
 * FILE: apps/admin/src/components/settings/SettingsAlert.tsx
 * PURPOSE: The one alert at the top of a Settings tab (ADR 0147): what stopped, what happens
 *          meanwhile, and the button that fixes it. A tab shows at most one, and none when nothing
 *          needs the person: every smaller notice sits in the row it is about.
 */

import type { ReactNode } from 'react'
import { StatusGlyph, TONE_INK } from '../signal/StatusGlyph'

const SURFACE: Record<'danger' | 'warn', string> = {
  danger: 'border-st-failed/55 bg-st-failed-soft',
  warn: 'border-st-waiting/55 bg-st-waiting-soft',
}

export function SettingsAlert({
  tone,
  title,
  children,
  action,
  'data-testid': testId = 'settings-alert',
}: {
  tone: 'danger' | 'warn'
  title: ReactNode
  /** What happens meanwhile, in one short sentence. */
  children?: ReactNode
  action?: ReactNode
  'data-testid'?: string
}) {
  return (
    <div role="status" data-keep-frame="" data-testid={testId} className={`flex flex-wrap items-center gap-x-4 gap-y-2 rounded-md border px-4 py-2.5 ${SURFACE[tone]}`}>
      <div className="flex min-w-0 flex-1 basis-72 items-start gap-2 text-sm">
        <StatusGlyph tone={tone} className="mt-1" />
        <div className="min-w-0">
          <span className={`font-semibold ${TONE_INK[tone]}`}>{title}</span> {children ? <span className="text-fg-secondary">{children}</span> : null}
        </div>
      </div>
      {action ? <div className="shrink-0">{action}</div> : null}
    </div>
  )
}
