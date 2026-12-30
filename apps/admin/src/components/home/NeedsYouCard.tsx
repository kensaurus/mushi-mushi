/**
 * FILE: apps/admin/src/components/home/NeedsYouCard.tsx
 * PURPOSE: The few things on this app that need the owner, most costly
 *          first: one sentence and one button each, at most five. Counts
 *          come from the page each button opens (the /pipeline groups, the
 *          open-report filters), so the click shows the same number.
 *
 *          Above them, "Fix these first": at most three root causes from the
 *          Health check (plan-simplicity-2026-10 Phase 1), each once, with how
 *          many items wait on it and its one fix. The pipeline rows a root
 *          cause explains are left out of the list below by the server.
 *
 *          Above both, the person's own gates (review r7 S5, lib/homeOwnerGates.ts):
 *          their authenticator app, fixes shipped past a hold that nobody read,
 *          and Mushi Mushi's own decisions waiting for an answer. They never
 *          count against the five rows, so a bug is never pushed out by them.
 *
 *          The picture over Home says the first task, with its button (ADR 0168). The list then starts with
 *          the second one and has no filled button of its own.
 */

import { useEffect, useState, type ReactNode } from 'react'
import { Btn, Section, Skeleton } from '../ui'
import type { FixFirstItem, HomeSection, NeedsYouItem } from '../../lib/projectHome'
import { HomeSectionBody } from './HomeSectionBody'
import { CAUSE_TONE, needCount, NEED_DETAIL, needTone, TaskCell } from './TaskCell'
import { Mascot } from '../mascot/Mascot'
import { HOME_ALL_CLEAR } from '../../lib/fieldGuide'
import { useMarkPageEmpty } from '../../lib/pageHelpContext'
import { useActiveProjectId } from '../ProjectSwitcher'
import { OnePromptLine } from '../settings/OnePromptDoor'
import { consoleDate } from '../../lib/format'
import { NEEDS_YOU_LIMIT, homeFirst, waitingLine } from '../../lib/homeFirst'
import { getStoredProjectScopeMode, openAppOnly } from '../../lib/projectScope'
import { needsYouChangeLine, readNeedsYouSeen, writeNeedsYouSeen } from '../../lib/needsYouSeen'

/**
 * Home shows one app, so its buttons open that app's items. With "All apps"
 * stored from an earlier visit, "1 critical bug is waiting" used to open Bugs
 * combined across every app: "6 reports · 6 critical", this app's bug third
 * (journey walk, 2026-11-28). Clicking leaves All apps for this app, as an
 * app group's "Open →" does.
 */
function useStayOnThisApp(): () => void {
  const projectId = useActiveProjectId()
  return () => {
    if (projectId && getStoredProjectScopeMode() === 'all') openAppOnly(projectId)
  }
}

/**
 * "+3 since you last looked": the Fixes queue's count against the one this
 * browser saw on the last visit (lib/needsYouSeen.ts). The last count is read
 * once per app, so a realtime reload keeps comparing with the last visit.
 */
function useSinceLastLooked(count: number | null, userId: string | null): string | null {
  const projectId = useActiveProjectId()
  const scope = projectId ? `${userId ?? ''}:${projectId}` : null
  const [seen, setSeen] = useState(() => ({ scope, n: projectId ? readNeedsYouSeen(projectId, userId) : null }))
  if (seen.scope !== scope) setSeen({ scope, n: projectId ? readNeedsYouSeen(projectId, userId) : null })
  useEffect(() => {
    if (projectId && count != null) writeNeedsYouSeen(projectId, count, userId)
  }, [projectId, userId, count])
  return count == null || seen.scope !== scope ? null : needsYouChangeLine(seen.n, count)
}

/**
 * The bugs-need-you count in the list: 0 when the list is read and has no
 * such row, null when unknown. A failed Fixes queue read also leaves the row
 * out, so it is unknown then, never 0 ("36 fewer since you last looked").
 */
function fixesCountOf(section: HomeSection<NeedsYouItem[]>, partial: readonly string[]): number | null {
  if (section.status !== 'ok' || partial.includes('fixes')) return null
  const row = (section.data ?? []).find((i) => i.id === 'fixes_need_you')
  if (!row) return 0
  return typeof row.count === 'number' ? row.count : null
}

