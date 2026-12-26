/**
 * FILE: apps/admin/src/components/graph/BugGroupsView.tsx
 * PURPOSE: The groups of reports that read alike, beside the one being read (ADR 0153). What still has
 *          something open comes first; the closed ones are folded away with their number.
 */

import { useState, type ReactNode } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { groupName, groupSeverity, groupsHeadline, isStillOpen, ONLY_A_PART, readGroups, type BugGroup, type GroupsAnswer } from '../../lib/bugGroups'
import { consoleDate } from '../../lib/format'
import { PANE_FROM_REM } from '../../lib/pageLayout'
import { severityLabel } from '../../lib/tokens'
import { severityChipTone } from '../../lib/chipTone'
import { usePaneList, withParam } from '../../lib/usePaneList'
import type { usePageData } from '../../lib/usePageData'
import { useWideBody } from '../../lib/useWideBody'
import { PageLoadError } from '../PageLoadError'
import { useActiveProjectId } from '../ProjectSwitcher'
import { ReadOnlyLine } from '../ReadOnlyLine'
import { agoWords, shortAge } from '../reports/types'
import { StatusGlyph } from '../signal/StatusGlyph'
import { TableSkeleton } from '../skeletons/TableSkeleton'
import { PaneBody } from '../split/PaneBody'
import { PaneGroup } from '../split/PaneList'
import { Badge, Input } from '../ui'
import { BugGroupPane } from './BugGroupPane'
import { StateBar, StateWords } from './GroupState'
import { MergeGroupDialog } from './MergeGroupDialog'

interface Props {
  query: ReturnType<typeof usePageData<GroupsAnswer>>
  /** What to say where the app has no groups yet. */
  nothingYet: ReactNode
}

