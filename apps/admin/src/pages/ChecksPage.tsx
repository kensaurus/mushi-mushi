/**
 * FILE: apps/admin/src/pages/ChecksPage.tsx
 * PURPOSE: /checks, named Health since the owner's North Star UI spec (2026-12-14, P3): the
 *          top-level row every check sits under. "is my app OK, and which check is red?" (console
 *          journeys 2026-10-27). The check that needs you most leads, with the
 *          one filled button, beside a mark for every check and how many are in
 *          each state (2026-12-25); then the other checks once as the same row,
 *          name · what it covers · age · state, worst first: failed, findings, a
 *          run too old, could not read; then the ones not set up and not run
 *          yet; then the passing and watching ones folded into one line.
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
import { PAGE_CONTENT_STACK } from '../lib/pageLayout'
import { usePublishPageContext } from '../lib/pageContext'
import { PageHeaderBar } from '../components/PageHeaderBar'
import { PanelGroup } from '../components/ui/page-layout'
import { Section } from '../components/ui'
import { useActiveProjectId } from '../components/ProjectSwitcher'
import { HEALTH_CARD_PATHS } from '../lib/navRegistry'
import { buildOperatorNav, type BuiltNavItem } from '../lib/buildNav'
import type { NavStatSlices } from '../lib/extendedNavMeta'
import { isCloudMode } from '../lib/env'
import { useEntitlements } from '../lib/useEntitlements'
import { usePageData } from '../lib/usePageData'
import { normalizeNavSlices, type WorkspaceNavMetaResponse } from '../lib/workspaceNavMetaResponse'
import type { RecipeElementSummary, RecipeResponse } from '../lib/recipeTypes'
import type { FreshEyesListData } from '../lib/freshEyes'
import { buildCheckCardViews, type CheckCardState, type ObservedElement } from '../lib/checkCardStatus'
import { baselineSnapshot, checkAlerts, countChange, readBaseline, STALE_DAYS, writeBaseline, type CheckBaseline } from '../lib/checkSignals'
import { useNow } from '../lib/useNow'
import type { OpsReadResponse } from '../lib/kensaurusOpsTypes'
import { providerState } from '../lib/providersView'
import { useReadTimedOut } from '../lib/ciReadTimeout'
import { CiNotChecked } from '../components/ci/CiNotChecked'
import { ChecksLead } from '../components/check/ChecksLead'
import { CheckRows, type CheckRowProps } from '../components/check/CheckRows'
import { checksStatus, sortCheckCards, type CheckCard } from '../lib/checkCards'

const ALL_PATHS = HEALTH_CARD_PATHS

/** The numbers the cards of `ALL_PATHS` read (lib/checkCardStatus.ts); the other cards read elsewhere. */
const CARD_SLICES: ReadonlyArray<keyof NavStatSlices> = ['contentQuality', 'dashboard', 'fullstackAudit', 'health', 'inventory', 'lessons', 'promptLab', 'qaCoverage']

/** One nav-meta read with only the check slices (judge rides on include=counts). */
const NAV_META_PATH = `/v1/admin/workspace/nav-meta?${new URLSearchParams({
  include: 'counts,inventory',
  slices: CARD_SLICES.join(','),
}).toString()}`

/** path → registry-backed nav item (label, description, icon, gate). */
const NAV_BY_PATH: ReadonlyMap<string, BuiltNavItem> = new Map(
  buildOperatorNav().flatMap((section) => section.items.map((item) => [item.path, item] as const)),
)

/** Passing and watching checks fold into one line. */
const FOLDED: ReadonlySet<CheckCardState> = new Set(['pass', 'watching'])
/** Checks that are not running yet: a list per state, named once in its heading and not on every row. */
const IDLE_GROUPS = [
  { state: 'not_set_up', word: 'Not set up', ran: null },
  { state: 'not_checked', word: 'Not run yet', ran: false },
  // Its row says when it last ran, so "Not run yet" over it was untrue (walk of 2026-12-27: "9d ago").
  { state: 'not_checked', word: 'Checked in part, or long ago', ran: true },
] as const satisfies ReadonlyArray<{ state: CheckCardState; word: string; ran: boolean | null }>

