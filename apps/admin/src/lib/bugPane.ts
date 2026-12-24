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

export interface BugPane {
  /** The bug changed on the server: read the list again. */
  onChanged: () => void
  /** The bug was read, so its row is no longer unseen. */
  onSeen: (reportId: string) => void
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
