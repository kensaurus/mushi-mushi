/**
 * FILE: apps/admin/src/components/inventory/StoriesView.tsx
 * PURPOSE: The user stories beside the one being read, the worst first, each with one mark per
 *          action. The story says who it is for, what they want, and its actions; the first broken action
 *          stands open. `?story=` opens one.
 */

import { useState, type ReactNode } from 'react'
import { useSearchParams } from 'react-router-dom'
import { PANE_FROM_REM } from '../../lib/pageLayout'
import { usePaneList, withParam } from '../../lib/usePaneList'
import { useWideBody } from '../../lib/useWideBody'
import { IconChevronDown } from '../icons'
import { StateMarks } from '../signal/StateMarks'
import { StatusMark, StatusPill } from '../signal/StatusMark'
import { PaneBody } from '../split/PaneBody'
import { PaneItem } from '../split/PaneItem'
import { Badge, Btn, PageEmpty, SegmentedControl } from '../ui'
import { ActionDetail } from './ActionDetail'
import type { MapFinding } from './inventoryView'
import { isBroken, statusWord, storiesFor, storyStanding, STORY_FILTERS, type Story, type StoryFilter } from './mapActions'

const NONE: readonly MapFinding[] = []

interface Props {
  projectId: string
  /** The page's sentence and its buttons, over the list. `first` is the page's first action while the list has it; with `quiet` the open story has it. */
  head: (lead: { first: ReactNode; quiet: boolean }) => ReactNode
  /** Loading, or an error: takes the whole space. */
  instead: ReactNode
  stories: readonly Story[]
  findingsOf: ReadonlyMap<string, readonly MapFinding[]>
  /** Why a check cannot be started here; null when it can. */
  locked: string | null
  /** The check or crawl being asked for now, of one story or the whole map. */
  starting: { what: 'gates/run' | 'reconcile'; storyId?: string } | null
  /** A crawl is running: another one waits for it. */
  crawling: boolean
  onCheck: (storyId: string) => void
  onCrawl: (storyId: string) => void
}

export function StoriesView({ projectId, head, instead, stories, findingsOf, locked, starting, crawling, onCheck, onCrawl }: Props) {
  const [params, setParams] = useSearchParams()
  const [bodyRef, wide] = useWideBody<HTMLDivElement>(PANE_FROM_REM)
  const [filter, setFilter] = useState<StoryFilter>('all')
  const picked = params.get('story')
  const rows = storiesFor(stories, filter)
  const show = (id: string | null) =>
    // On a phone the story has the page, so the browser's Back returns to the list.
    setParams((now) => withParam(now, 'story', id), { replace: wide !== false || id === null || picked !== null, preventScrollReset: true })
  const inHand = usePaneList<Story>({ rows, idOf: (s) => s.id, picked, scopeKey: `${projectId}:${filter}`, onPick: show, wide, noun: 'story' })

  // The one filled button: open the worst story, and once it is open, check it again.
  const worst = stories[0] && isBroken(stories[0]) ? stories[0] : null
  const worstOpen = worst !== null && wide !== false && inHand.rowId === worst.id
  const openWorst = worst && !worstOpen ? (
    <Btn kind="open" size="sm" variant="primary" onClick={() => { setFilter('all'); show(worst.id) }}>
      Open the worst story
    </Btn>
  ) : null

  return (
    <PaneBody
      bodyRef={bodyRef}
      wide={wide}
      instead={instead ?? (stories.length === 0 ? (
        <PageEmpty title="The map has no user stories yet" sentence="Add them under user_stories in the map file. All actions shows what the map has now." />
      ) : null)}
      id="inventory"
      listName="story list"
      listRef={inHand.listRef}
      listTestId="inventory-stories"
      head={
        <>
          {head({ first: openWorst, quiet: worst !== null })}
          <div className="layout-nested flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-rule-subtle bg-surface-raised px-4 py-1.5 text-sm text-fg-secondary">
            <SegmentedControl<StoryFilter> size="sm" ariaLabel="Filter stories by status" value={filter} onChange={(f) => { setFilter(f); if (picked) show(null) }} options={STORY_FILTERS} />
            {filter === 'all' ? null : <span className="tabular-nums">{rows.length} of {stories.length} {stories.length === 1 ? 'story' : 'stories'}</span>}
          </div>
          {inHand.missing ? <p className="border-b border-rule-subtle px-4 py-3 text-sm text-fg-secondary">The story in this link is not on this list.</p> : null}
        </>
      }
      list={rows.length === 0 ? <p className="px-4 py-3 text-sm text-fg-secondary">No story matches this filter.</p> : (
        <ul aria-label="What people can do">
          {rows.map((s) => {
            const standing = storyStanding(s)
            return (
              <PaneItem
                key={s.id}
                id={s.id}
                name={s.title}
                current={wide === true && inHand.rowId === s.id}
                to={{ search: withParam(params, 'story', s.id).toString() }}
                onPick={() => inHand.pick(s.id)}
                data-testid="inventory-story-row"
              >
                <StatusPill status={standing.mark} label={standing.label} />
                <StateMarks
                  label={`Actions of ${s.title}`}
                  counts={false}
                  className="-my-0.5"
                  marks={s.actions.map((a) => {
                    const { mark, word } = statusWord(a.status)
                    return { id: a.id, label: a.title, status: mark, word }
                  })}
                />
              </PaneItem>
            )
          })}
        </ul>
      )}
      label="The selected user story"
      itemId={inHand.rowId}
      pane={inHand.row ? <StoryPane key={inHand.row.id} story={inHand.row} worst={inHand.row === worst} projectId={projectId} findingsOf={findingsOf} locked={locked} starting={starting} crawling={crawling} onCheck={onCheck} onCrawl={onCrawl} /> : null}
      back={picked && !inHand.missing ? { label: 'Back to stories', noun: 'story', onBack: () => show(null), onPrevious: inHand.onPrevious, onNext: inHand.onNext } : null}
    />
  )
}

