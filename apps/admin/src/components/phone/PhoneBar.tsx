/**
 * FILE: apps/admin/src/components/phone/PhoneBar.tsx
 * PURPOSE: The phone's one header line (ADR 0158): menu, page title, app, search and "…". The page's own
 *          title line (PageHeaderBar) hands its title and actions over, so nothing is said twice; an open
 *          bug or group puts its way back and its steps here instead. It slides away while one reads down
 *          and comes back on the way up or when the keyboard enters it.
 */

import { createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useLocation } from 'react-router-dom'
import { appChromeHeaderClass } from '../../lib/appChrome'
import { isMushiSelfEnabled } from '../../lib/mushi-self'
import { AT_REST, slide, usePhone, type SlideState } from '../../lib/phone'
import { JOURNEY_STEPS } from '../../lib/navRegistry'
import { stepOf } from '../../lib/sidebarTree'
import { IconMenu } from '../icons'
import { OrgSwitcher } from '../OrgSwitcher'
import { ProjectSwitcher } from '../ProjectSwitcher'
import { SearchButton } from '../SearchButton'
import { Btn } from '../ui'

interface Claims {
  owner: string | null
  claim: (id: string) => void
  release: (id: string) => void
}

/** First come, first served: a second title line on the page keeps its ordinary look. */
function useClaims(): Claims {
  const [owner, setOwner] = useState<string | null>(null)
  const claim = useCallback((id: string) => setOwner((cur) => cur ?? id), [])
  const release = useCallback((id: string) => setOwner((cur) => (cur === id ? null : cur)), [])
  return useMemo(() => ({ owner, claim, release }), [owner, claim, release])
}

function useClaim(claims: Claims | undefined, wanted: boolean): boolean {
  const id = useId()
  const claim = claims?.claim
  const release = claims?.release
  // Layout effect: settled before paint, so the page's own line never flashes first.
  useLayoutEffect(() => {
    if (!wanted || !claim || !release) return
    claim(id)
    return () => release(id)
  }, [wanted, claim, release, id])
  return wanted && claims?.owner === id
}

interface PhoneBarState {
  page: Claims
  /** The title line of what stands open inside the page: while it is there it speaks for the screen. */
  detail: Claims
  open: Claims
  title: HTMLElement | null
  more: HTMLElement | null
  /** After the page's own actions in "…". */
  moreEnd: HTMLElement | null
  own: HTMLElement | null
  /** The first line of the page's content. */
  lead: HTMLElement | null
  setTitle: (el: HTMLElement | null) => void
  setMore: (el: HTMLElement | null) => void
  setMoreEnd: (el: HTMLElement | null) => void
  setOwn: (el: HTMLElement | null) => void
  setLead: (el: HTMLElement | null) => void
}

const PhoneBarContext = createContext<PhoneBarState | null>(null)

export function PhoneBarProvider({ children }: { children: ReactNode }) {
  const phone = usePhone()
  const page = useClaims()
  const detail = useClaims()
  const open = useClaims()
  const [title, setTitle] = useState<HTMLElement | null>(null)
  const [more, setMore] = useState<HTMLElement | null>(null)
  const [moreEnd, setMoreEnd] = useState<HTMLElement | null>(null)
  const [own, setOwn] = useState<HTMLElement | null>(null)
  const [lead, setLead] = useState<HTMLElement | null>(null)
  const state = useMemo(() => ({ page, detail, open, title, more, moreEnd, own, lead, setTitle, setMore, setMoreEnd, setOwn, setLead }), [page, detail, open, title, more, moreEnd, own, lead])
  return <PhoneBarContext.Provider value={phone ? state : null}>{children}</PhoneBarContext.Provider>
}

/** For PageHeaderBar: draws its title and actions in the phone's line. Null where the page keeps its own line. `detail`: the title of what stands open in the page. */
export function usePhoneTitle(detail: boolean): ((title: ReactNode, more: ReactNode) => ReactNode) | null {
  const bar = useContext(PhoneBarContext)
  const mine = useClaim(detail ? bar?.detail : bar?.page, bar !== null)
  if (!bar || !mine) return null
  if (!detail && bar.detail.owner) return () => null
  return (title, more) => (
    <>
      {bar.title ? createPortal(title, bar.title) : null}
      {bar.more ? createPortal(more, bar.more) : null}
    </>
  )
}

/**
 * What stands open (a bug, a group) is a screen of its own on a phone: its way back and its steps take the
 * line, and the console's menu, app and search wait until it is closed. Null where it draws its own line.
 */
