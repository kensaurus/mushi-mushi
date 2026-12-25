/**
 * FILE: apps/admin/src/pages/ChecksPage.tsx
 * PURPOSE: /checks, named Health since the owner's North Star UI spec (2026-12-14, P3): the
 *          top-level row every check sits under. "is my app OK, and which check is red?" (console
 *          journeys 2026-10-27). One white panel (2026-12-24): how many need you,
 *          then every check once as the same row, name · what it covers · age ·
 *          state, worst first: failed, findings, a run too old, could not read;
 *          then the ones not set up and not run yet; then the passing and
 *          watching ones folded into one line ("✓ 8 passing · ● 2 watching").
 *          The whole row opens the check. Ranking, the change since your last
 *          visit and the age grading are lib/checkSignals.ts (2026-11-18).
 *
 * Data: one nav-meta read for the check slices (the same aggregate the
 *       sidebar uses, asked for these slices only) and the app blueprint read
 *       for the recipe, design and CI cards. The state rules live in
 *       lib/checkCardStatus.ts: Pass only after a run was read, a platform
 *       cron error never fails this app's Health card, an unread slice is
 *       "Status unavailable", never "Failed". (Rules first written in PR 756 for
 *       bug 011fd428.)
 *
 * Labels, descriptions, icons and plan gates come from NAV_REGISTRY. A check
 * whose page is a Lab (AI prompts, CI runners) is listed only while that Lab
 * is on, so the grid never offers a page the sidebar hides.
 */

import { NoAppState, useAppPresence } from '../components/NoAppState'
import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { PAGE_CONTENT_STACK } from '../lib/pageLayout'
import { usePublishPageContext } from '../lib/pageContext'
import { PageHeaderBar } from '../components/PageHeaderBar'
import { PagePosture, POSTURE_PRIORITY } from '../components/PagePosture'
import { Skeleton } from '../components/ui'
import { PanelGroup } from '../components/ui/page-layout'
import { PageStatus, type PageStatusTone } from '../components/ui/page-status'
import { IconShieldCheck } from '../components/icons'
import { UpgradePill } from '../components/billing/UpgradeNudge'
import { useActiveProjectId } from '../components/ProjectSwitcher'
import { HEALTH_CARD_PATHS } from '../lib/navRegistry'
import { buildOperatorNav, type BuiltNavItem } from '../lib/buildNav'
import { navSlicesForPaths } from '../lib/navBadges'
import { isCloudMode } from '../lib/env'
import { useEntitlements } from '../lib/useEntitlements'
import { usePageData } from '../lib/usePageData'
import { normalizeNavSlices, type WorkspaceNavMetaResponse } from '../lib/workspaceNavMetaResponse'
import { pluralizeWithCount, consoleDate } from '../lib/format'
import type { RecipeElementSummary, RecipeResponse } from '../lib/recipeTypes'
import type { FreshEyesListData } from '../lib/freshEyes'
import { buildCheckCardViews, type CheckCardState, type CheckCardView, type ObservedElement } from '../lib/checkCardStatus'
import { baselineSnapshot, checkAlerts, countChange, readBaseline, staleness, STALE_DAYS, writeBaseline, type CheckAlert, type CheckBaseline } from '../lib/checkSignals'
import { useNow } from '../lib/useNow'
import { AgeCell, ChangeChip } from '../components/signal/AgeChips'
import { StatusMark, type RunStatus } from '../components/signal/StatusMark'
import { StatusGlyph, TONE_INK, type SignalTone } from '../components/signal/StatusGlyph'
import type { OpsReadResponse } from '../lib/kensaurusOpsTypes'
import { providerState } from '../lib/providersView'
import { useReadTimedOut } from '../lib/ciReadTimeout'
import { CiNotChecked } from '../components/ci/CiNotChecked'

const ALL_PATHS = HEALTH_CARD_PATHS

/** One nav-meta read with only the check slices (judge rides on include=counts). */
const NAV_META_PATH = `/v1/admin/workspace/nav-meta?${new URLSearchParams({
  include: 'counts,inventory',
  slices: navSlicesForPaths(ALL_PATHS).join(','),
}).toString()}`

/** path → registry-backed nav item (label, description, icon, gate). */
const NAV_BY_PATH: ReadonlyMap<string, BuiltNavItem> = new Map(
  buildOperatorNav().flatMap((section) => section.items.map((item) => [item.path, item] as const)),
)

