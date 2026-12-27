/**
 * FILE: apps/admin/src/pages/CreditsPage.tsx
 * PURPOSE: /credits, "Spend credits": every way Mushi can spend a key's
 *          expiring credits on finding and fixing bugs, on one page, each
 *          with a switch. Cursor: spend-down (ADR 0028) and review
 *          follow-ups (ADR 0032). Firecrawl: the live-site watch of every
 *          app (ADR 0024), with what it will use before the balance resets.
 *          Local workers: the model each `mushi work --daemon` lane runs on
 *          your own Cursor account (ADR 0048).
 *          Detailed forms stay where they were (Settings and Inventory); this
 *          page answers "is anything spending them, and on what?".
 *          Two tabs (the lead, 2026-12-18; the page was 5,070 px): when each credit ends
 *          and what it bought, then who fixes each app's bugs, who pays (owner, 2026-12-02)
 *          and every switch. A link to a section (#cursor-fix-bugs, #who-fixes) opens its tab.
 */

import { ReadOnlyLine } from '../components/ReadOnlyLine'
import { useState } from 'react'
import { Link, useLocation, useSearchParams } from 'react-router-dom'
import { PageHeaderBar } from '../components/PageHeaderBar'
import { PageLoadError } from '../components/PageLoadError'
import { Section, SegmentedControl } from '../components/ui'
import { PanelGroup } from '../components/ui/page-layout'
import { CursorLevers } from '../components/credits/CursorLevers'
import { CreditCountdowns } from '../components/credits/CreditCountdowns'
import { FirecrawlLevers, type FirecrawlBalance } from '../components/credits/FirecrawlLevers'
import { SkillRunsCard } from '../components/credits/SkillRunsCard'
import { LocalWorkerModels } from '../components/credits/LocalWorkerModels'
import { WhoFixesSection } from '../components/credits/WhoFixesSection'
import { CreditBoughtSection } from '../components/credits/CreditBoughtSection'
import { LINK_ACCENT } from '../lib/chipTone'
import { CREDIT_BOUGHT_PATH, type CreditBoughtData } from '../lib/creditBought'
import { WHO_FIXES_PATH, type WhoFixesData } from '../lib/whoFixes'
import { usePageData } from '../lib/usePageData'
import { useAgentCredits } from '../lib/agentCredits'
import { AgentCreditsOutCard } from '../components/AgentCreditsOutCard'
import { usePublishPageContext } from '../lib/pageContext'
import { PAGE_CONTENT_STACK, TOP_LINE_CLASS } from '../lib/pageLayout'
import { PagePosture, POSTURE_PRIORITY } from '../components/PagePosture'
import { useNow } from '../lib/useNow'
import { useScrollToHash } from '../lib/useScrollToHash'
import { LANES_PATH, type WorkLanesData } from '../lib/workers'
import { creditsBlocker } from '../lib/creditsView'
import type { FirecrawlPace } from '../lib/creditPlan'
import { AlertCards } from '../components/signal/AlertCards'
import { HighlightProvider } from '../components/signal/linkedHighlight'
import type { SpendDownResponse } from '../components/settings/spendDown'
import type { ReviewFollowupsResponse } from '../components/settings/reviewFollowups'

interface CreditsResponse {
  keys: Array<{
    id: string
    provider: string
    credits:
      | { kind: 'credits'; remaining: number | null; limit: number | null; periodEnd: string | null }
      | { kind: string }
  }>
}

/** The first Firecrawl key that reported a balance (the pool's first pick). */
export function firecrawlBalance(data: CreditsResponse | null | undefined): FirecrawlBalance | null {
  for (const k of data?.keys ?? []) {
    if (k.provider !== 'firecrawl' || k.credits.kind !== 'credits') continue
    const c = k.credits as { remaining: number | null; limit: number | null; periodEnd: string | null }
    return { remaining: c.remaining, limit: c.limit, periodEnd: c.periodEnd }
  }
  return null
}

type CreditsTab = 'bought' | 'pays'
const TABS: Array<{ id: CreditsTab; label: string }> = [
  { id: 'bought', label: 'Your credits' },
  { id: 'pays', label: 'Who fixes and who pays' },
]
/** The sections of the second tab that pages link to. */
const PAYS_ANCHORS: ReadonlySet<string> = new Set(['#who-fixes', '#cursor-fix-bugs', '#local-worker-models', '#improve-with-skills', '#firecrawl-live-sites'])