export function usePhoneOwnLine(wanted: boolean): ((line: ReactNode) => ReactNode) | null {
  const bar = useContext(PhoneBarContext)
  const mine = useClaim(bar?.open, bar !== null && wanted)
  if (!bar || !mine) return null
  return (line) => (bar.own ? createPortal(line, bar.own) : null)
}

/** For a menu inside what stands open: its entries join the page's "…", so a phone shows one, not two. Null elsewhere. */
export function usePhoneMore(): ((entries: ReactNode) => ReactNode) | null {
  const end = useContext(PhoneBarContext)?.moreEnd
  return end ? (entries) => createPortal(entries, end) : null
}

/**
 * Round what a person needs at once among a page's header actions (its main button, a scope that decides what
 * the page shows): on a phone it is the first line of the content, in full words, never behind "…".
 */
export function PhoneLead({ children }: { children: ReactNode }) {
  const bar = useContext(PhoneBarContext)
  if (!bar) return children
  return bar.lead ? createPortal(children, bar.lead) : null
}

/** Where PhoneLead's children go; PageHeaderBar draws it under the page's views. Nothing while it is empty. */
export function PhoneLeadSlot({ className = '' }: { className?: string }) {
  return <div ref={useContext(PhoneBarContext)?.setLead} data-phone-line="" className={`phone-lead flex flex-wrap items-center gap-2 empty:hidden ${className}`} data-testid="phone-lead" />
}

/** A bug or a group stands alone on the phone: the views of the page behind it wait. */
export function usePhoneOpen(): boolean {
  return useContext(PhoneBarContext)?.open.owner != null
}

/** The team's chip moves to wherever it can be seen; it stays mounted, because it settles which team the address means. */
const parked = typeof document === 'undefined' ? null : document.createElement('div')

export function PhoneBar({ onMenu, fallbackTitle, menuTeamSlot }: { onMenu: () => void; fallbackTitle: string; menuTeamSlot: HTMLElement | null }) {
  const bar = useContext(PhoneBarContext)
  const { pathname, search } = useLocation()
  const step = stepOf(pathname, search)
  const [moreOpen, setMoreOpen] = useState(false)
  const [teamSlot, setTeamSlot] = useState<HTMLElement | null>(null)
  const box = useRef<HTMLDivElement | null>(null)
  const line = useRef<HTMLElement | null>(null)
  const more = useRef<HTMLButtonElement | null>(null)
  const alone = bar?.open.owner != null
  const titled = bar?.page.owner != null || bar?.detail.owner != null
  const notice = useNotice(bar?.more ?? null)
  const away = useSlideAway(line, `${pathname}:${alone}`)

  useEffect(() => setMoreOpen(false), [pathname, alone])
  useEffect(() => {
    if (!moreOpen) return
    const onDown = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setMoreOpen(false) }
    // On the document: what stands in here comes through a portal, so React hands its clicks to the page it is from.
    const onClick = (e: MouseEvent) => {
      const hit = (e.target as Element).closest?.('.phone-more-panel :is(a, button)')
      // A list that opens in here stays; anything else has done its work.
      if (hit && ['dialog', 'false', null].includes(hit.getAttribute('aria-haspopup'))) setMoreOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      setMoreOpen(false)
      more.current?.focus()
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('click', onClick)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('click', onClick)
      document.removeEventListener('keydown', onKey)
    }
  }, [moreOpen])

  // On the menu's green it is the thin line over the app; in the app list, a chip on white.
  const team = <OrgSwitcher menu={menuTeamSlot ? 'wide' : undefined} />
  const at = menuTeamSlot ?? teamSlot ?? parked
  return (
    <header ref={line} data-phone-bar="" data-report-in-frame={isMushiSelfEnabled() ? '' : undefined} data-away={away || undefined} className={`step-bar no-print pt-[var(--safe-top)] border-b border-edge/60 ${appChromeHeaderClass}`}>
      {at ? createPortal(team, at) : null}
      {/* 44px, not rem: with larger text the buttons took the room of the page name. At 150 % the step's number (the menu shows it) makes room too. */}
      <div className="phone-bar-row flex h-12 items-center px-1 max-[18rem]:px-0">
        <div className={alone ? 'hidden' : 'contents'}>
          <Btn kind="quiet" type="button" variant="invisible" size="sm" onClick={onMenu} aria-label="Open navigation menu" className="size-[44px] max-[18rem]:size-[min(44px,2.25rem)] shrink-0 p-0">
            <IconMenu size={20} />
          </Btn>
        </div>
        <div className={alone ? 'flex min-w-0 flex-1 items-center' : 'hidden'} ref={bar?.setOwn} data-testid="phone-own-line" />
        {step && !alone ? <span className="step-number max-[18rem]:hidden!" data-number={JOURNEY_STEPS.indexOf(step) + 1} aria-hidden="true" /> : null}
        <h1 className={alone ? 'sr-only' : 'line-clamp-2 min-w-0 flex-1 pl-2 max-[18rem]:pl-0.5 text-base leading-tight font-semibold tracking-tight text-fg'} data-testid="phone-title">
          {titled ? null : fallbackTitle}
          <span ref={bar?.setTitle} />
        </h1>
        <div className={alone ? 'hidden' : 'contents'}>
          <ProjectSwitcher pictureOnly teamSlot={setTeamSlot} />
          <span className="[&>button]:size-[44px] max-[18rem]:[&>button]:size-[min(44px,2.25rem)]"><SearchButton /></span>
        </div>
        <div ref={box} className={titled ? 'contents' : 'hidden'}>
          <Btn
            ref={more}
            kind="quiet"
            type="button"
            variant="invisible"
            size="sm"
            onClick={() => setMoreOpen((v) => !v)}
            aria-label={notice ? `More for this page: ${notice}` : 'More for this page'}
            data-notice={notice || undefined}
            aria-expanded={moreOpen}
            className="phone-more relative size-[44px] max-[18rem]:size-[min(44px,2.25rem)] shrink-0 p-0 text-lg font-semibold no-underline!"
            data-testid="phone-more"
          >
            <span aria-hidden="true">⋯</span>
          </Btn>
          <span role="status" className="sr-only">{notice}</span>
          {/* Mounted while it is shut: a dialog a page's action opened must not close with it. */}
          <div
            hidden={!moreOpen}
            className="phone-more-panel absolute inset-x-0 top-full border-b border-edge bg-surface-raised px-4 py-2 shadow-raised"
            data-testid="phone-more-panel"
          >
            <div ref={bar?.setMore} />
            <div ref={bar?.setMoreEnd} />
          </div>
        </div>
      </div>
    </header>
  )
}

