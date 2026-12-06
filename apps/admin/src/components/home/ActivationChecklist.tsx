/**
 * FILE: apps/admin/src/components/home/ActivationChecklist.tsx
 * PURPOSE: Home's "First steps": the account's three activation steps
 *          (lib/activationChecklist.ts), one line each with a done mark, and
 *          one button for the next open step. The page decides whether it
 *          shows at all; once every step is done it is gone.
 */

import { Btn, Section } from '../ui'
import { IconCheck } from '../icons'
import type { ActivationChecklistView } from '../../lib/activationChecklist'

interface Props {
  view: ActivationChecklistView
  /** Something else on Home is already the main button (Needs you), so this one is quiet. */
  quiet?: boolean
}

export function ActivationChecklist({ view, quiet = false }: Props) {
  return (
    <Section
      title="First steps"
      id="home-first-steps"
      action={<span className="text-2xs text-fg-muted">{view.doneCount} of 3 done</span>}
    >
      <div className="flex flex-wrap items-end justify-between gap-3" data-testid="home-first-steps">
        <ol className="min-w-0 space-y-1">
          {view.rows.map((row) => (
            <li key={row.id} className="flex flex-wrap items-center gap-x-2 text-sm" data-testid={`home-first-step-${row.id}`} data-done={row.done}>
              <span
                aria-hidden
                className={`inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${
                  row.done ? 'border-ok bg-ok text-white' : 'border-edge'
                }`}
              >
                {row.done && <IconCheck className="h-3 w-3" />}
              </span>
              <span className={row.done ? 'text-fg-muted line-through' : 'text-fg'}>{row.label}</span>
              <span className="sr-only">{row.done ? '(done)' : '(not done yet)'}</span>
              {row.why ? (
                <p className="basis-full pl-6 text-2xs text-fg-muted" data-testid={`home-first-step-${row.id}-why`}>
                  {row.why}
                </p>
              ) : null}
            </li>
          ))}
        </ol>
        <Btn size="sm" variant={quiet ? 'ghost' : 'primary'} to={view.next.to} data-testid="home-first-steps-next">
          {view.next.label}
        </Btn>
      </div>
    </Section>
  )
}