function StoryPane({ story, worst, projectId, findingsOf, locked, starting, crawling, onCheck, onCrawl }: { story: Story; /** The page's worst: its check is the page's first action. */ worst: boolean } & Pick<Props, 'projectId' | 'findingsOf' | 'locked' | 'starting' | 'crawling' | 'onCheck' | 'onCrawl'>) {
  const standing = storyStanding(story)
  const first = story.actions[0]
  // Nobody chose yet: the worst one, when it is broken.
  const [chosen, setChosen] = useState<string | null | undefined>(undefined)
  const open = chosen === undefined ? (first && statusWord(first.status).mark === 'failed' ? first.id : null) : chosen
  return (
    <article className="flex min-w-0 flex-col gap-4 text-sm" data-testid="inventory-story">
      <header className="flex min-w-0 flex-col gap-1.5">
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-fg-secondary">
          <StatusPill status={standing.mark} label={standing.label} />
          {story.persona ? <span>For: {story.persona}</span> : null}
        </p>
        <h3 className="text-xl leading-7 font-semibold tracking-tight text-fg text-pretty wrap-break-word">{story.title}</h3>
        {story.goal ? <p className="max-w-reading text-fg wrap-break-word">Goal: {story.goal}</p> : null}
        {story.description ? <p className="max-w-reading text-fg-secondary wrap-break-word">{story.description}</p> : null}
        {story.tags.length > 0 ? <p className="flex flex-wrap gap-1">{story.tags.map((t) => <Badge key={t}>#{t}</Badge>)}</p> : null}
      </header>
      {locked ? null : <div className="flex flex-wrap items-center gap-2">
        <Btn kind="run" size="sm" variant={worst ? 'primary' : 'ghost'} title="Runs the code checks on this story’s actions only" loading={starting?.what === 'gates/run' && starting.storyId === story.id} disabled={starting !== null} onClick={() => onCheck(story.id)}>
          Check this story
        </Btn>
        <Btn kind="run" size="sm" variant="ghost" title="Opens only the pages that belong to this story" loading={starting?.what === 'reconcile' && starting.storyId === story.id} disabled={starting !== null || crawling} onClick={() => onCrawl(story.id)}>
          Crawl its pages
        </Btn>
      </div>}
      <section aria-label="Actions" className="flex min-w-0 flex-col">
        <h4 className="border-b border-rule-subtle pb-1.5 font-semibold text-fg">
          Actions <span className="font-normal tabular-nums text-fg-muted">{story.actions.length}</span>
        </h4>
        {story.actions.length === 0 ? <p className="py-2 text-fg-secondary">No action is linked to this story yet.</p> : null}
        <ul className="divide-y divide-rule-subtle">
          {story.actions.map((a) => {
            const shown = open === a.id
            const s = statusWord(a.status)
            const findings = findingsOf.get(a.id) ?? NONE
            return (
              <li key={a.id} data-status={a.status}>
                <button
                  type="button"
                  aria-expanded={shown}
                  onClick={() => setChosen(shown ? null : a.id)}
                  // mushi-mushi-allowlist: the text takes the rest of the row, the marks their own width
                  className="grid min-h-11 w-full grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-x-2.5 py-2 text-left hover:bg-surface-overlay/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/60"
                >
                  <span className="flex h-5 items-center"><StatusMark status={s.mark} /></span>
                  <span className="min-w-0">
                    <span className="block font-medium text-fg wrap-break-word">{a.title}</span>
                    <span className="flex flex-wrap gap-x-3 text-fg-secondary">
                      <span>{s.word}</span>
                      {a.pagePath ? <code className="wrap-anywhere">{a.pagePath}</code> : null}
                      {findings.length > 0 ? <span className="tabular-nums">{findings.length} open {findings.length === 1 ? 'finding' : 'findings'}</span> : null}
                    </span>
                  </span>
                  <span className="flex h-5 items-center"><IconChevronDown size={14} className={`text-fg-muted motion-safe:transition-transform ${shown ? 'rotate-180' : ''}`} /></span>
                </button>
                {shown ? <div className="pt-1 pb-5 sm:pl-5.5"><ActionDetail action={a} projectId={projectId} findings={findings} /></div> : null}
              </li>
            )
          })}
        </ul>
      </section>
    </article>
  )
}
