/**
 * FILE: apps/admin/src/components/NextStep.tsx
 * PURPOSE: A page's place for "no data": the setup step that is missing, else the page's own empty words.
 *          Which step it is comes from lib/useNextStep.ts. What needs you once an app is set up is Home's list
 *          and the menu's (ADR 0176).
 */

import type { ReactNode } from 'react'
import { useNextStep, type SetupBlocker } from '../lib/useNextStep'
import { trackAdHoc } from '../lib/track'
import { IconFlag } from './icons'
import { Btn, EmptyState } from './ui'

interface NextStepProps {
  /** What blocks this page when missing. Order matters: first incomplete wins. */
  requires: SetupBlocker[]
  /** Title for "everything is set up but no data yet". */
  emptyTitle: string
  emptyDescription?: string
  /** Action for the "no data yet" path (e.g. a Refresh button). */
  emptyAction?: ReactNode
  /** Illustration above the title on the "no data yet" path. */
  emptyIcon?: ReactNode
  /** Illustration while a setup step is blocking; defaults to the stage icon. */
  blockedIcon?: ReactNode
  emptyHints?: string[]
}

export function NextStep({ requires, emptyTitle, emptyDescription, emptyAction, emptyIcon, blockedIcon, emptyHints }: NextStepProps) {
  const { step, loading } = useNextStep({ kind: 'prerequisites', requires })
  if (loading) return null
  if (!step) return <EmptyState icon={emptyIcon} title={emptyTitle} description={emptyDescription} action={emptyAction} hints={emptyHints} />
  const { to, label } = step.cta
  return (
    <EmptyState
      icon={blockedIcon ?? emptyIcon ?? <IconFlag size={18} />}
      title={step.title}
      description={step.why}
      action={
        <Btn kind="open" to={to} size="sm" variant="primary" onClick={() => trackAdHoc('next_step_clicked', { tone: 'plan', to: to.split('?')[0] })}>
          {label} <span aria-hidden="true">→</span>
        </Btn>
      }
    />
  )
}
