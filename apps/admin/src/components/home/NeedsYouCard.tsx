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
 *          Where Kenji's note stands over Home (ADR 0167) he says the first task, with its button. The
 *          list then starts with the second one and has no filled button of its own.
 */

import { useEffect, useState } from 'react'
import { Btn, Section, Skeleton } from '../ui'
import type { FixFirstItem, HomeSection, NeedsYouItem } from '../../lib/projectHome'
import { HomeSectionBody } from './HomeSectionBody'
import { StatusGlyph, type SignalTone } from '../signal/StatusGlyph'
import { Mascot } from '../mascot/Mascot'
import { HOME_ALL_CLEAR } from '../../lib/fieldGuide'
import { useMarkPageEmpty } from '../../lib/pageHelpContext'
import { useActiveProjectId } from '../ProjectSwitcher'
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
  /** The task Kenji's note over the page says already (lib/homeFirst): left out here. */
  saidAbove?: string | null
  /** Kenji's note stands over the page, so "nothing needs you" is his to say too. */
  kenjiSpeaks?: boolean
  /** The signed-in person: "since you last looked" is kept per person and app. */
  userId?: string | null
}

const CAUSE_TONE: Record<FixFirstItem['severity'], SignalTone> = { critical: 'danger', warn: 'warn', info: 'info' }
/**
 * From 640 px the rows of a list share its columns: every button is as wide as the list's longest one
 * and the counts line up before them. A fixed width made short lists wrap a title they had room for.
 */
const ROWS = 'sm:grid sm:grid-cols-[auto_minmax(0,1fr)_auto_auto] sm:[column-gap:0]'
const ROW = 'relative sm:col-span-full sm:grid sm:grid-cols-subgrid'
/** On a phone the count stands under the words, so it takes no room beside them. */
const PHONE_ROW = 'max-sm:grid max-sm:grid-cols-[auto_minmax(0,1fr)_auto]'
const ROW_WORDS = 'min-w-0 flex-1 sm:pl-3'
/** A row with no count gives that room to its words. */
const ROW_WORDS_WIDE = `${ROW_WORDS} sm:col-span-2`
/** Each row has one way on: on a phone the whole row is it (.row-open). */
const ROW_BTN = 'row-open shrink-0 sm:col-start-4 sm:ml-3 sm:justify-between'

/** One root cause: what is wrong, how much waits on it, and its one fix. */
function FixFirstRow({ item, quiet }: { item: FixFirstItem; quiet: boolean }) {
  const stayOnThisApp = useStayOnThisApp()
  const fix = item.fix
  const waiting = waitingLine(item)
  return (
    // The same row as the list below it: mark, words, button (a root cause used to start 24 px to the left, with a bare link).
    <li className={`min-h-11 py-1.5 ${ROW}`} data-testid={`home-fix-first-${item.id}`}>
      <div className={`flex items-center gap-y-1 max-sm:gap-x-3 ${ROW}`}>
        <StatusGlyph tone={CAUSE_TONE[item.severity]} />
        <div className={ROW_WORDS_WIDE}>
          <p className="text-sm font-medium text-pretty text-fg">{item.title}</p>
          <p className="text-sm text-fg-faint">
            {item.detail}
            {waiting && <span className="font-medium text-fg"> {waiting}</span>}
          </p>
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
      </div>
      {fix?.kind === 'guided' && fix.steps.length > 0 && (
        <ol className="mt-1 list-decimal pl-11 text-sm text-fg-secondary sm:col-span-full">
          {fix.steps.map((step) => (
            <li key={step}>{step}</li>
          ))}
        </ol>
      )}
      {fix?.kind === 'auto' && <p className="mt-1 pl-6 text-sm text-fg-secondary sm:col-span-full">Mushi Mushi fixes this on its own.</p>}
    </li>
  )
}