/** Worst first: what failed, then what has findings, then what is unknown, then the rest. */
const STATE_RANK: Record<CheckCardState, number> = {
  failed: 0,
  findings: 1,
  unavailable: 2,
  not_checked: 3,
  not_set_up: 4,
  watching: 5,
  pass: 6,
}

/** Each state's status mark (colour plus glyph): ✕ failed, ⧗ findings, ● watching pulses, ✓ pass, ○ the rest. */
const STATE_STATUS: Record<CheckCardState, RunStatus> = {
  failed: 'failed',
  findings: 'slow',
  unavailable: 'idle',
  not_checked: 'idle',
  not_set_up: 'idle',
  watching: 'running',
  pass: 'passed',
}

/**
 * The banner's marks, worst first: only the states that need you. Each count shows once on the
 * page (2026-11-18 round 2: "2 watching · 1 passing" sat in the banner and again on the fold):
 * passing and watching are counted on their fold, not set up and not run on their list.
 */
const COUNT_MARKS: ReadonlyArray<{ state: CheckCardState; tone: SignalTone; word: string }> = [
  { state: 'failed', tone: 'danger', word: 'failed' },
  { state: 'findings', tone: 'warn', word: 'with findings' },
  { state: 'unavailable', tone: 'off', word: 'could not read' },
]

/** Passing and watching checks fold into one line. */
const FOLDED: ReadonlySet<CheckCardState> = new Set(['pass', 'watching'])
/** Checks that are not running yet: a list per state, named once in its heading and not on every row. */
const IDLE_GROUPS = [
  { state: 'not_set_up', word: 'Not set up' },
  { state: 'not_checked', word: 'Not run yet' },
] as const satisfies ReadonlyArray<{ state: CheckCardState; word: string }>

/** The last run's age as a graded cell (components/signal/AgeChips). */
function RunAge({ lastRunAt, now }: { lastRunAt: string | null | undefined; now: number }) {
  const age = staleness(lastRunAt, now)
  if (!age) return null
  const words = age.short === 'now' ? 'Last run just now' : `Last run ${age.short} ago${age.stale ? ', stale' : ''}`
  return <AgeCell age={age} words={words} title={lastRunAt ? `${words} (${consoleDate(lastRunAt, { time: true })})` : words} testId="checks-age" />
}

interface CheckCard {
  path: string
  item: BuiltNavItem
  view: CheckCardView | null
}

/** Exported for tests; page modules are knip entries, so it carries no tag. Cards worst first; a card still loading keeps its place at the end. */
export function sortCheckCards(cards: readonly CheckCard[]): CheckCard[] {
  return cards
    .map((card, index) => ({ card, index }))
    .sort((a, b) => {
      const ra = a.card.view ? STATE_RANK[a.card.view.state] : 7
      const rb = b.card.view ? STATE_RANK[b.card.view.state] : 7
      return ra - rb || a.index - b.index
    })
    .map((x) => x.card)
}

/**
 * Exported for tests; page modules are knip entries, so it carries no tag. How many checks are in
 * each state, plus how many are still being read. The banner marks and the passing fold both read
 * this, so no two places on the page count differently (2026-11-18).
 */
export function checkCounts(cards: readonly CheckCard[]): Record<CheckCardState, number> & { reading: number } {
  const out = { failed: 0, findings: 0, unavailable: 0, not_checked: 0, not_set_up: 0, watching: 0, pass: 0, reading: 0 }
  for (const c of cards) {
    if (c.view) out[c.view.state] += 1
    else out.reading += 1
  }
  return out
}

/** The banner: one mark per non-empty problem state, worst first; the sentence when nothing needs you. */
function CountMarks({ counts, fallback, stale = 0 }: { counts: ReturnType<typeof checkCounts>; fallback: string; stale?: number }) {
  const any = COUNT_MARKS.some((m) => counts[m.state] > 0) || counts.reading > 0 || stale > 0
  if (!any) return <span data-testid="checks-counts">{fallback}</span>
  return (
    <span className="flex flex-wrap items-center gap-x-3 gap-y-1" data-testid="checks-counts">
      {COUNT_MARKS.filter((m) => counts[m.state] > 0).map((m) => (
        <span key={m.state} className="inline-flex items-center gap-1 whitespace-nowrap" data-testid={`checks-count-${m.state}`}>
          <StatusGlyph tone={m.tone} />
          <span className={`font-extrabold tabular-nums ${TONE_INK[m.tone]}`}>{counts[m.state]}</span>
          <span className="text-fg-secondary">{m.word}</span>
        </span>
      ))}
      {/* An old pass is in the list of what needs you, so it is counted here too. */}
      {stale > 0 && (
        <span className="inline-flex items-center gap-1 whitespace-nowrap" data-testid="checks-count-stale">
          <StatusGlyph tone="warn" />
          <span className={`font-extrabold tabular-nums ${TONE_INK.warn}`}>{stale}</span>
          <span className="text-fg-secondary">{stale === 1 ? 'run too old' : 'runs too old'}</span>
        </span>
      )}
      {counts.reading > 0 && (
        <span className="inline-flex items-center gap-1 whitespace-nowrap text-fg-secondary" data-testid="checks-count-reading">
          <StatusMark status="running" />
          {counts.reading} reading
        </span>
      )}
    </span>
  )
}