/** What an action behind "…" has to say by itself (`data-notice`): "…" gets a dot and says the same words. */
function useNotice(slot: HTMLElement | null): string {
  const [notice, setNotice] = useState('')
  useEffect(() => {
    if (!slot) return
    const read = () => setNotice([...slot.querySelectorAll<HTMLElement>('[data-notice]')].map((el) => el.dataset.notice).join(', '))
    read()
    const watch = new MutationObserver(read)
    watch.observe(slot, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-notice'] })
    return () => watch.disconnect()
  }, [slot])
  return notice
}

/** True while the line is slid away. `key`: another page, or something opened, starts with the line in view. */
function useSlideAway(line: { readonly current: HTMLElement | null }, key: string): boolean {
  const [away, setAway] = useState(false)
  const state = useRef<SlideState>(AT_REST)
  const scroller = useRef<Element | null>(null)
  useEffect(() => {
    state.current = AT_REST
    scroller.current = null
    setAway(false)
  }, [key])
  useEffect(() => {
    const onScroll = (e: Event) => {
      const el = e.target
      if (!(el instanceof HTMLElement) || !el.closest('#main-content') || el.scrollHeight <= el.clientHeight + 1) return
      if (scroller.current !== el) {
        // Another list or pane: start from where it stands.
        scroller.current = el
        state.current = { ...state.current, top: el.scrollTop, run: 0 }
        return
      }
      const next = slide(state.current, { top: el.scrollTop, height: el.scrollHeight, view: el.clientHeight }, e.timeStamp)
      const turned = next.away !== state.current.away
      // Someone is in the line: with the keyboard, or with one of its lists open.
      if (turned && next.away && line.current?.querySelector(':focus-visible, [aria-expanded="true"]')) return
      state.current = next
      if (turned) setAway(next.away)
    }
    const show = () => {
      if (!state.current.away) return
      state.current = { ...state.current, away: false, run: 0 }
      setAway(false)
    }
    const header = line.current
    document.addEventListener('scroll', onScroll, { capture: true, passive: true })
    header?.addEventListener('focusin', show)
    return () => {
      document.removeEventListener('scroll', onScroll, { capture: true })
      header?.removeEventListener('focusin', show)
    }
  }, [line])
  return away
}
