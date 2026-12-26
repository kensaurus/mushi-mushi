/**
 * FILE: apps/admin/src/components/signal/Stations.tsx
 * PURPOSE: The steps of a setup as stations on a line, as Connect and Set up both show them: a mark per
 *          step, how it stands under its name, and the open step's own controls below the line. The page
 *          decides which step is open, so only one is; its body mounts only while open.
 *
 *          With room the line runs across and the open step's body takes the whole width under it. On a
 *          phone it runs down, and the body stands under its own step. The marks and the line are those of
 *          StepLine, which is for a run to read; a station is there to be pressed.
 */

import type { CSSProperties, KeyboardEventHandler, MouseEventHandler, ReactNode } from 'react'
import { reachedStep } from './StepLine'
import { StatusMark, type RunStatus } from './StatusMark'

export interface Station {
  /** The address other pages link to; the body is `<id>-body`. */
  id: string
  step: string
  label: string
  /** How the step stands, in a few words. */
  summary: ReactNode
  status: RunStatus
  /** What a press does ("Start", "Hide"); null while the step's state is still being read. */
  verb: string | null
  open: boolean
  done: boolean
  /** The next step to do. */
  current?: boolean
  onToggle: () => void
  /** Called when the person uses the open body, by pointer or keyboard. */
  onUse?: () => void
  /** A second address that lands on this step. */
  alsoAt?: string
  body: () => ReactNode
}

export function Stations({ stations, label, 'data-testid': testId }: { stations: readonly Station[]; /** What the steps set up. */ label: string; 'data-testid'?: string }) {
  const at = reachedStep(stations)
  // The line under the steps is the open step's edge. With none open, what follows draws its own.
  const anyOpen = stations.some((s) => s.open)
  return (
    <div className="@container">
      <ol
        aria-label={label}
        data-testid={testId}
        className="panel-bleed relative @3xl:grid @3xl:grid-cols-[repeat(var(--stations),minmax(0,1fr))]"
        style={{ '--stations': stations.length } as CSSProperties}
      >
        {stations.map((s, i) => {
          const use: { onClickCapture?: MouseEventHandler; onKeyDownCapture?: KeyboardEventHandler } = s.onUse ? { onClickCapture: s.onUse, onKeyDownCapture: s.onUse } : {}
          const last = i === stations.length - 1
          return (
            // The step's own box goes away with room, so its button and its body are cells of the line's grid;
            // the addresses need a box to scroll to, and have one of their own.
            <li key={s.step} className="@3xl:contents" data-step={s.step} data-done={s.done || undefined} data-status={s.status}>
              <span id={s.id} className="absolute scroll-mt-chrome" aria-hidden="true" />
              {s.alsoAt ? <span id={s.alsoAt} className="absolute scroll-mt-chrome" aria-hidden="true" /> : null}
              <button
                type="button"
                aria-expanded={s.open}
                aria-controls={`${s.id}-body`}
                aria-current={s.current ? 'step' : undefined}
                onClick={s.onToggle}
                // mushi-mushi-allowlist: the text takes the rest of the row, the mark and the verb their own width
                className={`group grid min-h-11 w-full min-w-0 grid-cols-[auto_minmax(0,1fr)_auto] content-start items-center gap-x-3 pt-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand phone:px-4 @3xl:row-start-1 @3xl:grid-cols-1 @3xl:border-b-2 @3xl:pt-1 @3xl:pb-3 ${s.open ? '@3xl:border-fg' : anyOpen ? '@3xl:border-edge-subtle' : '@3xl:border-transparent'}`}
              >
                <span className="row-span-2 flex flex-col items-center gap-1 self-stretch @3xl:row-span-1 @3xl:mb-2 @3xl:flex-row @3xl:gap-2">
                  <StatusMark status={s.status} size={20} />
                  {last ? null : (
                    <span
                      aria-hidden="true"
                      data-joint={i < at ? 'done' : 'ahead'}
                      className={`min-h-2 flex-1 border-l-2 @3xl:mr-2 @3xl:min-h-0 @3xl:border-t-2 @3xl:border-l-0 ${i < at ? 'border-solid border-fg-secondary' : 'border-dotted border-edge'}`}
                    />
                  )}
                </span>
                <span className="min-w-0 text-sm font-semibold text-fg">{`${i + 1}. ${s.label}`}</span>
                <span className="col-start-2 col-end-4 row-start-2 min-w-0 pb-2 text-sm text-fg-secondary [overflow-wrap:anywhere] @3xl:col-auto @3xl:row-auto @3xl:pr-4 @3xl:pb-0">{s.summary}</span>
                {/* The verb names its step: three bare "Change" links read the same (scorecard 2026-12-02). */}
                {s.verb ? <span className="col-start-3 row-start-1 text-sm font-medium text-link group-hover:underline @3xl:col-auto @3xl:row-auto @3xl:mt-1">{s.verb}</span> : null}
              </button>
              {s.open ? (
                <div id={`${s.id}-body`} className="min-w-0 pt-2 pb-4 phone:px-4 @3xl:col-span-full @3xl:row-start-2 @3xl:pt-4 @3xl:pb-0" {...use}>
                  {s.body()}
                </div>
              ) : null}
            </li>
          )
        })}
      </ol>
    </div>
  )
}