/** Exported for tests; page modules are knip entries, so it carries no tag. One sentence (the page context summary): what needs you first, then what is fine. */
export function checksStatus(cards: readonly CheckCard[]): { tone: PageStatusTone; sentence: string } {
  const ready = cards.filter((c) => c.view)
  const failed = ready.filter((c) => c.view!.state === 'failed')
  const findings = ready.filter((c) => c.view!.state === 'findings')
  const pass = ready.filter((c) => c.view!.state === 'pass').length
  const notSetUp = ready.filter((c) => c.view!.state === 'not_set_up').length
  const red = [...failed, ...findings]
  const rest = [
    pass > 0 ? `${pass} ${pass === 1 ? 'passes' : 'pass'}` : null,
    notSetUp > 0 ? `${notSetUp} not set up` : null,
  ].filter(Boolean)
  const restText = rest.length > 0 ? ` ${rest.join(', ')}.` : ''
  const unread = ready.filter((c) => c.view!.state === 'unavailable').length
  if (red.length === 0) {
    // A check Mushi could not read is not a pass: never "nothing needs you" over it.
    if (unread > 0) {
      return {
        tone: 'warn',
        sentence: `Mushi Mushi could not read ${unread === cards.length ? 'your checks' : pluralizeWithCount(unread, 'check')} right now, so ${unread === 1 ? 'its' : 'their'} state is unknown. Reload in a minute.${restText}`,
      }
    }
    if (ready.length < cards.length) return { tone: 'neutral', sentence: 'Reading your checks…' }
    return { tone: pass > 0 ? 'ok' : 'neutral', sentence: `No check needs you right now.${restText}` }
  }
  const names = red.slice(0, 3).map((c) => `${c.item.label} (${c.view!.chip.toLowerCase()})`)
  const more = red.length > 3 ? ` and ${red.length - 3} more` : ''
  return {
    tone: failed.length > 0 ? 'danger' : 'warn',
    sentence: `${pluralizeWithCount(red.length, 'check')} ${red.length === 1 ? 'needs' : 'need'} you: ${names.join(', ')}${more}.${restText}`,
  }
}

function observed(el: RecipeElementSummary | undefined, fallback: string): ObservedElement | null {
  if (!el) return null
  const setup = el.links.find((link) => link.to.startsWith('/'))?.to ?? fallback
  return { state: el.state, lastCheckedAt: el.lastCheckedAt, findingsCount: el.findingsCount, setupTo: setup }
}

/** The Providers card's input from the kensaurus-ops snapshot. */
function providersCheck(data: OpsReadResponse | null, errorCode: string | null, error: string | null) {
  if (!data) {
    const phase = errorCode === 'NOT_FOUND' ? 'not_set_up' : error ? 'error' : 'loading'
    return { phase, down: 0, warn: 0, critIncidents: 0, generatedAt: null } as const
  }
  const enabled = data.snapshot.providers.filter((p) => p.enabled)
  return {
    phase: 'ready',
    down: enabled.filter((p) => providerState(p) === 'down').length,
    warn: enabled.filter((p) => providerState(p) === 'warn').length,
    critIncidents: data.snapshot.incidents.filter((i) => i.severity === 'crit').length,
    generatedAt: data.snapshot.generated_at,
  } as const
}

