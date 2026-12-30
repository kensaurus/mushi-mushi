/**
 * FILE: apps/admin/src/components/MenuDoors.tsx
 * PURPOSE: The doors at the foot of the wide screen's menu (ADR 0174): what happened, Ask Mushi, help and a bug in
 *          the console itself. They stood in the bar over the page, which belongs to the page alone. Two and two
 *          with a word each; in the icon rail, Activity and Ask as tiles.
 */

import { useSyncExternalStore } from 'react'
import { Link } from 'react-router-dom'
import brandMark from '../assets/brand/mushi-mark.webp'
import { isAskMushiIntroSeen, markAskMushiIntroSeen, subscribeAskMushiIntro } from '../lib/askMushiIntro'
import { isMushiSelfEnabled, reportMushiBug } from '../lib/mushi-self'
import { IconBell, IconChat, IconInfo } from './icons'

interface MenuDoorsProps {
  rail: boolean
  unread: number
  activityOpen: boolean
  onActivity: () => void
  /** Null where there is no app to ask about. */
  ask: { open: boolean; onOpen: () => void } | null
}

const ROW = 'relative inline-flex min-h-6 min-w-0 items-center gap-1.5 whitespace-nowrap rounded-sm px-1 text-xs font-medium text-fg-secondary hover:bg-pine-raised hover:text-fg aria-expanded:bg-pine-raised aria-expanded:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand'

const seen = () => isAskMushiIntroSeen()

export function MenuDoors({ rail, unread, activityOpen, onActivity, ask }: MenuDoorsProps) {
  const introSeen = useSyncExternalStore(subscribeAskMushiIntro, seen, seen)
  const look = rail ? 'nav-rail-item' : ROW
  const icon = rail ? 'nav-rail-icon' : 'size-4 shrink-0'
  const word = rail ? 'nav-rail-word' : ''
  const dot = <span aria-hidden className={`size-1.5 shrink-0 rounded-full bg-brand ${rail ? 'absolute right-3 top-1.5' : ''}`} />
  const doors = (
    <>
      <button type="button" onClick={onActivity} aria-label={unread > 0 ? `Activity, ${unread} new` : 'Activity'} aria-expanded={activityOpen} title="What happened in this app, as it happens" className={look} data-testid="menu-activity">
        <IconBell className={icon} />
        <span className={word}>Activity</span>
        {unread > 0 ? dot : null}
      </button>
      {ask ? (
        <button
          type="button"
          onClick={() => {
            markAskMushiIntroSeen()
            ask.onOpen()
          }}
          aria-label="Ask Mushi"
          aria-expanded={ask.open}
          title="Ask how a page works or what to do next (Cmd/Ctrl+J)"
          className={look}
          data-tour-id="ask-mushi-launcher"
          data-testid="menu-ask-mushi"
        >
          <IconChat className={icon} />
          <span className={word}>{rail ? 'Ask' : 'Ask Mushi'}</span>
          {!introSeen && !ask.open ? dot : null}
        </button>
      ) : null}
    </>
  )
  if (rail) return doors
  return (
    <div className="on-pine grid grid-cols-[5fr_6fr] gap-x-1" data-testid="menu-doors">
      {doors}
      <Link to="/feedback" aria-label="Help & support" className={ROW} title="Help & support: ask a question or request a feature">
        <IconInfo className={icon} />
        Help
      </Link>
      {isMushiSelfEnabled() ? (
        // In the frame, where it covers nothing: the floating launcher stays away (`data-report-in-frame`).
        <button type="button" onClick={() => reportMushiBug({ category: 'bug' })} data-report-in-frame="" className={ROW} title="Something wrong in this console? Tell the Mushi Mushi team">
          <img src={brandMark} alt="" width={16} height={16} className="size-4" draggable={false} />
          Report a bug
        </button>
      ) : null}
    </div>
  )
}
