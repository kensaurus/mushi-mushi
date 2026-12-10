/**
 * FILE: packages/web/src/rage-count.ts
 * PURPOSE: Rage clicks per session (review r3 P2-1, decision D26, lead on the owner's
 *          delegation), for promise N2's "Rage clicks per 1,000 sessions". The rage-click prompt
 *          only opened the widget, so nothing reached the server unless the person then sent a
 *          report.
 *
 *          A count in memory, nothing else: no element, text, address or position. It rides on
 *          the session tracker's own requests (core `payloadExtra`), never a request of its own:
 *            session_start      `rage_clicks: 0` — the count starts over, and the server stores 0,
 *                               so a quiet session is a measured zero (NULL = did not count);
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

import type { MushiSessionEventPayload } from '@mushi-mushi/core'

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
  return {
    note() {
      if (!paused && clicks < MAX_RAGE_CLICKS) clicks++
    },
    pause(p) {
      paused = p
    },
    extra(kind) {
      if (kind === 'session_start') {
        clicks = sent = 0
        return { rage_clicks: 0 }
      }
      if (clicks > 0 && (kind === 'session_end' || (kind === 'session_heartbeat' && clicks !== sent))) {
        sent = clicks
        return { rage_clicks: clicks }
      }
      return undefined
    },
  }
}
