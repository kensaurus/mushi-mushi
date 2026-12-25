/**
 * FILE: apps/admin/src/components/pipeline/StuckCausesPanel.tsx
 * PURPOSE: "What's stuck" (Fix progress, `/fixes?view=pipeline#whats-stuck`, lib/stuckView.ts):
 *          one row per cause in plain words, with its count, how long the
 *          oldest has waited, the apps, what else would remove the cause, and
 *          ONE button that clears it. The button asks first and says exactly
 *          what happens and to how many; the result reads "Done · 100 set
 *          aside · Undo" where an Undo exists (lib/stuckCauses.ts).
 *
 *          "See them" opens the cause's group in the list below, where each
 *          item has its own choices.
 *
 *          One line per reason (2026-12-10, the lead's walk: five reasons stacked,
 *          each a paragraph, and "Start here" on the second one): the reason to
 *          start with comes first, then the ones Start here above runs, then the
 *          rest. A row is count · reason · longest wait · its one action at the
 *          right; its hint, apps and "See them" open on click, and a result
 *          (Done · Undo) opens the row by itself.
 */

import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { Badge, Btn, ListRow, ListRows, Section } from '../ui'
import { ConfirmDialog } from '../ConfirmDialog'
import { IconAlertTriangle } from '../icons'
import { useToast } from '../../lib/toast'
import { ACTION_KIND, ACTION_META, ageLabel, runPipelineAction, type ActionOutcome } from '../../lib/pipeline'
import { doneVerb, panelButtonGroupIds, type StuckCause } from '../../lib/stuckCauses'
import { groupPrimary } from '../../lib/pipelineSignals'
import { ActionButtons, PipelineGroupDetail, sectionOf, sectionRun, type PipelineGroupsProps } from './PipelineGroups'
import { moveQueueItem, putQueue, QUEUE_REQUEST_MAX, type WorkerLane } from '../../lib/workers'

interface Props {
  causes: StuckCause[]
  now: number
  /** Your own worker lanes that fix reports, every app (the page's one read). */
  workerLanes: WorkerLane[]
  showApps: boolean
  /** Read the page again after an action. */
  onChanged: () => void
  /** The link that opens a cause's row (`?group=<id>`, also Home's). */
  groupHref: (groupId: string) => string
  /** Groups the Start here button above already runs: the row points to it, never a second button. */
  heroGroupIds?: ReadonlySet<string>
  /** The status line above already says how many reasons: no lead here. */
  leadInStatus?: boolean
  /** The group to start with when no button above runs it: its row says Start here and holds the solid button. */
  startGroupId?: string | null
  /** The groups behind the causes, with what their items need: each row opens to its own. */
  list?: PipelineGroupsProps
}

interface Done {
  ok: number
  failed: number
  firstError: string | null
  verb: string
  undo: (() => Promise<ActionOutcome[]>) | null
  undone?: string
}

/** Send each app's reports to the first of your workers for that app (top of its queue). */
async function sendToWorkers(items: Array<{ reportId: string; projectId: string }>, lanes: WorkerLane[]): Promise<{ results: ActionOutcome[]; sent: Array<{ laneId: string; reportId: string }> }> {
  const results: ActionOutcome[] = []
  const sent: Array<{ laneId: string; reportId: string }> = []
  const byApp = new Map<string, string[]>()
  for (const i of items) byApp.set(i.projectId, [...(byApp.get(i.projectId) ?? []), i.reportId])
  for (const [projectId, reportIds] of byApp) {
    const lane = lanes.find((l) => l.projectId === projectId)
    if (!lane) {
      results.push(...reportIds.map((id) => ({ id, ok: false, message: 'No worker for this app.' })))
      continue
    }
    for (let i = 0; i < reportIds.length; i += QUEUE_REQUEST_MAX) {
      const chunk = reportIds.slice(i, i + QUEUE_REQUEST_MAX)
      const res = await putQueue(lane.id, chunk, 'top')
      results.push(...chunk.map((id) => ({ id, ok: res.ok, message: res.message })))
      if (res.ok) sent.push(...chunk.map((reportId) => ({ laneId: lane.id, reportId })))
    }
  }
  return { results, sent }
}

function summary(out: ActionOutcome[]): Pick<Done, 'ok' | 'failed' | 'firstError'> {
  const failed = out.filter((r) => !r.ok)
  return { ok: out.length - failed.length, failed: failed.length, firstError: failed[0]?.message ?? null }
}