export function CreditsPage() {
  const location = useLocation()
  const [params, setParams] = useSearchParams()
  const tab: CreditsTab = PAYS_ANCHORS.has(location.hash) || (params.get('tab') === 'pays' && location.hash !== '#credit-bought') ? 'pays' : 'bought'
  // Picking a tab drops the section link, so the pick always wins.
  const setTab = (next: CreditsTab) => {
    const p = new URLSearchParams(params)
    if (next === 'pays') p.set('tab', 'pays')
    else p.delete('tab')
    setParams(p, { replace: true })
  }
  const now = new Date(useNow(60_000))
  const credits = usePageData<CreditsResponse>('/v1/admin/byok/credits')
  const spendDown = usePageData<SpendDownResponse>('/v1/admin/byok/spend-down')
  const bought = usePageData<CreditBoughtData>(CREDIT_BOUGHT_PATH)
  // Every app the user can open, with the keys Cursor was asked about (GET /v1/admin/who-fixes).
  const whoFixes = usePageData<WhoFixesData>(WHO_FIXES_PATH, { scope: 'enumeration' })
  // /pipeline links here (#cursor-fix-bugs, #who-fixes) when auto-fix is on but no Cursor key can dispatch.
  useScrollToHash(!!spendDown.data && (!!whoFixes.data || !!whoFixes.error))
  const followups = usePageData<ReviewFollowupsResponse | null>('/v1/admin/byok/review-followups')
  const projects = usePageData<{ projects?: Array<{ id: string; name: string }> }>('/v1/admin/projects?view=switcher')

  // Same read as the Local workers section (shared cache): the idle-credits
  // blocker leads the page in red, above the "spend-down is off" nudge.
  const lanes = usePageData<WorkLanesData>(LANES_PATH, { scope: 'enumeration' })
  const blocker = creditsBlocker(lanes.data)
  const agentCredits = useAgentCredits()
  const balance = firecrawlBalance(credits.data)
  // Firecrawl's pace, from the watches the Firecrawl section reads: a shortfall leads the status line.
  const [firecrawlPace, setFirecrawlPace] = useState<Pick<FirecrawlPace, 'perDay' | 'unused'> | null>(null)
  const cursorKeys = spendDown.data?.keys ?? []
  usePublishPageContext({
    route: '/credits',
    title: 'Spend credits',
    summary: !spendDown.data ? undefined : `${cursorKeys.filter((k) => k.enabled).length} of ${cursorKeys.length} Cursor keys switched on for fixes${balance?.remaining != null ? ` · ${balance.remaining.toLocaleString()} Firecrawl credits left` : ''}`,
    questions: ['Are my expiring credits being used?', 'What will go unused?', 'How do I turn on more ways to spend them?'],
  })

  const error = spendDown.error ?? credits.error
  return (
    <div className={PAGE_CONTENT_STACK} data-testid="mushi-page-credits">
      <div className={TOP_LINE_CLASS.page}>
      <PageHeaderBar
        strip={<SegmentedControl<CreditsTab> appearance="tabs" scrollable size="sm" value={tab} options={TABS} onChange={setTab} ariaLabel="Spend credits sections" />}
        title="Spend credits"
        description="Your credits, when they expire, and what Mushi Mushi can spend them on."
        helpTitle="About Spend credits"
        helpWhatIsIt="Cursor and Firecrawl credits that lapse at the end of a period are worth more spent. This page lists each place Mushi Mushi can spend them on your apps, with a switch for each: Cursor fixes open bugs, answers review findings and runs skills that improve an app round by round; Firecrawl checks your live sites for broken pages that become bug reports."
        helpHowToUse="Turn on what you want, top to bottom. Every fix still opens a draft pull request for you to review, inside each app's auto-fix limits. The full settings for each switch are linked from its row."
      />
      </div>
      <ReadOnlyLine />
      {/* Problems first (round-2 review): offline workers leave expiring credits idle. That
          failure leads in red; the countdowns and their amber "turn on spend-down" nudge follow. */}
      {blocker && (
        <HighlightProvider>
          <AlertCards
            label="What blocks spending"
            testIdPrefix="credits"
            emptyText={null}
            alerts={[
              {
                id: 'credits-idle',
                severity: blocker.severity,
                label: blocker.offlineLanes > 0 ? `${blocker.offlineLanes} ${blocker.offlineLanes === 1 ? 'lane' : 'lanes'} offline` : 'Credits idle',
                title: blocker.title,
                detail: <span data-testid="credits-idle">{blocker.cause}</span>,
                metric:
                  blocker.idleHours != null
                    ? { value: String(blocker.idleHours), unit: 'h idle' }
                    : { value: String(blocker.offlineLanes), unit: blocker.offlineHosts.length ? `offline on ${blocker.offlineHosts.join(', ')}` : 'lanes offline' },
                action: { label: 'Open Workers', to: '/pipeline?tab=workers' },
              },
            ]}
          />
        </HighlightProvider>
      )}
      {agentCredits.state?.out && <AgentCreditsOutCard state={agentCredits.state} />}
      {error && <PageLoadError error={error} resource="credit settings" endpoint="/v1/admin/byok/spend-down" onRetry={() => { spendDown.reload(); credits.reload() }} />}

      {/* Both tabs stay mounted: the status line reads Firecrawl's pace from the second one. */}
      <div className={tab === 'bought' ? undefined : 'hidden'} hidden={tab !== 'bought'} data-testid="credits-tab-bought" data-first-section="">
      <PanelGroup>
      {/* Are the credits used before they end: one countdown per expiring key, and the one switch that matters. */}
      <PagePosture
        slots={[
          {
            id: 'credits-countdowns',
            priority: POSTURE_PRIORITY.status,
            show: !spendDown.error,
            children: (
              <CreditCountdowns
                outOfCredits={agentCredits.state}
                firecrawlPace={firecrawlPace}
                keys={spendDown.data ? cursorKeys : null}
                balance={balance}
                canManageOrg={followups.data?.canManage === true}
                now={now}
                onChanged={() => spendDown.reload()}
              />
            ),
          },
        ]}
      />
      {/* Then what the credit bought this period, per account (owner's request, 2026-12-17). */}
      {bought.data && bought.data.accounts.length === 0 && cursorKeys.length === 0 ? null : (
        <Section title="What the credit bought" id="credit-bought">
          {bought.data ? (
            <CreditBoughtSection data={bought.data} />
          ) : bought.error ? (
            <PageLoadError error={bought.error} resource="what the credit bought" endpoint={CREDIT_BOUGHT_PATH} onRetry={() => bought.reload()} />
          ) : (
            <p className="text-xs text-fg-muted">Adding up this period…</p>
        )}
        </Section>
      )}
      </PanelGroup>
      </div>

      <div className={tab === 'pays' ? undefined : 'hidden'} hidden={tab !== 'pays'} data-testid="credits-tab-pays" data-first-section="">
      <PanelGroup>
      <Section title="Who fixes your bugs, and who pays" id="who-fixes">
        {whoFixes.data ? (
          <WhoFixesSection data={whoFixes.data} lanes={lanes.data} now={now} />
        ) : whoFixes.error ? (
          <PageLoadError error={whoFixes.error} resource="who fixes your apps" endpoint={WHO_FIXES_PATH} onRetry={() => whoFixes.reload()} />
        ) : (
          <p className="text-xs text-fg-muted">Asking Cursor about the keys your fixes use…</p>
        )}
      </Section>

      <Section title="Cursor: fix bugs" id="cursor-fix-bugs">
        {/* Until the keys are read, say so: an empty list here reads "No Cursor key yet" (2026-10-31). */}
        {spendDown.data ? (
          <CursorLevers
            spendDown={spendDown.data}
            followups={followups.data ?? null}
            now={now}
            onChanged={() => {
              spendDown.reload()
              followups.reload()
            }}
          />
        ) : spendDown.loading ? (
          <p className="text-xs text-fg-muted">Reading your Cursor keys…</p>
        ) : null}
      </Section>

      <Section title="Workers on your computer: models" id="local-worker-models">
        <LocalWorkerModels idleShownAbove={blocker != null} />
      </Section>

      <Section title="Cursor: improve your apps with skills" id="improve-with-skills">
        <SkillRunsCard projects={projects.data ? (projects.data.projects ?? []) : null} />
      </Section>

      <Section title="Firecrawl: find bugs on your live sites" id="firecrawl-live-sites">
        {credits.data || !credits.loading ? (
          <FirecrawlLevers
            balance={balance}
            projects={projects.data ? (projects.data.projects ?? []) : null}
            now={now}
            balanceShownAbove={Boolean(spendDown.data && !spendDown.error && balance?.periodEnd && balance.remaining != null)}
            onPace={setFirecrawlPace}
          />
        ) : (
          <p className="text-xs text-fg-muted">Reading your Firecrawl balance…</p>
        )}
      </Section>

      <p className="layout-section text-xs text-fg-secondary">
        Fixes these levers open: <Link className={LINK_ACCENT} to="/fixes">Fixes</Link>, and the ones the AI review already approved under{' '}
        <Link className={LINK_ACCENT} to="/fixes?status=review_merge">Approved</Link>.
      </p>
      </PanelGroup>
      </div>
    </div>
  )
}