function observed(el: RecipeElementSummary | undefined, fallback: string): ObservedElement | null {
  if (!el) return null
  const setup = el.links.find((link) => link.to.startsWith('/'))?.to ?? fallback
  return { state: el.state, lastCheckedAt: el.lastCheckedAt, findingsCount: el.findingsCount, setupTo: setup, label: el.label, reason: el.reason }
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
      // Operator pages now (ADR 0148), always in an operator's sidebar and out of a builder's. Triage grading
      // is one too (App.tsx): its row led a builder to "This page is for the Mushi Mushi team" (2026-12-27).
      if (path === '/providers' && !readsOps) return []
      if ((path === '/ci' || path === '/prompt-lab' || path === '/judge') && !isOperator) return []
      return [{ path, item, view: views[path] ?? null }]
    }),
  )
  const status = checksStatus(cards)
  const now = useNow(60_000)

  // Each check's count at the end of the last full read, per app: the "▲ +3" on the cards.
  const [base, setBase] = useState<{ projectId: string | null; data: CheckBaseline | null }>(() => ({ projectId, data: readBaseline(projectId) }))
  if (base.projectId !== projectId) setBase({ projectId, data: readBaseline(projectId) })
  const snapshot = baselineSnapshot(cards)
  const snapshotKey = snapshot && base.projectId === projectId ? JSON.stringify(snapshot) : null
  useEffect(() => {
    if (snapshotKey && projectId) writeBaseline(projectId, JSON.parse(snapshotKey) as CheckBaseline)
  }, [snapshotKey, projectId])

  const rowProps = (card: CheckCard): CheckRowProps => ({
    card,
    gated: !!card.item.requiresFeature && !has(card.item.requiresFeature) && !isSuperAdmin,
    change: countChange(card.path, card.view, base.data),
    now,
  })
  const alerts = checkAlerts(cards, base.data, now)
  // What else needs a look, once each: the ranked alerts after the one that leads, then what could not be read
  // or is still being read.
  const byPath = new Map(cards.map((c) => [c.path, c]))
  const alerted = new Set(alerts.map((a) => a.path))
  const open: CheckRowProps[] = [
    ...alerts.slice(1).map((alert) => ({ ...rowProps(byPath.get(alert.path)!), alert })),
    ...cards.filter((c) => (!c.view || c.view.state === 'unavailable') && !alerted.has(c.path)).map(rowProps),
  ]
  const idle = IDLE_GROUPS.map((g) => ({ ...g, cards: cards.filter((c) => c.view?.state === g.state && (g.ran === null || Boolean(c.view.lastRunAt) === g.ran)) })).filter((g) => g.cards.length > 0)
  // An old pass is above, so it is not counted as passing as well.
  const folded = cards.filter((c) => c.view && FOLDED.has(c.view.state) && !alerted.has(c.path))
  const apps = useAppPresence()

  usePublishPageContext({
    route: '/checks',
    title: 'All checks in one list',
    summary: status.sentence,
    questions: ['Which check needs my attention first?', 'What does each check cover?'],
  })

  return (
    <div className={PAGE_CONTENT_STACK} data-testid="mushi-page-checks">
      <PageHeaderBar
        title="All checks in one list"
        description="Every automatic check on this app, failing ones first."
        helpTitle="About All checks in one list"
        helpWhatIsIt="Each row is one automatic check Mushi Mushi runs on your app or on its own triage: robot tests, app health, audits, what people can do, what it is built from, design tokens, content, a first-time user test, and how well the AI graded, learned from and prompted each fix."
        helpHowToUse={`The check that needs you most leads; the rows under it are the others: failed, findings, or a run older than ${STALE_DAYS} days, each with its ▲/▼ change since your last visit. Each mark at the top is one check: press it to open the check. An empty ring is not set up, not run yet, or could not be read: never a pass. Passing (✓) and watching (a pulsing ●) checks fold into one line. A Pro pill means the check needs a plan upgrade.`}
      />

      {/* No app, nothing checked: the setup step stands alone, without rows that say "Status unavailable". */}
      {apps === 'none' ? (
        <NoAppState purpose="run its checks" />
      ) : (
        <PanelGroup data-testid="checks-panel">
          <div data-first-section="">
            <Section title={alerts.length > 0 ? 'Needs you' : 'Every check'}>
              <ChecksLead cards={cards} alerts={alerts} tone={status.tone} sentence={status.sentence} />
            </Section>
          </div>

          {timedOut && <CiNotChecked what="Some checks" onRetry={retryReads} testId="checks-not-checked" />}

          {open.length > 0 && (
            <section className="layout-section" data-testid="checks-open">
              <CheckRows label="The other checks that need a look, worst first" rows={open} first />
            </section>
          )}

          {idle.map((g) => (
            <section key={g.word} className="layout-section" aria-labelledby={`checks-idle-${g.state}${g.ran ? '-ran' : ''}`} data-testid="checks-idle">
              <h2 id={`checks-idle-${g.state}${g.ran ? '-ran' : ''}`} className="section-title">
                {g.word}
              </h2>
              <CheckRows label={g.word} rows={g.cards.map((card) => ({ ...rowProps(card), headed: true }))} />
            </section>
          ))}

          {folded.length > 0 && (
            // Nothing else to read: the passing checks are the page, so they stand open.
            <details className="group layout-section" open={open.length === 0 && idle.length === 0} data-testid="checks-passing">
              <summary className="flex min-h-6 cursor-pointer list-none items-center gap-2 text-sm max-sm:min-h-10">
                <span className="font-semibold text-fg">Passing and watching</span>
                <span className="ml-auto text-sm font-medium text-link group-open:hidden">Show</span>
                <span className="ml-auto hidden text-sm font-medium text-link group-open:inline">Hide</span>
              </summary>
              <CheckRows label="Passing and watching checks" rows={folded.map(rowProps)} />
            </details>
          )}
        </PanelGroup>
      )}
    </div>
  )
}
