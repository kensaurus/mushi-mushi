/**
 * FILE: apps/admin/src/components/reports/OpenBugPane.tsx
 * PURPOSE: The open bug, beside the list (or alone where only one fits): one line to go back and to step
 *          to the next bug, then the whole report on its own scroll. A bug that fails to draw fails here,
 *          and the list beside it stays usable. On a phone the bugs that need you come one after the other
 *          (`way`, `place`, `band`: useNeedsYouRun).
 */

import { Suspense, useEffect, useRef, type ReactNode, type RefObject } from 'react'
import { useNavigationType } from 'react-router-dom'
import { Btn } from '../ui'
import { IconChevronDown, IconClose } from '../icons'
import { ErrorBoundary } from '../ErrorBoundary'
import { DetailSkeleton } from '../skeletons/DetailSkeleton'
import { PAGE_FOOT_SLOT_ID } from '../readout/ReadoutPanel'
import { PANE_PAD, PHONE_FOOT } from '../../lib/pageLayout'
import { OPEN_BUG_FOOT_ID, OPEN_BUG_LINE_ID, PANE_FOCUS } from '../../lib/bugPane'
import { usePhone } from '../../lib/phone'
import { usePhoneOwnLine } from '../phone/PhoneBar'

interface Props {
  id: string
  /** The bug's name in the list, said aloud when it opens and when j or k brings the next one. */
  title?: string
  paneRef: RefObject<HTMLElement | null>
  /** The list is hidden behind this bug: the way out says "Back to bugs". */
  alone: boolean
  onClose: () => void
  /** Absent when the bug is the first or the last of this page of the list, or not in it. */
  onPrevious?: () => void
  onNext?: () => void
  /** Where the way back goes when it is not the bug list ("Needs you"). */
  way?: string
  /** "2 of 4": which bug of a run this is. */
  place?: string
  /** What was just decided, above the bug. It outlives the step to the next one. */
  band?: ReactNode
  children: ReactNode
}

export function OpenBugPane({ id, title, paneRef, alone, onClose, onPrevious, onNext, way, place, band, children }: Props) {
  useKeptScroll(paneRef, id)
  const phone = usePhone()
  const inPhoneBar = usePhoneOwnLine(alone)
  const line = (
    <>
        <Btn kind="quiet" variant="invisible" size="sm" onClick={onClose} aria-keyshortcuts="Escape" title={alone ? 'Back to the list (Esc)' : 'Close this bug (Esc)'} className="gap-1.5 phone:min-h-11" data-testid="open-bug-close">
          {alone ? <IconChevronDown size={14} className="rotate-90" /> : <IconClose size={12} />}
          {alone ? (way ?? 'Back to bugs') : 'Close'}
        </Btn>
        <span id={OPEN_BUG_LINE_ID} className="ml-auto inline-flex items-center gap-1" />
        {place ? <span className="text-sm whitespace-nowrap tabular-nums text-fg-secondary" data-testid="open-bug-place">{place}</span> : null}
        {way && !onPrevious && !onNext ? null : (
          <span className="inline-flex items-center">
            <Step label="Previous bug" shortcut="k" onClick={onPrevious} up />
            <Step label="Next bug" shortcut="j" onClick={onNext} />
          </span>
        )}
    </>
  )
  return (
    <section
      ref={paneRef}
      // The pane is the scroller, so the keyboard needs to be able to stand in it.
      tabIndex={-1}
      aria-label={title ? `Open bug: ${title}` : 'Open bug'}
      className={`print-flow layout-nested @container relative h-full overflow-y-auto overscroll-y-contain [scrollbar-width:thin] bg-surface-raised ${PANE_FOCUS}`}
      data-testid="open-bug"
      data-open-bug={id}
    >
      {inPhoneBar ? inPhoneBar(line) : (
        <div className="no-print sticky top-0 z-20 flex h-10 items-center gap-1 border-b border-rule-subtle bg-surface-raised px-3 phone:h-11">{line}</div>
      )}
      {/* The keyboard stays in the pane from one bug to the next, so nothing else would say that it changed. */}
      <p className="sr-only" role="status" data-testid="open-bug-said">{title ?? (place ? `Bug ${place}` : null)}</p>
      {band}
      <div className={PANE_PAD}>
        <ErrorBoundary key={id} source="open-bug">
          <Suspense fallback={<DetailSkeleton label="Loading report" />}>{children}</Suspense>
        </ErrorBoundary>
        <div id={PAGE_FOOT_SLOT_ID} className="mt-4 empty:hidden" />
      </div>
      {/* On a phone the bug's one main step stands here, in the thumb's reach (BugStateBar). */}
      {phone && alone ? <div id={OPEN_BUG_FOOT_ID} className={PHONE_FOOT} data-launcher-clear="foot" data-testid="open-bug-foot" /> : null}
    </section>
  )
}

function Step({ label, shortcut, onClick, up = false }: { label: string; shortcut: string; onClick?: () => void; up?: boolean }) {
  return (
    <Btn kind="quiet" variant="invisible" size="sm" disabled={!onClick} onClick={onClick} aria-label={label} aria-keyshortcuts={shortcut} title={`${label} (${shortcut})`} className="h-8 w-8 p-0 disabled:bg-transparent phone:h-11 phone:w-11">
      <IconChevronDown size={14} className={up ? 'rotate-180' : ''} />
    </Btn>
  )
}

/** Where each bug was read to, for this visit: Back and Forward return there, a fresh open starts at the top. */
const readTo = new Map<string, number>()

function useKeptScroll(ref: RefObject<HTMLElement | null>, id: string) {
  const back = useNavigationType() === 'POP'
  const wasBack = useRef(back)
  wasBack.current = back
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const goal = wasBack.current ? (readTo.get(id) ?? 0) : 0
    el.scrollTop = goal
    // The report loads after the pane: follow until the place exists, or the person scrolls.
    let waiting = goal > 0
    const stop = () => { waiting = false }
    const grow = goal > 0 && typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => {
      if (!waiting) return
      el.scrollTop = goal
      if (Math.abs(el.scrollTop - goal) < 2) stop()
    }) : null
    for (const child of el.children) grow?.observe(child)
    const onScroll = () => { if (!waiting) readTo.set(id, el.scrollTop) }
    el.addEventListener('scroll', onScroll, { passive: true })
    el.addEventListener('wheel', stop, { passive: true })
    el.addEventListener('pointerdown', stop, { passive: true })
    el.addEventListener('keydown', stop)
    return () => {
      grow?.disconnect()
      el.removeEventListener('scroll', onScroll)
      el.removeEventListener('wheel', stop)
      el.removeEventListener('pointerdown', stop)
      el.removeEventListener('keydown', stop)
    }
  }, [ref, id])
}
