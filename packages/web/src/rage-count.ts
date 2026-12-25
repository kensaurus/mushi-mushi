/**
 * FILE: packages/web/src/rage-count.ts
 * PURPOSE: Rage clicks per session (review r3 P2-1, decision D26, lead on the owner's
 *          delegation), for promise N2's "Rage clicks per 1,000 sessions". The rage-click prompt
 *          only opened the widget, so nothing reached the server unless the person then sent a
 *          report.
 *
 *          A count, nothing else: no element, text, address or position. It is kept in the tab
 *          (sessionStorage, beside the session's id), so a full page load carries on with it. It
 *          rides on the session tracker's own requests (core `payloadExtra`), never a request of
 *          its own:
 *            session_start      `rage_clicks: 0` for a new session, so the server stores 0 and a
 *                               quiet session is a measured zero (NULL = did not count); the total
 *                               so far when a page load goes on with the session;
 *            session_heartbeat  the running total, when it grew since it was last sent (an
 *                               idle-stopped session sends no session_end);
 *            session_end        the running total, when above 0.
 *          A total, never a delta: the server keeps the latest, so a second hide or a lost
 *          request cannot double-count. Requests pass the session gate (analytics.enabled,
 *          DNT / GPC, bots, consent), so nothing leaves before consent; a click before the first
 *          session_start is dropped when it resets the count. While consent is denied mid-page
 *          nothing is counted (`pause`), so a later grant never sends clicks made in between; the
 *          total so far is kept, since the server already holds it.
 */

import { getSessionId, type MushiSessionEventPayload } from '@mushi-mushi/core'

const KEPT_KEY = 'mushi_visit_clicks'

/**
 * The rage clicks this tab's session had when its last page was left; null when this page is the
 * session's first. The session tracker's first request keeps the number, so nothing is stored
 * before the person's consent.
 */
export function clicksOfEarlierPages(): number | null {
  try {
    const [id, clicks] = (sessionStorage.getItem(KEPT_KEY) ?? '').split(' ')
    return id === getSessionId() ? Number(clicks) || 0 : null
  } catch {
    return null
  }
}

/** Keep the session's rage clicks for the tab's next page; also the mark that a page was loaded. */
export function keepClicks(clicks: number): void {
  try {
    sessionStorage.setItem(KEPT_KEY, `${getSessionId()} ${clicks}`)
  } catch {
    // No storage: each page counts for itself, as before.
  }
}

/** The server's bound (end_user_sessions.rage_clicks): past it the request would be refused. */
const MAX_RAGE_CLICKS = 10_000

export interface RageCounter {
  /** One rage click in the current session. */
  note: () => void
  /** Stop (true) or resume (false) counting: consent denied, then granted again. */
  pause: (paused: boolean) => void
  /** The session tracker's `payloadExtra`. */
  extra: (kind: MushiSessionEventPayload['kind']) => Partial<MushiSessionEventPayload> | undefined
}

export function createRageCounter(): RageCounter {
  let clicks = 0
  let sent = 0
  let paused = false
  let started = false
  return {
    note() {
      if (paused || !started || clicks >= MAX_RAGE_CLICKS) return
      keepClicks(++clicks)
    },
    pause(p) {
      paused = p
    },
    extra(kind) {
      if (kind === 'session_start') {
        started = true
        clicks = sent = clicksOfEarlierPages() ?? 0
        return { rage_clicks: clicks }
      }
      if (clicks > 0 && (kind === 'session_end' || (kind === 'session_heartbeat' && clicks !== sent))) {
        sent = clicks
        return { rage_clicks: clicks }
      }
      return undefined
    },
  }
}