export function ChecksPage() {
  const { has, isSuperAdmin, isOperator } = useEntitlements()
  const projectId = useActiveProjectId()
  const nav = usePageData<WorkspaceNavMetaResponse>(NAV_META_PATH, { deps: [projectId ?? ''] })
  const recipe = usePageData<RecipeResponse>(projectId ? `/v1/admin/projects/${projectId}/recipe` : null)
  const firstUserTest = usePageData<FreshEyesListData>(projectId ? `/v1/admin/projects/${projectId}/fresh-eyes` : null)
  // Providers & AI routes: operators of Mushi Mushi Cloud only (the route 403s for everyone else).
  const readsOps = isOperator && isCloudMode()
  const ops = usePageData<OpsReadResponse>(readsOps ? '/v1/admin/kensaurus/ops' : null, { scope: 'none' })

  // Never an endless "Checking…": a read with no answer after 10 s reads as "could not read",
  // with one Retry (lib/ciReadTimeout.ts). An answer that lands later still renders.
  const navWaiting = nav.data == null && nav.error == null
  const recipeWaiting = !!projectId && recipe.data == null && recipe.error == null
  const testWaiting = !!projectId && firstUserTest.data == null && firstUserTest.error == null
  const opsWaiting = !!isOperator && ops.data == null && ops.error == null
  const { timedOut, restart } = useReadTimedOut(navWaiting || recipeWaiting || testWaiting || opsWaiting)
  const retryReads = () => {
    nav.reload()
    recipe.reload()
    firstUserTest.reload()
    ops.reload()
    restart()
  }

  // No selected app: the recipe read never starts, so these cards must not stay blank.
  const recipePhase = !projectId
    ? 'no_project'
    : recipe.data
      ? 'ready'
      : recipe.error || timedOut
        ? 'error'
        : 'loading'
  const slices = nav.data ? normalizeNavSlices(nav.data.slices) : null
  const views = buildCheckCardViews({
    // A failed nav-meta read reads as Status unavailable on every slice card, never as a pass.
    navReady: nav.data != null || nav.error != null || timedOut,
    qa: slices?.qaCoverage ?? null,
    health: slices?.health ?? null,
    audit: slices?.fullstackAudit ?? null,
    inventory: slices?.inventory ?? null,
    content: slices?.contentQuality ?? null,
    lessons: slices?.lessons ?? null,
    prompts: slices?.promptLab ?? null,
    judge: slices?.judge ?? null,
    recipePhase,
    recipeElements: recipe.data
      ? Object.values(recipe.data.elements).flatMap((el) => {
          const row = observed(el, '/recipe')
          return row ? [row] : []
        })
      : [],
    design: observed(recipe.data?.elements.design, '/design'),
    ci: observed(recipe.data?.elements.ci, '/ci'),
    firstUserTest: {
      phase: !projectId ? 'no_project' : firstUserTest.data ? 'ready' : firstUserTest.error || timedOut ? 'error' : 'loading',
      runs: firstUserTest.data?.runs ?? [],
    },
    providers: isOperator ? providersCheck(ops.data, ops.errorCode, ops.error ?? (timedOut ? 'timeout' : null)) : undefined,
  })

  const cards = sortCheckCards(
    ALL_PATHS.flatMap((path) => {
      const item = NAV_BY_PATH.get(path)
      if (!item) return []
      // CI runners and AI prompts were Labs, off by default, so a builder never had their cards; they are
      // Operator pages now (ADR 0148), always in an operator's sidebar and out of a builder's.
      if (path === '/providers' && !readsOps) return []
      if ((path === '/ci' || path === '/prompt-lab') && !isOperator) return []
      return [{ path, item, view: views[path] ?? null }]
    }),
  )
  const status = checksStatus(cards)
  const counts = checkCounts(cards)
  const now = useNow(60_000)

  // Each check's count at the end of the last full read, per app: the "▲ +3" on the cards.
  const [base, setBase] = useState<{ projectId: string | null; data: CheckBaseline | null }>(() => ({ projectId, data: readBaseline(projectId) }))
  if (base.projectId !== projectId) setBase({ projectId, data: readBaseline(projectId) })
  const snapshot = baselineSnapshot(cards)
  const snapshotKey = snapshot && base.projectId === projectId ? JSON.stringify(snapshot) : null
  useEffect(() => {
    if (snapshotKey && projectId) writeBaseline(projectId, JSON.parse(snapshotKey) as CheckBaseline)
  }, [snapshotKey, projectId])

  const rowProps = (card: CheckCard): RowProps => ({
    card,
    gated: !!card.item.requiresFeature && !has(card.item.requiresFeature) && !isSuperAdmin,
    change: countChange(card.path, card.view, base.data),
    now,
  })
  const alerts = checkAlerts(cards, base.data, now)
  // What needs a look, once each: the ranked alerts, then what could not be read or is still being read.
  const byPath = new Map(cards.map((c) => [c.path, c]))
  const alerted = new Set(alerts.map((a) => a.path))
  const open: RowProps[] = [
    ...alerts.map((alert) => ({ ...rowProps(byPath.get(alert.path)!), alert })),
    ...cards.filter((c) => (!c.view || c.view.state === 'unavailable') && !alerted.has(c.path)).map(rowProps),
  ]
  const idle = IDLE_GROUPS.map((g) => ({ ...g, cards: cards.filter((c) => c.view?.state === g.state) })).filter((g) => g.cards.length > 0)
  // An old pass is above, so it is not counted as passing as well.
  const folded = cards.filter((c) => c.view && FOLDED.has(c.view.state) && !alerted.has(c.path))
  const watching = folded.filter((c) => c.view!.state === 'watching').length
  const passing = folded.length - watching
  const apps = useAppPresence()

  usePublishPageContext({
    route: '/checks',
    title: 'Health',
    summary: status.sentence,
    questions: ['Which check needs my attention first?', 'What does each check cover?'],
  })

  return (
    <div className={PAGE_CONTENT_STACK} data-testid="mushi-page-checks">
      <PageHeaderBar
        title="Health"
        icon={<IconShieldCheck />}
        description="Every automatic check on this app, failing ones first."
        helpTitle="About Health"
        helpWhatIsIt="Each row is one automatic check Mushi Mushi runs on your app or on its own triage: scheduled browser tests, app health, audits, user stories, the app blueprint, design tokens, content, a first-time user test, and how well the AI graded, learned from and prompted each fix."
        helpHowToUse={`The rows on top are what needs you: failed, findings, or a run older than ${STALE_DAYS} days, each with its ▲/▼ change since your last visit. The age chip darkens as a run gets older. Grey ○ is not set up, not run yet, or could not be read: never a pass. Passing (✓) and watching (a pulsing ●) checks fold into one line. A Pro pill means the check needs a plan upgrade.`}
      />

      {/* No app, nothing checked: the setup step leads instead of "No check needs you" (review r4). */}
      {apps === 'none' && <NoAppState purpose="run its checks" />}

      <PanelGroup data-testid="checks-panel">
        {apps !== 'none' && (
          <PagePosture
            slots={[
              {
                priority: POSTURE_PRIORITY.status,
                children: (
                  // Counts as marks; the rows below carry the names.
                  <PageStatus ariaLabel="Checks status" tone={status.tone} marked sentence={<CountMarks counts={counts} stale={alerts.filter((a) => a.stale).length} fallback="No check needs you right now." />} data-testid="checks-status" />
                ),
              },
            ]}
          />
        )}

        {timedOut && <CiNotChecked what="Some checks" onRetry={retryReads} testId="checks-not-checked" />}

        {open.length > 0 && (
          <section className="layout-section" data-testid="checks-open">
            <CheckRows label="Checks that need you, worst first" rows={open} first />
          </section>
        )}

        {idle.map((g) => (
          <section key={g.state} className="layout-section" aria-labelledby={`checks-idle-${g.state}`} data-testid="checks-idle">
            <h2 id={`checks-idle-${g.state}`} className="text-xs font-semibold text-fg-secondary">
              {g.word}{' '}
              <span className="font-normal tabular-nums" data-testid="checks-idle-count">
                {g.cards.length}
              </span>
            </h2>
            <CheckRows label={g.word} rows={g.cards.map((card) => ({ ...rowProps(card), headed: true }))} />
          </section>
        ))}

        {folded.length > 0 && (
          // Nothing else to read: the passing checks are the page, so they stand open.
          <details className="group layout-section" open={open.length === 0 && idle.length === 0} data-testid="checks-passing">
            <summary className="flex min-h-6 cursor-pointer list-none items-center gap-2 text-sm max-sm:min-h-10">
              {passing > 0 && <FoldCount mark="passed" n={passing} word="passing" />}
              {passing > 0 && watching > 0 && (
                <span className="text-fg-faint" aria-hidden="true">
                  ·
                </span>
              )}
              {watching > 0 && <FoldCount mark="running" n={watching} word="watching" />}
              <span className="ml-auto text-xs font-medium text-link group-open:hidden">Show</span>
              <span className="ml-auto hidden text-xs font-medium text-link group-open:inline">Hide</span>
            </summary>
            <CheckRows label="Passing and watching checks" rows={folded.map(rowProps)} />
          </details>
        )}
      </PanelGroup>
    </div>
  )
}

