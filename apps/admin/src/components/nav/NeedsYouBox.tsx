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

/** Rows before "and 2 more". */
const SHOWN = 4

function Row({ need, first, onOpen }: { need: MenuNeed; first: boolean; onOpen: () => void }) {
  const look = { className: 'needs-row', 'data-first': first ? '' : undefined, onClick: onOpen }
  const words = (
    <>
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

export function NeedsYouBox({ needs: { summary, retry }, projectId, appName, onNavigate }: {
  needs: MenuNeeds
  projectId: string
  /** Named while the pages show every app: the list is one app's. */
  appName: string | null
  onNavigate: () => void
}) {
  // As Home's buttons do: the row opens this app's things, not every app's together.
  const open = () => {
    if (getStoredProjectScopeMode() === 'all') openAppOnly(projectId)
    onNavigate()
  }
  const rows = summary?.needs ?? []
  const more = rows.length - SHOWN
  return (
    <section className="needs-box" aria-labelledby="menu-needs-title" aria-busy={summary === null} data-testid="menu-needs">
      <h2 id="menu-needs-title" className="needs-title">{appName ? `Needs you in ${appName}` : 'Needs you'}</h2>
      {rows.length > 0 ? (
        <ol>
          {rows.slice(0, SHOWN).map((need, i) => <Row key={need.id} need={need} first={i === 0} onOpen={open} />)}
        </ol>
      ) : null}
      {more > 0 ? <Link to="/dashboard" onClick={open} className="needs-more">and {more} more</Link> : null}
      {summary === null ? (
        <p className="needs-line">Checking…</p>
      ) : summary.unread ? (
        <p className="needs-line" role="status">
          Could not be read just now. <button type="button" onClick={retry} className="font-semibold underline">Try again</button>
        </p>
      ) : summary.partial ? (
        <p className="needs-line" role="status">
          {rows.length > 0 ? 'Some checks did not answer.' : 'Nothing so far. Some checks did not answer.'}{' '}
          <button type="button" onClick={retry} className="font-semibold underline">Try again</button>
        </p>
      ) : rows.length === 0 ? (
        <p className="needs-line">
          {summary.securityOpen > 0
            ? `Nothing to press. ${summary.securityOpen.toLocaleString('en-US')} security ${summary.securityOpen === 1 ? 'finding is' : 'findings are'} being handled.`
            : 'Nothing needs you'}
        </p>
      ) : null}
    </section>
  )
}
