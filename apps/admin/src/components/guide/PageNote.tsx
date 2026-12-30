/**
 * FILE: apps/admin/src/components/guide/PageNote.tsx
 * PURPOSE: Kenji's note at the top of a page (ADR 0166): what the page is, when to come here, and how
 *          things stand right now. One place draws it for every page (Layout), from the registry's own
 *          sentences (lib/navRegistry) and the state the page already publishes (lib/pageContext), so no
 *          page writes a second explanation and nothing is read for it.
 *
 *          - "Right now" waits for the page: while it loads, or when it could not load, it is left out. On
 *            the pages that say it, its line keeps its place: the page under the note does not drop.
 *          - Home, Fixes and All apps open with a picture that says what to do now (ADR 0168), so no note
 *            stands over them.
 *          - Hide puts this page's note away in this browser. "Explain this page" beside the page's name
 *            (PageNoteBack) brings it back, so a put-away note takes no room at all.
 *          - One Kenji per screen (docs/mascot/README.md): on a page that is empty he already stands in
 *            the empty picture, so the note comes without him.
 */

import { useLocation } from 'react-router-dom'
import type { MascotPose } from '../../lib/fieldGuide'
import { navParentOf, type NavParentId } from '../../lib/navRegistry'
import { usePageContext } from '../../lib/pageContext'
import { usePageIsEmpty } from '../../lib/pageHelpContext'
import { hasGround, notedPage, usePageNoteHidden } from '../../lib/pageNotes'
import { usePhone } from '../../lib/phone'
import { Mascot } from '../mascot/Mascot'
import { Btn } from '../ui'

const POSE: Record<NavParentId, MascotPose> = {
  home: 'point',
  catch: 'magnify',
  fix: 'laptop',
  check: 'think',
  ship: 'found',
  improve: 'point',
  settings: 'wave',
  operator: 'laptop',
}

/** A page's published line that is not a state yet: it still loads, or it could not. */
const NO_STATE = /^loading|…$|\.\.\.$|couldn[’']t|could not|unavailable|not loaded/i

/** @internal Exported for tests. The pages that say how things stand once they have loaded. Every other page's
 *  note ends after "Come here when:": a line kept for words that never come is a gap over the page. */
export const SAYS_NOW: ReadonlySet<string> = new Set([
  '/checks', '/credits', '/dashboard', '/explore', '/fixes', '/graph', '/health', '/iterate', '/lessons', '/ops', '/releases', '/reports', '/research', '/signals',
])

/** @internal Exported for tests. */
export function stateLine(summary: string | null | undefined): string | null {
  const line = summary?.trim()
  return !line || NO_STATE.test(line) ? null : line
}

/** A band from edge to edge on every page: inside the page's padding its rule sat on the first section's own rule. */
export function PageNote({ panes = false }: { panes?: boolean }) {
  const { pathname, search } = useLocation()
  const entry = notedPage(pathname, search)
  const [hidden, setHidden] = usePageNoteHidden(entry?.id ?? null)
  const ctx = usePageContext()
  const empty = usePageIsEmpty()
  const phone = usePhone()
  // A phone has no room over the page (ADR 0158): there the words stand in the menu and behind "…" (PageHeaderBar).
  if (!entry || hidden || phone || hasGround(pathname, search)) return null
  const mine = ctx?.route === pathname ? ctx : null
  const now = stateLine(mine?.summary)
  const purpose = entry.paletteDescription ?? ''
  return (
    <section
      aria-label="About this page"
      data-testid="page-note"
      data-page-note=""
      className={`flex shrink-0 items-end gap-4 border-b border-edge bg-surface-raised px-4 pt-2 sm:px-5 xl:px-6 ${panes ? '' : '-mx-4 -mt-4 mb-4 sm:-mx-5 xl:-mx-6'}`}
    >
      {empty ? null : <Mascot pose={POSE[navParentOf(entry)]} size="sm" surface="line" />}
      <div className="min-w-0 flex-1 self-center py-2">
        <p className="text-base leading-snug font-medium text-pretty text-fg">{purpose}</p>
        <p className="mt-0.5 text-sm leading-snug text-pretty text-fg-secondary">
          <span className="font-medium">Come here when:</span> {entry.when!.charAt(0).toLowerCase() + entry.when!.slice(1)}
        </p>
        {now || SAYS_NOW.has(pathname) ? (
          <div className="mt-0.5 min-h-5 text-sm leading-snug" data-testid="page-note-now-line">
            {now ? (
              <p className="text-pretty text-fg motion-safe:animate-mushi-fade-in" data-testid="page-note-now">
                <span className="font-medium">Right now:</span> {now}
              </p>
            ) : null}
          </div>
        ) : null}
      </div>
      <Btn kind="quiet" type="button" variant="ghost" size="sm" className="mb-2 shrink-0 self-end" onClick={() => setHidden(true)} aria-label="Hide this note">
        Hide
      </Btn>
    </section>
  )
}

/** Beside the page's name while its note is put away. */
export function PageNoteBack() {
  const { pathname, search } = useLocation()
  const entry = notedPage(pathname, search)
  const [hidden, setHidden] = usePageNoteHidden(entry?.id ?? null)
  if (!entry || !hidden || hasGround(pathname, search)) return null
  return (
    <Btn kind="quiet" type="button" variant="ghost" size="sm" className="shrink-0 self-center" onClick={() => setHidden(false)} data-testid="page-note-back">
      Explain this page
    </Btn>
  )
}
