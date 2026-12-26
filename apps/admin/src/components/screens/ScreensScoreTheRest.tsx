/**
 * FILE: apps/admin/src/components/screens/ScreensScoreTheRest.tsx
 * PURPOSE: A check whose AI budget ran out before every screen was scored
 *          (g17, hhtp 2026-12-05: the budget held for 1 screen, the capture
 *          took 25, and 23 came back as raw 402s). This line says how many
 *          screens the budget covered and offers "Score the rest", which holds
 *          more budget only when the person presses it, at most the cost it
 *          names. "Score it anyway" is the same press for screens that look
 *          like the launch screen: a real screen is never stranded there.
 */

import { useState, type ReactNode } from 'react'
import { Btn } from '../ui'
import { useEntitlements } from '../../lib/useEntitlements'
import { HelpNote } from '../ui/HelpNote'
import { scoreTheRest, scoreTheRestUsd, type UploadProgress } from '../../lib/screens'

/** @internal Exported for tests only. Pure: the line for a check whose budget ran out. */
export function budgetLeftLine(left: number, covered: number): string {
  return `${left} ${left === 1 ? 'screen was' : 'screens were'} not scored: the AI budget held for this check covered ${covered} ${covered === 1 ? 'screen' : 'screens'}.`
}

/** @internal Exported for tests only. Pure: the button, with the most it can spend. */
export function scoreTheRestLabel(left: number): string {
  return `Score the rest (${left} ${left === 1 ? 'screen' : 'screens'}, up to $${scoreTheRestUsd(left).toFixed(2)})`
}

/** @internal Exported for tests only. Pure: the line for screens that look like the launch screen. */
export function looksLikeHomeLine(n: number): string {
  return n === 1
    ? '1 screen looks like the launch screen, with no words to compare, so it is not scored yet.'
    : `${n} screens look like the launch screen, with no words to compare, so they are not scored yet.`
}

/** @internal Exported for tests only. Pure: the button, with the most it can spend. */
export function scoreAnywayLabel(n: number): string {
  const most = `up to $${scoreTheRestUsd(n).toFixed(2)}`
  return n === 1 ? `Score it anyway (${most})` : `Score them anyway (${n} screens, ${most})`
}

export interface ScoreScreensProps {
  projectId: string
  runId: string
  appName: string
  onDone: () => void
}

function useScoreScreens({ projectId, runId, appName, onDone }: ScoreScreensProps, anyway?: readonly string[]) {
  const [progress, setProgress] = useState<UploadProgress | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const run = async () => {
    setBusy(true)
    setError(null)
    try {
      const r = await scoreTheRest(projectId, runId, appName, setProgress, anyway)
      const closing = r.errors.find((e) => e.startsWith('closing'))
      if (closing) setError(`The screens were scored, but the check did not close (${closing.replace(/^closing: /, '')}). Try again.`)
      else if (r.errors.length) setError(r.errors.slice(0, 3).join(' '))
      onDone()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The rest was not scored. Try again.')
    } finally {
      setBusy(false)
      setProgress(null)
    }
  }
  const working = progress ? (progress.step === 'grouping' || progress.step === 'done' ? 'Writing the summary… keep this page open.' : `Scoring ${progress.done} of ${progress.total} · keep this page open.`) : null
  return { run, busy, error, working }
}

/** "Score it anyway" for screens that look like the launch screen: the one status line (`line`), or one screen in its review. */
export function ScreensScoreAnyway({
  keys,
  line = false,
  primary = false,
  notes = null,
  testId = 'screens-score-anyway',
  ...props
}: ScoreScreensProps & { keys: readonly string[]; line?: boolean; primary?: boolean; notes?: ReactNode; testId?: string }) {
  const { run, busy, error, working } = useScoreScreens(props, keys)
  // The server refuses a viewer (ux-scorecard.ts), so only the line stays.
  const { canEditProject } = useEntitlements()
  if (!canEditProject && !line) return null
  return (
    <div data-tone={line ? 'warn' : undefined} className={line ? 'notice flex flex-col gap-1' : 'flex flex-col items-start gap-1'} role="status" data-testid={testId}>
      <p className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-sm text-fg">
        {line || working ? <span className="font-medium">{working ?? looksLikeHomeLine(keys.length)}</span> : null}
        {canEditProject ? <Btn kind="run" size="sm" variant={primary ? 'primary' : 'ghost'} onClick={() => void run()} disabled={busy}>
          {busy ? 'Scoring…' : scoreAnywayLabel(keys.length)}
        </Btn> : null}
      </p>
      {line && notes ? <p className="text-sm text-fg-secondary">{notes}</p> : null}
      {error ? (
        <p className="text-sm text-danger" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  )
}

export function ScreensScoreTheRest({
  left,
  covered,
  primary = true,
  notes = null,
  inGroup = false,
  ...props
}: ScoreScreensProps & {
  left: number
  covered: number
  primary?: boolean
  notes?: ReactNode
  /** Under the "Not scored" group's header, when the status line leads with another notice: no warning bar. */
  inGroup?: boolean
}) {
  const { run, busy, error, working } = useScoreScreens(props)
  const { canEditProject } = useEntitlements()
  return (
    <div
      data-tone={inGroup ? undefined : 'warn'}
      // On a phone the (i) takes a tap 44 px high: the room above keeps it off the group's header.
      className={inGroup ? 'flex flex-col items-start gap-1.5 max-sm:pt-3' : 'notice flex flex-col gap-1.5'}
      role="status"
      data-testid={inGroup ? 'screens-group-score-the-rest' : 'screens-budget-left'}
    >
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-sm text-fg">
        <HelpNote lead={<span className="font-medium">{working ?? budgetLeftLine(left, covered)}</span>} label="What scoring the rest costs">
          It holds more of this app&apos;s monthly AI budget for these screens only, and gives back what it does not use. {notes}
        </HelpNote>
        {canEditProject ? <Btn kind="run" size="sm" variant={primary ? 'primary' : 'ghost'} onClick={() => void run()} disabled={busy} data-testid="screens-score-the-rest">
          {busy ? 'Scoring…' : scoreTheRestLabel(left)}
        </Btn> : null}
      </div>
      {error ? (
        <p className="text-sm text-danger" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  )
}
