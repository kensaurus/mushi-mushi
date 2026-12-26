/**
 * FILE: apps/admin/src/lib/bugPane.ts
 * PURPOSE: What an open bug tells the list beside it. The bug page renders in the list's Outlet, so a
 *          triage, a dismissal or a started fix there refreshes the row here. Null where there is no list
 *          (a test, a page outside Bugs).
 */

import { useOutletContext } from 'react-router-dom'

/** The open bug's own line (components/reports/OpenBugPane): the bug page puts its copy-link and help there. */
export const OPEN_BUG_LINE_ID = 'open-bug-line'
/** On a phone, the foot of the open bug: its one main step stands there. */
export const OPEN_BUG_FOOT_ID = 'open-bug-foot'

/** What a person decided about the open bug, said only once the server took it. */
export interface BugDecision {
  reportId: string
  /** The app's name, for the note above the next bug. */
  app: string | null
  /** 'sent' and 'deleted': the page that did it says so itself. */
  kind: 'fix' | 'merged' | 'closed' | 'sent' | 'deleted'
  /** 'closed': the server's words for what the close did. */
  line?: string
  /** 'fix': the run that Stop ends. */
  dispatchId?: string
}

export interface BugPane {
  /** The bug changed on the server: read the list again. */
  onChanged: () => void
  /** The bug was read, so its row is no longer unseen. */
  onSeen: (reportId: string) => void
  /**
   * The person decided, and the server agreed. True: this pane says so and brings the next bug, so the page
   * neither says it again nor reads the bug again. Never called for a refusal or for a change that decides nothing.
   */
  onDecided?: (decision: BugDecision) => boolean
}

export function useBugPane(): BugPane | null {
  return useOutletContext<BugPane | null>() ?? null
}

/**
 * The keyboard is in this pane because the page moved it there (nothing else can: tabIndex -1). Its first
 * line, the bar on top, gets a line in the accent colour; a frame round the whole pane read as an error.
 * The `!` is needed: the console's own :focus-visible frame (styles/components.css) sits outside the layers.
 */
export const PANE_FOCUS = 'focus-visible:outline-none! [&:focus-visible>:first-child]:shadow-[inset_0_-2px_0_0_var(--color-accent)]'
