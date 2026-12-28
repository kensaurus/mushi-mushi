/**
 * FILE: apps/admin/src/components/split/PaneBody.tsx
 * PURPOSE: What a page of panes draws under its top line: the list, the line at its foot, and the pane
 *          beside it. The same on Fixes, Signals and Sign-offs. Where only the list fits, the page draws
 *          the detail in the list, or passes `back` to show the pane alone with a way back.
 *          `instead` (loading, an error, nothing yet) takes the whole space.
 *          The element `bodyRef` measures (lib/useWideBody.ts) is there from the first frame.
 */

import { useEffect, useRef, type ReactNode, type RefObject } from 'react'
import { PANE_PAD } from '../../lib/pageLayout'
import { IconChevronDown } from '../icons'
import { Btn } from '../ui'
import { ListDetailSplit } from './ListDetailSplit'
import { SidePane } from './SidePane'
import { usePhoneOwnLine } from '../phone/PhoneBar'

interface Props {
  bodyRef: RefObject<HTMLDivElement | null>
  /** Both panes fit; null until it is measured. */
  wide: boolean | null
  instead?: ReactNode
  /** Storage key of the list's width, and what the line between the panes resizes ("fix list"). */
  id: string
  listName: string
  /** The scrolling list, for the keys (lib/usePaneList.ts). */
  listRef: RefObject<HTMLDivElement | null>
  /** Stays above the list while it scrolls: its numbers and its filters. */
  head?: ReactNode
  list: ReactNode
  listTestId?: string
  /** PaneFoot: what else the pane can show. */
  foot?: ReactNode
  /** The pane: its name, the row it shows (another one starts at its top), and its content. */
  label: string
  itemId: string | null
  pane: ReactNode
  paneTestId?: string
  /** The pane's content goes to its edges and pads itself. */
  bare?: boolean
  /** Where only one fits, the row that was opened: the pane takes the list's place until this is pressed. */
  back?: { label: string; onBack: () => void; noun: string; onPrevious?: () => void; onNext?: () => void } | null
}

export function PaneBody({ bodyRef, wide, instead, id, listName, listRef, head, list, listTestId, foot, label, itemId, pane, paneTestId, bare, back }: Props) {
  const alone = wide === false && back ? back : null
  const inPhoneBar = usePhoneOwnLine(alone !== null)
  const backRef = useFocusAcross(alone !== null, itemId, listRef)
  const line = alone ? (
    <>
      <Btn ref={backRef} kind="quiet" variant="invisible" size="sm" onClick={alone.onBack} className="gap-1.5 phone:min-h-11" data-testid="pane-back">
        <IconChevronDown size={14} className="rotate-90" /> {alone.label}
      </Btn>
      {alone.onPrevious || alone.onNext ? (
        <span className="ml-auto inline-flex items-center">
          <Step label={`Previous ${alone.noun}`} onClick={alone.onPrevious} up />
          <Step label={`Next ${alone.noun}`} onClick={alone.onNext} />
        </span>
      ) : null}
    </>
  ) : null
  return (
    <div ref={bodyRef} className="flex min-h-0 w-full min-w-0 flex-1 flex-col">
      {instead ? (
        <div className={`layout-nested min-h-0 flex-1 overflow-y-auto bg-surface-raised ${PANE_PAD}`}>{instead}</div>
      ) : (
        <ListDetailSplit
          id={id}
          listName={listName}
          onPaper="list"
          only={wide ? null : alone ? 'detail' : 'list'}
          list={
            <>
              {wide ? head : null}
              {/* tabIndex: a click between the links puts the keyboard here, so the arrows go on from that row. */}
              <div ref={listRef} tabIndex={-1} className="print-flow relative min-h-0 flex-1 overflow-y-auto overscroll-y-contain bg-surface-raised outline-none! [scrollbar-width:thin]" data-testid={listTestId}>{wide ? null : head}{list}</div>
              {wide ? foot : null}
            </>
          }
          detail={wide || alone ? (
            <div className="flex h-full min-h-0 flex-col">
              {!line ? null : inPhoneBar ? inPhoneBar(line) : (
                <div className="no-print flex h-11 shrink-0 items-center border-b border-rule-subtle bg-surface-raised px-3">{line}</div>
              )}
              <div className="min-h-0 flex-1"><SidePane label={label} itemId={itemId} bare={bare} data-testid={paneTestId}>{pane}</SidePane></div>
            </div>
          ) : null}
        />
      )}
    </div>
  )
}

function Step({ label, onClick, up = false }: { label: string; onClick?: () => void; up?: boolean }) {
  return (
    <Btn kind="quiet" variant="invisible" size="sm" disabled={!onClick} onClick={onClick} aria-label={label} title={label} className="h-8 w-8 p-0 disabled:bg-transparent phone:h-11 phone:w-11">
      <IconChevronDown size={14} className={up ? 'rotate-180' : ''} />
    </Btn>
  )
}

/**
 * The pressed row is hidden behind what it opened, and the keyboard would fall back to the top of the page:
 * it goes to the way back, and from there to the row again. A page opened by its link moves nothing.
 */
function useFocusAcross(alone: boolean, itemId: string | null, listRef: RefObject<HTMLDivElement | null>) {
  const backRef = useRef<HTMLButtonElement | null>(null)
  const before = useRef(alone)
  const last = useRef(itemId)
  useEffect(() => {
    const was = before.current
    before.current = alone
    // One frame later: on a phone the way back moves into the console's header line first.
    if (alone && !was) {
      const frame = requestAnimationFrame(() => backRef.current?.focus({ preventScroll: true }))
      return () => cancelAnimationFrame(frame)
    }
    if (!alone && was && last.current) listRef.current?.querySelector<HTMLElement>(`[data-pane-row="${CSS.escape(last.current)}"] :is(a, button)`)?.focus()
  }, [alone, listRef])
  useEffect(() => {
    if (alone) last.current = itemId
  }, [alone, itemId])
  return backRef
}

/** One line at the foot of the list that opens something else about the page in the pane. */
export function PaneFoot({ title, words, shown, onShow, 'data-testid': testId }: { title: string; words: ReactNode; shown: boolean; onShow: () => void; 'data-testid'?: string }) {
  return (
    <button
      type="button"
      onClick={onShow}
      aria-current={shown || undefined}
      className={`no-print flex min-h-10 phone:min-h-11 w-full shrink-0 items-center gap-3 border-t-2 border-fg px-4 phone:py-2 text-left text-sm ${shown ? 'bg-ground-sky' : 'bg-ground-sage hover:bg-ground-sky'}`}
      data-pane-foot=""
      data-testid={testId}
    >
      <span className="ground-word shrink-0 text-fg">{title}</span>
      <span className="min-w-0 truncate text-fg-secondary phone:whitespace-normal phone:leading-snug">{words}</span>
      <span aria-hidden="true" className="ml-auto text-fg-muted">›</span>
    </button>
  )
}
