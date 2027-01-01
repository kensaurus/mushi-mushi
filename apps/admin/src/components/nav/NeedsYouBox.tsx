/**
 * FILE: apps/admin/src/components/nav/NeedsYouBox.tsx
 * PURPOSE: "Needs you" at the top of the menu, on every page (ADR 0176): Home's own list in Home's order, each row a
 *          number, a few words and the way to where Home's button goes. It is the one place in the menu with a number
 *          that waits for you; the pages under it carry none.
 *
 *          A list that could not be read says so. "Nothing needs you" is only said when every read answered.
 */

import { Link } from 'react-router-dom'
import type { MenuNeed } from '../../lib/homeList'
import type { MenuNeeds } from '../../lib/useMenuNeeds'
import { getStoredProjectScopeMode, openAppOnly } from '../../lib/projectScope'

/** Rows before "2 more things on Home": with five things and a step open, the five steps and Settings still fit a 900 px screen. */
const SHOWN = 3

/** One thing too many is shown, never counted: "1 more" of what? */
export const rowsShown = (n: number): number => (n === SHOWN + 1 ? n : Math.min(n, SHOWN))

/** `first`: the strong row, and it says why: the colour alone read as an alarm (newcomers, 2027-01-01). */
function Row({ need, first, alone, onOpen }: { need: MenuNeed; first: boolean; alone: boolean; onOpen: () => void }) {
  const look = { className: 'needs-row', 'data-first': first ? '' : undefined, onClick: onOpen }
  const words = (
    <>
      {first && !alone ? 'First: ' : null}
      {need.count === null ? null : <b className="tabular-nums">{need.count.toLocaleString('en-US')}</b>} {need.words}
    </>
  )
  return (
    <li data-need={need.id}>
      {need.external ? (
        <a {...look} href={need.to} target="_blank" rel="noreferrer">{words}<span className="sr-only"> (opens GitHub)</span></a>
      ) : (
        <Link {...look} to={need.to}>{words}</Link>
      )}
    </li>
  )
}

export function NeedsYouBox({ needs: { summary, retry }, projectId, appName, onHome = false, onNavigate }: {
  needs: MenuNeeds
  projectId: string
  /** Named while the pages show every app: the list is one app's. */
  appName: string | null
  /** Home lists the rest under it. */
  onHome?: boolean
  onNavigate: () => void
}) {
  // As Home's buttons do: the row opens this app's things, not every app's together.
  const open = () => {
    if (getStoredProjectScopeMode() === 'all') openAppOnly(projectId)
    onNavigate()
  }
  const rows = summary?.needs ?? []
  const shown = rowsShown(rows.length)
  const more = rows.length - shown
  return (
    <section className="needs-box" aria-labelledby="menu-needs-title" aria-busy={summary === null} data-testid="menu-needs">
      <h2 id="menu-needs-title" className="needs-title">{appName ? `Needs you in ${appName}` : 'Needs you'}</h2>
      {rows.length > 0 ? (
        <ol>
          {rows.slice(0, shown).map((need, i) => <Row key={need.id} need={need} first={i === 0} alone={rows.length === 1} onOpen={open} />)}
        </ol>
      ) : null}
      {more <= 0 ? null : onHome ? <p className="needs-line">{more} more things on this page</p> : <Link to="/dashboard" onClick={open} className="needs-more">{more} more things on Home</Link>}
      {summary === null ? (
        <p className="needs-line">Checking…</p>
      ) : summary.unread ? (
        <p className="needs-line" role="status">
          Could not check. <button type="button" onClick={retry} className="font-semibold underline">Try again</button>
        </p>
      ) : summary.partial ? (
        <p className="needs-line" role="status">
          {rows.length > 0 ? 'Some checks did not answer.' : 'Nothing so far. Some checks did not answer.'}{' '}
          <button type="button" onClick={retry} className="font-semibold underline">Try again</button>
        </p>
      ) : rows.length === 0 ? (
        <p className="needs-line">
          {summary.securityOpen > 0
            ? `Nothing to press. ${summary.securityOpen.toLocaleString('en-US')} possible security ${summary.securityOpen === 1 ? 'problem is' : 'problems are'} being handled.`
            : 'Nothing needs you'}
        </p>
      ) : null}
    </section>
  )
}