function FixFirst({ items, primary, titled }: { items: readonly FixFirstItem[]; primary: boolean; titled: boolean }) {
  if (items.length === 0) return null
  return (
    <div className="border-b border-rule-subtle pt-2" data-testid="home-fix-first">
      {titled ? <p className="text-2xs font-semibold text-fg-secondary">Fix these first</p> : null}
      <ol className={`divide-y divide-rule-subtle ${ROWS}`}>
        {items.map((item, i) => (
          <FixFirstRow key={item.key} item={item} quiet={!(primary && i === 0)} />
        ))}
      </ol>
    </div>
  )
}

/** How much it costs to leave it: the server's own impact order, as the shared mark. */
function needTone(item: Pick<NeedsYouItem, 'id' | 'impact'>): SignalTone {
  if (item.impact >= 90) return 'danger'
  return item.impact >= 60 || item.id.startsWith('gate_') ? 'warn' : 'info'
}

/** The rows of a Needs you list: one sentence and one button each (ADR 0099: one primary per section). */
function NeedsYouRows({ items, primaryFirst, testId }: { items: readonly NeedsYouItem[]; primaryFirst: boolean; testId: string }) {
  const stayOnThisApp = useStayOnThisApp()
  return (
    <ol className={`divide-y divide-rule-subtle ${ROWS}`} data-testid={testId}>
      {items.map((item, i) => i === 0 && primaryFirst ? (
        // The page's one focal point: what to do first, large, with the only filled button.
        <li key={item.id} className="flex min-w-0 items-start gap-3 pb-5 sm:col-span-full" data-testid={`home-needs-you-${item.id}`} {...item.fact}>
          <StatusGlyph tone={needTone(item)} className="mt-1.5 size-5!" />
          <div className="min-w-0 flex-1">
            <p className="text-2xl leading-8 font-semibold tracking-tight text-balance text-fg phone:text-lg phone:leading-6">{item.text}</p>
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
        <li key={item.id} className={`flex min-h-11 items-center gap-y-1 py-1.5 max-sm:gap-x-3 ${PHONE_ROW} ${ROW}`} data-testid={`home-needs-you-${item.id}`} {...item.fact}>
          <StatusGlyph tone={needTone(item)} />
          <div className={item.unit && item.count != null ? ROW_WORDS : ROW_WORDS_WIDE}>
            <p className="text-sm font-medium text-pretty text-fg">{item.text}</p>
            {item.detail ? <p className="text-sm text-fg-faint">{item.detail}</p> : null}
            {item.endsAt ? <p className="text-sm text-fg-faint">{keyEndLine(item.endsAt)}</p> : null}
            <RepairSteps item={item} />
          </div>
          {item.unit && item.count != null ? (
            <span className="shrink-0 text-2xs text-fg-faint max-sm:col-start-2 max-sm:row-start-2 sm:col-start-3 sm:ml-3 sm:text-right">
              <span className="text-sm font-semibold tabular-nums text-fg">{item.count.toLocaleString('en-US')}</span> {item.unit}
            </span>
          ) : null}
          {/* An outside address (GitHub) opens in a new tab; it never changes the app in view. */}
          <Btn
            kind="open"
            size="sm"
            variant="ghost"
            className={`${ROW_BTN} max-sm:col-start-3 max-sm:row-start-1`}
            {...(item.action.external ? { href: item.action.to } : { to: item.action.to, onClick: stayOnThisApp })}
          >
            {item.action.label}
          </Btn>
        </li>
      ))}
    </ol>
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
    <div className="border-b border-rule-subtle" data-testid="home-owner-gates">
      <NeedsYouRows items={items} primaryFirst={primary} testId="home-owner-gates-list" />
    </div>
  )
}

export function NeedsYouCard({ section, fixFirst, leading = [], gates: allGates = [], partial = [], pending = false, hasReports = false, primaryElsewhere = false, saidAbove = null, kenjiSpeaks = false, userId = null }: Props) {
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
  const kenjiSaysClear = nothingWaits && trulyClear && kenjiSpeaks
  // Kenji says it here, so the note at the top of the page comes without him.
  useMarkPageEmpty(nothingWaits && trulyClear && !kenjiSpeaks)
  if (kenjiSaysClear) return since ? <div id="home-needs-you" data-testid="home-needs-you-clear"><SinceLine line={since} /></div> : null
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
  // He said the only thing that waits: no heading over an empty list.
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