/** "Ends 3 Jan 2027 18:38, your time." */
export function keyEndLine(iso: string): string {
  return `${Date.parse(iso) <= Date.now() ? 'Ended' : 'Ends'} ${consoleDate(iso, { time: true })}, your time.`
}

function SinceLine({ line }: { line: string | null }) {
  if (!line) return null
  return (
    <p className="text-2xs text-fg-muted" data-testid="home-needs-you-since">
      {line}
    </p>
  )
}

interface Props {
  section: HomeSection<NeedsYouItem[]>
  /** Root causes from the Health check, shown first (absent on older servers). */
  fixFirst?: HomeSection<FixFirstItem[]>
  /** Items the console adds itself (an open setup step), placed first. */
  leading?: NeedsYouItem[]
  /** The person's own gates (lib/homeOwnerGates.ts), shown above everything, outside the five rows. */
  gates?: NeedsYouItem[]
  /** Reads the list could not use; it may be missing an item. */
  partial?: string[]
  /**
   * A read the list waits on has not answered yet (the held-fixes count): never "all clear"
   * before it is in (review r7 S1), and no "could not be read" line either.
   */
  pending?: boolean
  /**
   * The app has received real reports. The field guide only says "all clear"
   * for an app that has been watched: a brand-new app with nothing in it is
   * not clear, it is unchecked (never fake healthy, docs/DESIGN-SYSTEM.md).
   */
  hasReports?: boolean
  /**
   * The page already shows the one "do this next" (the setup checklist), so
   * every button here is quiet. Home had two primary next steps competing
   * (owner's walkthrough, 2026-11-17).
   */
  primaryElsewhere?: boolean
  /** The task the picture over the page says already (lib/homeFirst): left out here. */
  saidAbove?: string | null
  /** The picture over the page says "nothing needs you" already. */
  clearAbove?: boolean
  /** The signed-in person: "since you last looked" is kept per person and app. */
  userId?: string | null
}

/** From 640 px the rows of a list share its columns: every button is as wide as the list's longest one. */
// mushi-mushi-allowlist: the cell holds a number of four digits
const ROWS = 'task-list sm:grid sm:grid-cols-[4.875rem_minmax(0,1fr)_auto] -mx-4 sm:-mx-5 xl:-mx-6'
// mushi-mushi-allowlist: the same cell on a phone, for three digits
const ROW = 'relative grid min-h-13 grid-cols-[3.5rem_minmax(0,1fr)_auto] items-center gap-x-3.5 pr-4 sm:col-span-full sm:grid-cols-subgrid sm:pr-5 xl:pr-6'
const ROW_WORDS = 'min-w-0 py-2'
/** Each row has one way on: on a phone the whole row is it (.row-open). */
const ROW_BTN = 'row-open shrink-0 sm:justify-between'

/** One root cause: what is wrong, how much waits on it, and its one fix. */
function FixFirstRow({ item, quiet }: { item: FixFirstItem; quiet: boolean }) {
  const stayOnThisApp = useStayOnThisApp()
  const fix = item.fix
  const waiting = waitingLine(item)
  return (
    // The same row as the list below it: mark, words, button (a root cause used to start 24 px to the left, with a bare link).
    <li className={ROW} data-testid={`home-fix-first-${item.id}`}>
        <TaskCell tone={CAUSE_TONE[item.severity]} />
        <div className={ROW_WORDS}>
          <p className="text-base leading-snug font-semibold text-pretty text-fg">{item.title}</p>
          <p className="text-sm text-fg-faint">
            {item.detail}
            {waiting && <span className="font-medium text-fg"> {waiting}</span>}
          </p>
          {fix?.kind === 'guided' && fix.steps.length > 0 && (
            <ol className="mt-1 list-decimal pl-4 text-sm text-fg-secondary">
              {fix.steps.map((step) => (
                <li key={step}>{step}</li>
              ))}
            </ol>
          )}
          {fix?.kind === 'auto' && <p className="mt-1 text-sm text-fg-secondary">Mushi Mushi fixes this on its own.</p>}
        </div>
        {fix?.kind === 'one_click' && (
          <Btn kind="open" size="sm" className={ROW_BTN} variant={quiet ? 'ghost' : 'primary'} to={fix.to} onClick={stayOnThisApp}>
            {fix.label}
          </Btn>
        )}
        {fix?.kind === 'guided' && fix.to && (
          <Btn kind="open" size="sm" className={ROW_BTN} variant="ghost" to={fix.to} onClick={stayOnThisApp}>
            {fix.label}
          </Btn>
        )}
    </li>
  )
}