function FoldCount({ mark, n, word }: { mark: RunStatus; n: number; word: string }) {
  return (
    <>
      <StatusMark status={mark} />
      <span className="font-extrabold tabular-nums text-fg">{n}</span>
      <span className="font-semibold text-fg">{word}</span>
    </>
  )
}

interface RowProps {
  card: CheckCard
  gated: boolean
  change: { text: string; worse: boolean } | null
  now: number
  /** The check needs you: its word and its reason stand in for the plain state. */
  alert?: CheckAlert
  /** The list's heading already names the state. */
  headed?: boolean
}

/** `first`: no heading above the rows, so they start at the section's rule. */
function CheckRows({ label, rows, first = false }: { label: string; rows: readonly RowProps[]; first?: boolean }) {
  return (
    <div className={`@container panel-bleed -mb-3 ${first ? '-mt-2.5' : ''}`}>
      <ul className="list-none divide-y divide-rule-subtle p-0" aria-label={label}>
        {rows.map((row) => (
          <CheckRow key={row.card.path} {...row} />
        ))}
      </ul>
    </div>
  )
}

/** Mark, icon, name, what it covers, facts. The name and the facts keep their columns from list to list. */
const ROW =
  'relative grid min-h-11 grid-cols-[auto_auto_minmax(0,1fr)_auto] items-center gap-x-2 gap-y-0.5 px-4 py-2 hover:bg-surface-hover @2xl:grid-cols-[auto_auto_11rem_minmax(0,1fr)_auto]'