export function BugGroupsView({ query, nothingYet }: Props) {
  const projectId = useActiveProjectId()
  const [params, setParams] = useSearchParams()
  const [search, setSearch] = useState('')
  const [closedShown, setClosedShown] = useState<boolean | null>(null)
  const [merging, setMerging] = useState<BugGroup | null>(null)

  const groups = readGroups(query.data)
  const needle = search.trim().toLowerCase()
  const shown = needle
    ? groups.filter((g) => [groupName(g).name, ...g.reports.flatMap((r) => [r.title, r.summary, r.part, r.page])].some((t) => t?.toLowerCase().includes(needle)))
    : groups
  const open = shown.filter(isStillOpen)
  const closed = shown.filter((g) => !isStillOpen(g))
  const [bodyRef, wide] = useWideBody<HTMLDivElement>(PANE_FROM_REM)
  const picked = params.get('group')
  // Nothing open: the closed ones are all there is to read. A search looks in both.
  const closedOpen = needle !== '' || (closedShown ?? (open.length === 0 || closed.some((g) => g.id === picked)))
  const inHand = usePaneList({
    // The folded ones too: folding hides rows, it never takes a group from the list.
    rows: [...open, ...closed],
    idOf: (g) => g.id,
    picked,
    scopeKey: `${projectId ?? ''}:${needle}`,
    // On a phone the pane covers the list, so the browser's own Back must lead to it again.
    onPick: (id) => {
      if (closed.some((g) => g.id === id)) setClosedShown(true)
      setParams((now) => withParam(now, 'group', id), { replace: wide !== false || picked !== null, preventScrollReset: true })
    },
    wide,
    noun: 'group',
  })

  const row = (g: BugGroup) => {
    const { name } = groupName(g)
    const current = wide === true && inHand.rowId === g.id
    const severity = groupSeverity(g)
    return (
      <li
        key={g.id}
        aria-current={current || undefined}
        onClick={(e) => {
          if ((e.target as HTMLElement).closest('a, button') || window.getSelection?.()?.toString()) return
          inHand.pick(g.id)
        }}
        // mushi-mushi-allowlist: the number column is one width, so every name starts at the same x
        className={`grid cursor-pointer grid-cols-[2.25rem_minmax(0,1fr)_auto] gap-x-3 gap-y-1 border-b border-l-2 border-b-rule-subtle py-2 pr-4 pl-3.5 ${current ? 'border-l-accent bg-accent-muted' : 'border-l-transparent forced-colors:border-l-[Canvas] hover:bg-surface-overlay/60'}`}
        data-pane-row={g.id}
        data-testid="bug-group-row"
        data-open={isStillOpen(g) || undefined}
      >
        <span className="row-span-2 text-right text-lg leading-6 font-semibold tabular-nums text-fg" aria-label={`${g.members} reports`} title={`${g.members} reports`}>{g.members}</span>
        <Link
          to={{ search: withParam(params, 'group', g.id).toString() }}
          title={name}
          onClick={(e) => {
            if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
            e.preventDefault()
            inHand.pick(g.id)
          }}
          className="line-clamp-2 min-w-0 rounded-xs text-sm leading-6 font-medium text-fg wrap-break-word focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/60"
        >
          {name}
        </Link>
        <time dateTime={g.newest_at} title={`Newest report ${consoleDate(g.newest_at, { time: true })}`} aria-label={`Newest report ${agoWords(g.newest_at)}`} className="text-sm leading-6 whitespace-nowrap tabular-nums text-fg-muted">{shortAge(g.newest_at)}</time>
        <span className="col-span-2 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5 text-sm">
          {severity ? <Badge className={severityChipTone(severity)}>{severityLabel(severity)}</Badge> : null}
          <StateBar group={g} className="w-20 shrink-0" />
          <StateWords group={g} />
        </span>
      </li>
    )
  }

  const instead = query.loading && !query.data ? (
    <TableSkeleton rows={6} columns={3} showFilters={false} label="Loading groups" />
  ) : query.error && !query.data ? (
    <PageLoadError error={query.error} onRetry={query.reload} resource="the bug groups" />
  ) : groups.length === 0 ? nothingYet : null

  const anyOpen = groups.some(isStillOpen)
  const onlyAPart = query.data?.truncated === true
  const head = (
    <div className="layout-nested flex shrink-0 flex-col gap-2 border-b border-rule-subtle bg-surface-raised px-4 py-3">
      <p className="flex items-center gap-2 text-sm font-medium text-fg" role="status" data-testid="groups-headline">
        <StatusGlyph tone={anyOpen ? 'warn' : onlyAPart ? 'off' : 'ok'} /> {groupsHeadline(groups, onlyAPart)}
      </p>
      <ReadOnlyLine />
      {onlyAPart ? <p className="text-sm text-fg-secondary" data-testid="groups-only-a-part">{ONLY_A_PART}</p> : null}
      {inHand.missing ? <p className="text-sm text-fg-secondary" data-testid="group-missing">The group in this link is not on the list. It may have been merged.</p> : null}
      <Input placeholder="Search groups…" aria-label="Search groups by name, part or page" value={search} onChange={(e) => setSearch(e.target.value)} className="h-8 text-sm! max-sm:min-h-10" />
    </div>
  )

  const list = shown.length === 0 ? (
    <p className="px-4 py-3 text-sm text-fg-secondary">No group matches this search.</p>
  ) : (
    <>
      {open.length > 0 ? <PaneGroup title="Still open" count={open.length}><ul aria-label="Groups with something open">{open.map(row)}</ul></PaneGroup> : null}
      {closed.length > 0 ? (
        <PaneGroup title="All closed" count={closed.length} open={closedOpen} onToggle={() => setClosedShown(!closedOpen)} data-testid="groups-closed">
          <ul aria-label="Groups where every report is closed">{closed.map(row)}</ul>
        </PaneGroup>
      ) : null}
    </>
  )

  return (
    <>
      <PaneBody
        bodyRef={bodyRef}
        wide={wide}
        instead={instead}
        id="bug-groups"
        listName="group list"
        listRef={inHand.listRef}
        head={head}
        list={list}
        listTestId="bug-groups"
        label="Group"
        itemId={inHand.rowId}
        pane={inHand.row ? <BugGroupPane group={inHand.row} gone={inHand.gone} onMerge={() => setMerging(inHand.row)} /> : null}
        paneTestId="bug-group-side"
        back={picked && inHand.row && !inHand.missing ? { label: 'Back to groups', noun: 'group', onPrevious: inHand.onPrevious, onNext: inHand.onNext, onBack: () => setParams((now) => withParam(now, 'group', null), { replace: true, preventScrollReset: true }) } : null}
      />
      <MergeGroupDialog
        group={merging}
        groups={groups}
        onClose={() => setMerging(null)}
        onMerged={(into) => {
          setMerging(null)
          setParams((now) => withParam(now, 'group', into), { replace: true, preventScrollReset: true })
          query.reload()
        }}
      />
    </>
  )
}