function FixFirst({ items, primary, titled }: { items: readonly FixFirstItem[]; primary: boolean; titled: boolean }) {
  if (items.length === 0) return null
  return (
    <div className="task-group" data-testid="home-fix-first">
      {titled ? <p className="pb-1 text-sm font-semibold text-fg-secondary">Fix these first</p> : null}
      <ol className={ROWS}>
        {items.map((item, i) => (
          <FixFirstRow key={item.key} item={item} quiet={!(primary && i === 0)} />
        ))}
      </ol>
      <OnePromptLine />
    </div>
  )
}

/** The rows of a Needs you list: one sentence and one button each (ADR 0099: one primary per section). */
function NeedsYouRows({ items, primaryFirst, testId }: { items: readonly NeedsYouItem[]; primaryFirst: boolean; testId: string }) {
  const stayOnThisApp = useStayOnThisApp()
  return (
    <ol className={ROWS} data-testid={testId}>
      {items.map((item, i) => i === 0 && primaryFirst ? (
        // The page's one focal point: what to do first, large, with the only filled button.
        <li key={item.id} className={ROW} data-testid={`home-needs-you-${item.id}`} {...item.fact}>
          <TaskCell tone={needTone(item)} id={item.id} />
          <div className="col-span-2 min-w-0 py-3">
            <p className="ground-title">{item.text}</p>
            {item.detail ? <p className="mt-0.5 text-base text-fg-secondary">{item.detail}</p> : null}
            {item.endsAt ? <p className="text-sm text-fg-secondary">{keyEndLine(item.endsAt)}</p> : null}
            <RepairSteps item={item} />
            <div className="mt-3 flex flex-wrap items-center gap-3">
              <Btn kind="open" size="md" variant="primary" {...(item.action.external ? { href: item.action.to } : { to: item.action.to, onClick: stayOnThisApp })}>
                {item.action.label}
              </Btn>
              {item.unit && item.count != null ? (
                <span className="text-sm text-fg-secondary"><span className="font-semibold tabular-nums text-fg">{item.count.toLocaleString('en-US')}</span> {item.unit}</span>
              ) : null}
            </div>
          </div>
        </li>
      ) : (
        <NeedRow key={item.id} item={item}>
          {/* An outside address (GitHub) opens in a new tab; it never changes the app in view. */}
          <Btn
            kind="open"
            size="sm"
            variant="ghost"
            className={ROW_BTN}
            {...(item.action.external ? { href: item.action.to } : { to: item.action.to, onClick: stayOnThisApp })}
          >
            {item.action.label}
          </Btn>
        </NeedRow>
      ))}
    </ol>
  )
}

function NeedRow({ item, children }: { item: NeedsYouItem; children: ReactNode }) {
  const { shown, text, heard } = needCount(item)
  const detail = item.detail ?? NEED_DETAIL[item.id]
  return (
    <li className={ROW} data-testid={`home-needs-you-${item.id}`} {...item.fact}>
      <TaskCell tone={needTone(item)} shown={shown} id={item.id} />
      <div className={ROW_WORDS}>
        <p className="text-base leading-snug font-semibold text-pretty text-fg">{heard ? <span className="sr-only">{heard}</span> : null}<span className="inline-block first-letter:uppercase">{text}</span></p>
        {detail ? <p className="text-sm text-fg-secondary">{detail}</p> : null}
        {item.endsAt ? <p className="text-sm text-fg-secondary">{keyEndLine(item.endsAt)}</p> : null}
        <RepairSteps item={item} />
      </div>
      {children}
    </li>
  )
}

function RepairSteps({ item }: { item: NeedsYouItem }) {
  if (!item.steps || item.steps.length === 0) return null
  return (
    <ol className="mt-1 list-decimal pl-4 text-sm text-fg-secondary" data-testid={`home-needs-you-${item.id}-repairs`}>
      {item.steps.map((step) => (
        <li key={step}>{step}</li>
      ))}
    </ol>
  )
}

/** The person's own gates, first and outside the five rows (review r7 S5). */
function OwnerGates({ items, primary }: { items: readonly NeedsYouItem[]; primary: boolean }) {
  if (items.length === 0) return null
  return (
    <div className="task-group" data-testid="home-owner-gates">
      <NeedsYouRows items={items} primaryFirst={primary} testId="home-owner-gates-list" />
    </div>
  )
}