const NAME = 'rounded-sm text-sm font-semibold text-fg after:absolute after:inset-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/60'
const FACTS = 'col-start-4 row-start-1 flex shrink-0 @2xl:col-start-5 items-center justify-end gap-2 text-2xs text-fg-secondary'

/** The state's word in its mark's colour; the quiet states stay grey. */
const STATE_INK: Partial<Record<RunStatus, string>> = { failed: TONE_INK.danger, slow: TONE_INK.warn }

/** One check, the same row in every list. The whole row opens the check. */
function CheckRow({ card, gated, change, now, alert, headed = false }: RowProps) {
  const { path, item, view } = card
  const Icon = item.icon
  const status = alert ? (alert.severity === 'critical' ? 'failed' : 'slow') : view ? STATE_STATUS[view.state] : 'running'
  // A detail that is not a run time says more than the check's description ("No AI calls in 24h").
  const about = alert?.note ? (alert.stale ? alert.note : `${alert.note} · ${item.description}`) : view?.detail && !view.lastRunAt ? `${view.detail} · ${item.description}` : item.description
  const setup = view?.state === 'not_set_up' ? view.setupTo : null
  return (
    <li className={ROW} data-testid={`checks-${alert ? 'alert' : 'card'}-${path.slice(1)}`} data-state={view?.state ?? 'loading'} data-severity={alert?.severity}>
      {view ? <StatusMark status={status} /> : <Skeleton className="h-3 w-3 shrink-0 rounded-full" />}
      <Icon className="h-4 w-4 shrink-0 text-fg-secondary" />
      <Link to={path} className={NAME}>
        {item.label}
      </Link>
      {/* On a phone the line sits under the name, two lines at most; beside it from a wide list on, cut to one line. */}
      <p className="text-xs leading-snug text-fg-secondary col-span-2 col-start-3 row-start-2 line-clamp-2 @2xl:col-span-1 @2xl:col-start-4 @2xl:row-start-1 @2xl:line-clamp-1" title={about} data-testid="checks-about">
        {about}
      </p>
      <span className={FACTS}>
        {gated && item.requiresFeature && <UpgradePill flag={item.requiresFeature} />}
        <ChangeChip change={change} testId="checks-change" />
        <RunAge lastRunAt={view?.lastRunAt} now={now} />
        {!headed && (
          // App blueprint and Design system wait on a slow read (7–30 s, 2026-10-30); a blank corner read as broken.
<span className={`whitespace-nowrap font-semibold ${STATE_INK[status] ?? 'text-fg-secondary'}`} title={view?.detail ?? undefined} data-testid="checks-state">{alert?.word ?? view?.chip ?? 'Checking…'}</span>
        )}
        {setup === path && (
          <span className="font-medium text-link" aria-hidden="true">
            Set up
          </span>
        )}
        {setup && setup !== path && (
          <Link to={setup} className="relative z-10 rounded-sm font-medium text-link focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/60 before:absolute before:-inset-3" aria-label={`Set up ${item.label}`}>
            Set up
          </Link>
        )}
      </span>
    </li>
  )
}
