/**
 * FILE: apps/admin/src/components/reports/useNeedsYouRun.tsx
 * PURPOSE: On a phone, the bugs that need you one after the other (docs/execplans/console-on-the-phone.md
 *          item 7): the way back, "2 of 4", the steps, and what happens after a decision. The order is the
 *          one the list had when the person started (lib/needsYouRun). Null for a bug opened from anywhere
 *          else, and on every wider screen: there the bug list says what comes next.
 */

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import type { BugDecision } from '../../lib/bugPane'
import { clearLastGood } from '../../lib/lastGoodCache'
import { decideInRun, placeInRun, readRun, type RunEntry } from '../../lib/needsYouRun'
import { reportDetailPath } from '../../lib/reportUrl'
import { useToast } from '../../lib/toast'
import { decisionWords, RunBand } from './RunBand'

interface RunSteps {
  way: string
  place?: string
  onClose: () => void
  onPrevious?: () => void
  onNext?: () => void
  band: ReactNode
}

export function useNeedsYouRun(openId: string | undefined, phone: boolean): { steps: RunSteps | null; onDecided: (decision: BugDecision) => boolean } {
  const [params] = useSearchParams()
  const navigate = useNavigate()
  const toast = useToast()
  const [last, setLast] = useState<BugDecision | null>(null)
  const active = phone && Boolean(openId) && params.get('from') === 'fixes'
  const run = active ? readRun() : null
  const place = run && openId ? placeInRun(run, openId) : null

  // Every step replaces the last one, so the phone's own way back is one tap to the list.
  const go = (e: RunEntry) => void navigate(reportDetailPath(e.reportId, e.projectId, { from: 'fixes' }), { replace: true })
  const step = (e: RunEntry | undefined) => (e ? () => { setLast(null); go(e) } : undefined)
  const leave = () => void navigate('/fixes', { replace: true })

  const decide = (d: BugDecision): boolean => {
    if (!place) return false
    const result = decideInRun(d.reportId)
    if (!result) return false
    // The list and Home read again, instead of first showing the bugs that were just decided.
    clearLastGood()
    const says = decisionWords(d) ? d : null
    // An answer for a bug the person has left already: say it, and leave them where they are.
    if (d.reportId !== openId || result.next) {
      setLast(says)
      if (d.reportId === openId && result.next) go(result.next)
      return true
    }
    if (says) toast.success(decisionWords(d)!)
    if (result.left === 0) void navigate('/dashboard', { replace: true })
    else leave()
    return true
  }
  // The bug that asks may be gone by the time the server answers: always the present screen decides.
  const latest = useRef<typeof decide | null>(decide)
  latest.current = decide
  useEffect(() => () => { latest.current = null }, [])
  const onDecided = useCallback((d: BugDecision) => latest.current?.(d) ?? false, [])

  if (!active) return { steps: null, onDecided }
  const several = place && place.of > 1 ? place : null
  return {
    steps: {
      way: place ? 'Needs you' : 'Fixes',
      place: several ? `${several.at} of ${several.of}` : undefined,
      onClose: leave,
      onPrevious: step(several?.previous),
      onNext: step(several?.next),
      band: last ? <RunBand key={last.reportId} decision={last} onGone={() => setLast(null)} /> : null,
    },
    onDecided,
  }
}