export function NeedsYouCard({ section, fixFirst, leading = [], gates: allGates = [], partial = [], pending = false, hasReports = false, primaryElsewhere = false, saidAbove = null, clearAbove = false, userId = null }: Props) {
  const since = useSinceLastLooked(fixesCountOf(section, partial), userId)
  const allCauses = fixFirst?.status === 'ok' ? (fixFirst.data ?? []).slice(0, 3) : []
  const gates = allGates.filter((g) => g.id !== saidAbove)
  const causes = allCauses.filter((c) => c.key !== saidAbove)
  // One filled button on the page (ADR 0099): the first task's, wherever it stands. The rest are quiet.
  const primary = primaryElsewhere || saidAbove ? null : (homeFirst({ gates, causes, items: [...leading, ...(section.data ?? [])] })?.from ?? 'needs_you')
  // Every read answered, nothing waits, and the app has real reports.
  const trulyClear = allCauses.length === 0 && partial.length === 0 && !pending && hasReports
  // Nothing needs you: one calm line, not a card (ADR 0069). The health
  // lights under it are the app's live status.
  const nothingWaits = section.status === 'ok' && allCauses.length === 0 && allGates.length + leading.length + (section.data ?? []).length === 0
  const saidClear = nothingWaits && !pending && clearAbove
  // The field guide says it here.
  useMarkPageEmpty(nothingWaits && trulyClear && !clearAbove)
  if (saidClear) return since ? <div id="home-needs-you" data-testid="home-needs-you-clear"><SinceLine line={since} /></div> : null
  if (nothingWaits) {
    return (
      <div id="home-needs-you" aria-label="Needs you" role="status" data-testid="home-needs-you-clear" className="flex min-w-0 items-center gap-2">
        {trulyClear ? (
          <Mascot {...HOME_ALL_CLEAR} size="sm" />
        ) : (
          <p className="text-sm text-fg-secondary">{pending ? 'Still checking what needs you.' : 'Nothing needs you right now.'}</p>
        )}
        <SinceLine line={since} />
        {partial.length > 0 && <p className="text-2xs text-fg-faint">Some checks could not be read just now, so this may be missing an item.</p>}
      </div>
    )
  }
  // The picture said the only thing that waits: no heading over an empty list.
  if (saidAbove && section.status === 'ok' && partial.length === 0 && gates.length + causes.length === 0 && [...leading, ...(section.data ?? [])].every((i) => i.id === saidAbove)) {
    return <p id="home-needs-you" className="text-sm text-fg-secondary" data-testid="home-needs-you-only-one">Nothing else needs you right now.</p>
  }
  return (
    <Section title={saidAbove ? 'Then these' : 'Needs you'} id="home-needs-you">
      <SinceLine line={since} />
      {primaryElsewhere && (
        <p className="mb-2 text-2xs text-fg-muted" data-testid="home-needs-you-after-setup">
          After the setup step above:
        </p>
      )}
      <OwnerGates items={gates} primary={primary === 'gates'} />
      <FixFirst items={causes} primary={primary === 'fix_first'} titled={!saidAbove} />
      <HomeSectionBody section={section} what="what needs you" notConnectedText="Nothing to check yet.">
        {(items) => {
          const all = [...leading, ...items].slice(0, NEEDS_YOU_LIMIT).filter((i) => i.id !== saidAbove)
          return (
            <>
              {/* Only root causes or gates wait (an empty list without them is the one line above). */}
              {all.length === 0 && saidAbove && partial.length > 0 ? null : all.length === 0 ? (
                <p className="text-sm text-fg-secondary" data-testid="home-needs-you-clear">
                  Nothing else needs you right now.
                </p>
              ) : (
                <NeedsYouRows items={all} primaryFirst={primary === 'needs_you'} testId="home-needs-you" />
              )}
              {partial.length > 0 && (
                <p className="mt-2 text-2xs text-fg-faint">Some checks could not be read just now, so this list may be missing an item.</p>
              )}
            </>
          )
        }}
      </HomeSectionBody>
    </Section>
  )
}

export function NeedsYouSkeleton() {
  return (
    <Section title="Needs you">
      <div className="space-y-2">
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-6 w-full" />
        ))}
      </div>
    </Section>
  )
}
