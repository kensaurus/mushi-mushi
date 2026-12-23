/**
 * FILE: apps/admin/src/components/repo/CheckScreens.tsx
 * PURPOSE: "See the screens" on a pull request's Mushi check (ADR 0116): each
 *          page before and after the change, the ones that need a look first,
 *          and why a page was not compared. It only shows; the check decides.
 */

import { useEffect, useState } from 'react'
import { Badge, Btn, ErrorAlert } from '../ui'
import { Modal } from '../Modal'
import { SideBySide, type ScreenShot } from '../ux-runs/SideBySide'
import { checkScreens, type CheckScreen, type CheckScreenSide } from '../../lib/mushiCheck'
import { couldNotCompare, notComparedWords } from '../../lib/qualityGate'

function shotOf(side: CheckScreenSide, when: 'Before' | 'After', path: string): ScreenShot {
  const change = when === 'Before' ? 'before the change' : 'with the change'
  if ('url' in side) return { caption: when, alt: `${path} ${change}`, url: side.url }
  return {
    caption: when,
    alt: '',
    url: null,
    missing: side.missing === 'not_captured' ? `No picture: this page was not captured ${change}.` : `No picture: the one taken ${change} is no longer stored.`,
  }
}

/** Why a page was not compared, for a person who sees both pictures and may never have heard how the check compares. */
function whyLine(why: string): string {
  if (why === 'side_by_side_disagrees') return 'Mushi Mushi could not tell which one is better. Compare them yourself.'
  if (why === 'not_found') return `This page ${notComparedWords(why)}, so there was nothing to compare.`
  if (couldNotCompare(why)) return `This page ${notComparedWords(why)}, so Mushi Mushi cannot say whether the change made it worse. Look at the two pictures, or press Check again.`
  return `This page ${notComparedWords(why)}.`
}

/** The empty frame already says that this side was never captured. */
const saidByPicture = (p: CheckScreen) => {
  const side = p.notCompared === 'no_base' ? p.before : p.notCompared === 'no_head' ? p.after : null
  return side !== null && 'missing' in side && side.missing === 'not_captured'
}

/** "2 more console errors" as a sentence. */
const sentence = (t: string) => `${t.charAt(0).toUpperCase()}${t.slice(1)}${/[.!?]$/.test(t) ? '' : '.'}`

/** Worse or not compared: a person looks at these first. */
const needsLook = (p: CheckScreen) => p.worse || p.notCompared !== null

function Page({ p }: { p: CheckScreen }) {
  return (
    <li className="flex min-w-0 flex-col gap-2 border-t border-edge-subtle pt-3" data-testid="check-screen">
      <div className="flex flex-wrap items-center gap-2">
        <h4 className="min-w-0 text-sm font-medium text-fg wrap-anywhere">{p.path === '/' ? 'Start page' : p.path}</h4>
        {p.worse ? <Badge tone="danger">Got worse</Badge> : p.notCompared ? <Badge tone="warn">{couldNotCompare(p.notCompared) ? 'Could not be compared' : 'Look yourself'}</Badge> : <Badge tone="neutral">Compared</Badge>}
      </div>
      {p.worse && p.worseWhy && <p className="text-xs text-fg-secondary wrap-anywhere" data-testid="check-screen-worse-why">{sentence(p.worseWhy)}</p>}
      {p.notCompared && !saidByPicture(p) && <p className="text-xs text-fg-secondary">{whyLine(p.notCompared)}</p>}
      <SideBySide before={shotOf(p.before, 'Before', p.path)} after={shotOf(p.after, 'After', p.path)} stack openFull />
    </li>
  )
}

function Screens({ projectId, checkId }: { projectId: string; checkId: string }) {
  const [pages, setPages] = useState<CheckScreen[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    let gone = false
    setError(null)
    void checkScreens(projectId, checkId).then((res) => {
      if (gone) return
      if (res.ok && res.data) setPages(res.data.pages)
      else setError(res.error?.message ?? 'Mushi Mushi could not read the pictures.')
    })
    return () => {
      gone = true
    }
  }, [projectId, checkId, attempt])

  if (error) return <ErrorAlert message={error} onRetry={() => setAttempt((n) => n + 1)} />
  if (!pages) return <p role="status" className="text-sm text-fg-secondary">Loading the pictures…</p>
  if (pages.length === 0) return <p className="text-sm text-fg-secondary">This check has no stored pictures any more. Press Check again to take new ones.</p>
  const first = pages.filter(needsLook)
  const rest = pages.filter((p) => !needsLook(p))
  return (
    <div className="flex flex-col gap-5">
      {[{ title: 'Look at these first', list: first }, { title: 'The other pages', list: rest }].filter((g) => g.list.length > 0).map((g) => (
        <section key={g.title} aria-label={g.title}>
          <p className="mb-2 text-sm font-semibold text-fg">{g.title} ({g.list.length})</p>
          <ul className="flex flex-col gap-4">{g.list.map((p) => <Page key={p.path} p={p} />)}</ul>
        </section>
      ))}
    </div>
  )
}

/** The button and its dialog. `link`: in the row's own line, where looking is the next step. */
export function SeeTheScreens({ projectId, number, checkId, link = false }: { projectId: string; number: number; checkId: string; link?: boolean }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <Btn kind="open" size="sm" variant={link ? 'link' : 'ghost'} className={link ? 'shrink-0' : undefined} aria-haspopup="dialog" onClick={() => setOpen(true)} data-testid={link ? 'see-screens-link' : 'see-screens'}>
        See the screens
      </Btn>
      <Modal open={open} onClose={() => setOpen(false)} title={`Screens of #${number}, before and after`} size="full">
        <Screens projectId={projectId} checkId={checkId} />
      </Modal>
    </>
  )
}