/** Closing a report tells its reporter: never the section's one solid button. */
function closes(c: StuckCause): boolean {
  return c.action.kind === 'pipeline' && (c.action.action === 'mark_fixed' || c.action.action === 'dismiss')
}

export function StuckCausesPanel({ causes, now, workerLanes, showApps, onChanged, groupHref, heroGroupIds, leadInStatus = false, startGroupId = null, list }: Props) {
  const toast = useToast()
  const [asking, setAsking] = useState<StuckCause | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [done, setDone] = useState<Map<string, Done>>(new Map())
  const stuck = causes.filter((c) => !c.setAside)
  const total = stuck.reduce((n, c) => n + c.count, 0)
  // One solid button in the section (ADR 0099): the first reason a button clears. The rest are quiet,
  // so four black buttons in a column no longer compete (live walk 2026-12-05).
  // The row marked Start here holds it, whatever its button does (opening its list included), so the
  // mark and the solid button never point at two rows (after-shot 2026-12-05).
  const solid = (c: StuckCause) => !heroGroupIds?.has(c.groupId) && c.action.kind !== 'open' && c.action.kind !== 'below' && c.action.kind !== 'link' && !closes(c)
  const start = causes.find((c) => c.groupId === startGroupId)
  // When Start here has its own button above, that is the page's solid one: every row is quiet.
  const primaryId = heroGroupIds?.size ? null : (start ? (closes(start) || heroGroupIds?.has(start.groupId) ? null : start) : causes.find(solid))?.groupId ?? null
  // The reason to start with first, then those the Start here button above runs, then the rest in
  // the server's order (2026-12-10: Start here sat on the second of five rows).
  const rank = (c: StuckCause) => (c.groupId === startGroupId ? 0 : heroGroupIds?.has(c.groupId) ? 1 : 2)
  // One button and one count per reason: its row, or Start here above, has it; the open row keeps the others.
  const rowButtons = panelButtonGroupIds(causes, heroGroupIds ?? new Set())
  const groupOf = new Map((list?.groups ?? []).map((g) => [g.id, g]))
  const focusId = list?.focusGroupId ?? null
  useEffect(() => {
    if (focusId) document.getElementById(`stuck-${focusId}`)?.scrollIntoView?.({ block: 'start', behavior: 'smooth' })
  }, [focusId])
  const ordered = [...causes].sort((a, b) => rank(a) - rank(b))

  const record = (groupId: string, d: Done) =>
    setDone((prev) => {
      const next = new Map(prev)
      next.set(groupId, d)
      return next
    })

  const run = async (cause: StuckCause) => {
    const a = cause.action
    setBusy(cause.groupId)
    try {
      if (a.kind === 'worker') {
        const { results, sent } = await sendToWorkers(a.items, workerLanes)
        record(cause.groupId, {
          ...summary(results),
          verb: doneVerb(a),
          undo: sent.length
            ? async () => {
                const out: ActionOutcome[] = []
                for (const s of sent) {
                  const r = await moveQueueItem(s.laneId, s.reportId, 'remove')
                  out.push({ id: s.reportId, ok: r.ok, message: r.message })
                }
                return out
              }
            : null,
        })
      } else if (a.kind === 'pipeline') {
        const out = await runPipelineAction(a.action, a.ids, undefined, a.reportIds)
        const okIds = out.filter((r) => r.ok).map((r) => r.id)
        record(cause.groupId, {
          ...summary(out),
          verb: doneVerb(a),
          undo: !okIds.length ? null : a.action === 'expire' ? () => runPipelineAction('unexpire', okIds) : a.action === 'close_revert' ? () => runPipelineAction('reopen_revert', okIds) : a.action === 'keep_fix' ? () => runPipelineAction('unkeep_fix', okIds) : null,
        })
      }
    } catch {
      toast.error('Something failed on the way; nothing may have changed. Try again.')
    } finally {
      setBusy(null)
      setAsking(null)
      onChanged()
    }
  }

  const undo = async (groupId: string) => {
    const d = done.get(groupId)
    if (!d?.undo) return
    setBusy(`undo:${groupId}`)
    try {
      const out = await d.undo()
      const s = summary(out)
      record(groupId, { ...d, undo: null, undone: s.failed ? `Undo: ${s.ok} put back · ${s.failed} not: ${s.firstError}` : `Undone · ${s.ok} put back` })
    } finally {
      setBusy(null)
      onChanged()
    }
  }

  return (
    <Section title="What's stuck" id="whats-stuck" icon={<IconAlertTriangle />}>
      {stuck.length === 0 && causes.length === 0 ? (
        <p className="text-xs text-ok-foreground" data-testid="whats-stuck-none">
          Nothing is stuck.
        </p>
      ) : (
        <div className="space-y-2">
          {!leadInStatus && (
            <p className="text-xs text-fg-secondary" data-testid="whats-stuck-lead">
              {stuck.length === 0
                ? 'Nothing is stuck.'
                : // Counts, not a sentence (text walls round 3): each row carries its own next step.
                  `${total} stuck · ${stuck.length} ${stuck.length === 1 ? 'reason' : 'reasons'}`}
            </p>
          )}
          <ListRows aria-label="What's stuck" data-testid="whats-stuck-list">
            {ordered.map((c) => {
              const d = done.get(c.groupId)
              const group = groupOf.get(c.groupId)
              const hero = heroGroupIds?.has(c.groupId) === true
              // The same fix clears other reasons too: one button for all of them, in the row (never beside Start here's).
              const shared = group && !hero ? sectionOf(list!.groups.filter((g) => !heroGroupIds?.has(g.id)), group.id) : null
              const apps = c.apps.length > 3 ? `${c.apps.slice(0, 3).map((a) => a.name).join(', ')} +${c.apps.length - 3}` : c.apps.map((a) => a.name).join(', ')
              return (
                <ListRow
                  key={focusId === c.groupId ? `${c.groupId}:focus` : c.groupId}
                  id={`stuck-${c.groupId}`}
                  className="scroll-mt-20"
                  data-testid={`whats-stuck-${c.groupId}`}
                  toggleLabel={`More on ${c.title}`}
                  // A result (Done · Undo) opens the row: it is the answer to the click just made.
                  // A link to one reason (?group=) opens it.
                  defaultOpen={d != null || focusId === c.groupId}
                  mark={
                    <>
                      {c.groupId === startGroupId && <Badge tone="brand">Start here</Badge>}
                      <span className="min-w-8 text-right text-sm font-semibold tabular-nums text-fg" data-testid={`whats-stuck-${c.groupId}-count`}>
                        {c.count}
                      </span>
                    </>
                  }
                  title={<span title={c.title}>{c.title}</span>}
                  meta={
                    // "oldest 4 d" under "Set aside after 30 days…" read as a contradiction (Screens check 2026-12-05).
                    c.oldestAt ? <span className="whitespace-nowrap tabular-nums" title="Longest in this state"><span className="sm:max-xl:sr-only">longest wait: </span>{ageLabel(c.oldestAt, now)}</span> : null
                  }
                  actions={
                    hero ? (
                      <span className="text-2xs text-fg-muted" data-testid={`whats-stuck-${c.groupId}-hero`}>
                        ↑ Runs with Start here
                      </span>
                    ) : c.action.kind === 'link' ? (
                      // Nothing to do here: where the cause is fixed (refused reports → SDK health).
                      <Btn kind="open" size="sm" variant="ghost" to={c.action.to} data-testid={`whats-stuck-${c.groupId}-action`}>
                        {c.label}
                      </Btn>
                    ) : list?.readOnly && c.action.kind !== 'open' ? (
                      // Someone who may only look: the page's line says who can; the row still opens.
                      null
                    ) : c.action.kind === 'below' && group ? (
                      // Its button is the group's own main action, on the row: nothing to look for further down.
                      <ActionButtons
                        actions={[groupPrimary(group)!.action]}
                        items={group.items}
                        target={group.label}
                        keyPrefix={group.id}
                        busyKey={list!.busyKey}
                        onAction={list!.onAction}
                        testIdPrefix={`pipeline-group-${group.id}`}
                      />
                    ) : c.action.kind === 'open' && !c.actionable && group?.settings ? (
                      <Btn kind="open" size="sm" variant="ghost" to={group.settings.to} title={group.settings.hint} data-testid={`whats-stuck-${c.groupId}-action`}>
                        {group.settings.label}
                      </Btn>
                    ) : c.action.kind === 'open' || c.action.kind === 'below' ? (
                      <Btn kind="open" size="sm" variant={c.groupId === primaryId ? 'primary' : 'ghost'} to={groupHref(c.groupId)} data-testid={`whats-stuck-${c.groupId}-action`}>
                        {c.label}
                      </Btn>
                    ) : (
                      <Btn kind={c.action.kind === 'pipeline' ? ACTION_KIND[c.action.action] : 'fix'}
                        size="sm"
                        variant={c.groupId === primaryId ? 'primary' : 'ghost'}
                        loading={busy === c.groupId}
                        disabled={busy != null && busy !== c.groupId}
                        onClick={() => setAsking(c)}
                        data-testid={`whats-stuck-${c.groupId}-action`}
                      >
                        {c.label}
                      </Btn>
                    )
                  }
                  detail={
                  <div className="space-y-1.5">
                    <p className="text-xs text-fg-muted empty:hidden">
                      {showApps && apps && <>{apps}{group ? null : ' · '}</>}
                      {group ? null : (
                        <Link to={groupHref(c.groupId)} className="font-medium text-accent-foreground hover:text-accent underline underline-offset-2 max-sm:py-3" data-testid={`whats-stuck-${c.groupId}-see`}>
                          See them
                        </Link>
                      )}
                    </p>
                    {c.hint && (
                      <p className="text-xs text-fg-secondary text-pretty" data-testid={`whats-stuck-${c.groupId}-hint`}>
                        {c.hint}
                      </p>
                    )}
                    {d && (
                      <p className={`text-xs ${d.ok > 0 ? 'text-ok-foreground' : 'text-danger-foreground'}`} role="status" data-testid={`whats-stuck-${c.groupId}-done`}>
                        {d.undone ?? (
                          <>
                            {d.ok > 0 ? `Done · ${d.ok} ${d.verb}` : 'Nothing changed'}
                            {d.failed > 0 && ` · ${d.failed} not: ${d.firstError}`}
                            {d.undo && (
                              <>
                                {' · '}
                                <button
                                  type="button"
                                  className="font-semibold text-brand underline-offset-2 hover:underline disabled:opacity-50"
                                  disabled={busy != null}
                                  onClick={() => void undo(c.groupId)}
                                  data-testid={`whats-stuck-${c.groupId}-undo`}
                                >
                                  Undo
                                </button>
                              </>
                            )}
                          </>
                        )}
                      </p>
                    )}
                    {shared && !list?.readOnly ? <SharedFix section={shared} list={list!} /> : null}
                    {group ? <PipelineGroupDetail group={group} props={list!} omitPrimary={hero || c.action.kind === 'below' || rowButtons.has(c.groupId)} /> : null}
                  </div>
                  }
                />
              )
            })}
          </ListRows>
        </div>
      )}
      {asking && (
        <ConfirmDialog confirmKind={asking.action.kind === 'pipeline' ? ACTION_KIND[asking.action.action] : 'fix'}
          title={`${asking.title}: ${asking.label}`}
          body={asking.confirm}
          confirmLabel={asking.label.replace(/ \(.*\)$/, '')}
          // Closing a report tells its reporter: the confirm reads as such. Setting aside and sending are undone with Undo.
          tone={asking.action.kind === 'pipeline' && (asking.action.action === 'mark_fixed' || asking.action.action === 'dismiss') ? 'danger' : 'default'}
          loading={busy === asking.groupId}
          onCancel={() => setAsking(null)}
          onConfirm={() => run(asking)}
        />
      )}
    </Section>
  )
}

/** "The same fix clears 2 reasons": the one button that runs it on all of them. */
function SharedFix({ section, list }: { section: NonNullable<ReturnType<typeof sectionOf>>; list: PipelineGroupsProps }) {
  const { ids, reportIds } = sectionRun(section.groups)
  const label = ACTION_META[section.action].label
  const key = `${section.action}:section`
  return (
    <p className="flex flex-wrap items-center gap-2 text-sm text-fg-secondary" data-testid={`pipeline-action-section-${section.action}`}>
      The same fix clears {section.groups.length} reasons.
      <Btn
        kind={ACTION_KIND[section.action]}
        size="sm"
        variant="ghost"
        loading={list.busyKey === key}
        disabled={ids.length === 0 || (list.busyKey != null && list.busyKey !== key)}
        onClick={() => list.onAction({ action: section.action, fixIds: ids, reportIds, target: `${section.groups.length} groups: ${label}` }, key)}
        data-testid={`pipeline-action-section-${section.action}-run`}
      >
        {label} for all{ids.length > 1 ? ` (${ids.length})` : ''}
      </Btn>
    </p>
  )
}
