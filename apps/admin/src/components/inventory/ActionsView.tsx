/**
 * FILE: apps/admin/src/components/inventory/ActionsView.tsx
 * PURPOSE: Every action of the app's map, page by page, beside the one being read. The page with the worst
 *          action comes first. `?action=` opens one: links from bug reports and alerts carry its id.
 */

import { type ReactNode } from 'react'
import { useSearchParams } from 'react-router-dom'
import { PANE_FROM_REM } from '../../lib/pageLayout'
import { usePaneList, withParam } from '../../lib/usePaneList'
import { useWideBody } from '../../lib/useWideBody'
import { StatusPill } from '../signal/StatusMark'
import { PaneBody } from '../split/PaneBody'
import { PaneItem } from '../split/PaneItem'
import { PaneGroup } from '../split/PaneList'
import { PageEmpty } from '../ui'
import { ActionDetail } from './ActionDetail'
import type { MapFinding } from './inventoryView'
import { actionsByPage, statusWord, type MapAction } from './mapActions'

const NONE: readonly MapFinding[] = []

export function ActionsView({ projectId, head, instead, actions, counted, findingsOf }: {
  projectId: string
  head: ReactNode
  instead: ReactNode
  actions: readonly MapAction[]
  /** How many actions the page's sentence counts. */
  counted: number
  findingsOf: ReadonlyMap<string, readonly MapFinding[]>
}) {
  const [params, setParams] = useSearchParams()
  const [bodyRef, wide] = useWideBody<HTMLDivElement>(PANE_FROM_REM)
  const picked = params.get('action')
  const pages = actionsByPage(actions)
  const show = (id: string | null) => setParams((now) => withParam(withParam(now, 'tab', 'tree'), 'action', id), { replace: wide !== false || id === null || picked !== null, preventScrollReset: true })
  const inHand = usePaneList<MapAction>({ rows: pages.flatMap((p) => p.actions), idOf: (a) => a.id, picked, scopeKey: projectId, onPick: show, wide, noun: 'action' })
  const row = inHand.row
  const state = row ? statusWord(row.status) : null
  const old = counted - actions.length

  return (
    <PaneBody
      bodyRef={bodyRef}
      wide={wide}
      instead={instead ?? (actions.length === 0 ? <PageEmpty title="No actions yet" sentence="Accept drafted stories on Discovery, or save a map file on Map file." /> : null)}
      id="inventory"
      listName="action list"
      listRef={inHand.listRef}
      listTestId="inventory-actions"
      head={
        <>
          {head}
          {inHand.missing ? <p className="border-b border-rule-subtle px-4 py-3 text-sm text-fg-secondary" data-testid="inventory-action-missing">The action in this link is in no user story, or no longer on the map.</p> : null}
        </>
      }
      list={
        <>
          {pages.map((p) => (
            <PaneGroup key={p.path} title={p.path} count={p.actions.length} data-testid="inventory-page">
              <ul aria-label={`Actions on ${p.path}`}>
                {p.actions.map((a) => {
                  const s = statusWord(a.status)
                  return (
                    <PaneItem
                      key={a.id}
                      id={a.id}
                      name={a.title}
                      current={wide === true && inHand.rowId === a.id}
                      to={{ search: withParam(params, 'action', a.id).toString() }}
                      onPick={() => inHand.pick(a.id)}
                      data-testid="inventory-action-row"
                    >
                      <StatusPill status={s.mark} label={s.word} />
                      {a.storyTitle ? <span className="min-w-0 truncate">{a.storyTitle}</span> : null}
                    </PaneItem>
                  )
                })}
              </ul>
            </PaneGroup>
          ))}
          {old > 0 ? <p className="px-4 py-3 text-sm text-fg-secondary" data-testid="inventory-old-actions">The numbers above also count {old} older {old === 1 ? 'action' : 'actions'} that the map file no longer has.</p> : null}
        </>
      }
      label="The selected action"
      itemId={inHand.rowId}
      pane={row && state ? (
        <article className="flex min-w-0 flex-col gap-4" data-testid="inventory-action-pane">
          <header className="flex min-w-0 flex-col gap-1.5">
            <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-fg-secondary">
              <StatusPill status={state.mark} label={state.word} />
              {row.pagePath ? <code className="wrap-anywhere">{row.pagePath}</code> : null}
            </p>
            <h3 className="text-xl leading-7 font-semibold tracking-tight text-fg text-pretty wrap-break-word">{row.title}</h3>
            {row.storyTitle ? <p className="text-sm text-fg-secondary">User story: {row.storyTitle}</p> : null}
          </header>
          <ActionDetail key={row.id} action={row} projectId={projectId} findings={findingsOf.get(row.id) ?? NONE} />
        </article>
      ) : null}
      back={picked && !inHand.missing ? { label: 'Back to actions', noun: 'action', onBack: () => show(null), onPrevious: inHand.onPrevious, onNext: inHand.onNext } : null}
    />
  )
}
