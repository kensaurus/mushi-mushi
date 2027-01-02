/**
 * FILE: apps/admin/src/lib/appSignals.ts
 * PURPOSE: Rank the team's apps by what is wrong with them (2026-11-18, the
 *          Apps page's signal pass; owner: "all 10 cards say Bugs to fix, so
 *          nothing stands out"). One pure function turns each portfolio card
 *          (plus the SDK's last check-in) into the six signals the heat grid
 *          shows, a score, and the reasons behind it, worst first. The grid
 *          and the worst apps above it both read this, so they agree.
 *
 * Order: first the tier the cards already use (broken, then needs you, then
 * chores like an SDK update, then clear: `urgencyRank`), so the "Need you"
 * count still matches; inside a tier, the score. Score weights, highest
 * first (each reason's weight is its share of the score):
 *   - broken (a part failing, blueprint unreadable)         100
 *   - code checks failing      15 each, counted up to 4      ≤ 60
 *   - serious risks            10 each, up to 5              ≤ 50
 *   - open bugs                8 × log2(1 + n)               1 → 8, 12 → 30, 40 → 43
 *     of them critical or high 6 each, up to 5              ≤ 30
 *   - SDK silent over 7 days                                 10
 *   - a part to fix (CI, design, routes…)    6 each
 *   - library updates to make                                4
 *   - risks to look at          2 each, up to 5              ≤ 10
 *   - SDK quiet (1 h to 7 days)                              2
 *   - SDK behind the latest release                          2
 * Unknown is never zero: a signal that could not be read is null and adds
 * nothing, and the grid shows it as "no data".
 */

import type { PortfolioCard } from './portfolioTypes'
import type { SetupProject } from './useSetupStatus'
import { sdkFreshness, type SdkFreshness } from './heartbeat'
import { appProblems, appUrgency, openBugCount, urgencyRank } from '../components/portfolio/portfolioView'
import { UPDATES_HREF, updatesText } from './projectHome'
import { deployAge } from './deployAge'
import { checksFirst } from './homeFirst'
import { appLink } from './openApp'
import type { PageLead } from './pageContext'

/** The CI page with every check that fails on the main branch, as Home's row opens it: "3 code checks failing" must lead to those 3. */
const CI_BROKE_PATH = '/ci?broke=main#ci-broke'

const DAY_MS = 86_400_000

type AppReasonId = 'broken' | 'ci' | 'risks' | 'bugs' | 'updates' | 'silent' | 'fix' | 'watch' | 'quiet' | 'sdk'

interface AppReason {
  id: AppReasonId
  /** A few words with the number: "4 code checks failing". */
  short: string
  /** The problem without its number ("Code checks failing"), for a line beside the number. */
  title: string
  /** The page that fixes it (before appLink scopes it to the app). */
  to: string
  weight: number
}

export interface AppSignals {
  card: PortfolioCard
  /** 0 broken, 1 needs you, 2 chores, 3 clear. */
  tier: 0 | 1 | 2 | 3
  /** Bugs only; `updates` are the library updates in the same list. */
  openBugs: { value: number; atLeast: boolean }
  /** "8 library updates", or null. */
  updates: string | null
  /** null: the risk checks never ran, failed, or could not be read. */
  risks: { error: number; warn: number } | null
  /** Why `risks` is null, for the cell's title. */
  risksNote: string | null
  /** `new`: behind only by a release out this week (console review 2026-12-18 G4): said, not flagged. */
  sdk: 'behind' | 'new' | 'current' | 'unknown'
  sdkNote: string
  /** Days since the latest release shipped; null when none is recorded. */
  releaseAgeDays: number | null
  /** null: no repo, an older server, or the read failed. */
  ciFailsToday: { value: number; atLeast: boolean } | null
  /** `unknown`: this app is not in the setup list (yet), so nothing is known. */
  checkIn: { freshness: SdkFreshness | 'unknown'; at: string | null }
  score: number
  /** Worst first; empty when nothing is wrong. */
  reasons: AppReason[]
}

function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`
}

/** "12m", "5h", "9d": an age in the fewest characters (heat cells). */
export function shortAge(iso: string | null, now: number): string {
  if (!iso) return 'never'
  const t = Date.parse(iso)
  if (!Number.isFinite(t)) return 'never'
  const s = Math.max(0, (now - t) / 1000)
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))}m`
  if (s < 86_400) return `${Math.round(s / 3600)}h`
  return `${Math.floor(s / 86_400)}d`
}

function tierOf(card: PortfolioCard): AppSignals['tier'] {
  const r = urgencyRank(card)
  return r === 0 ? 0 : r <= 2 ? 1 : r <= 4 ? 2 : 3
}

/** The SDK's newest check-in per app from the setup list; an app missing from it is unknown. */
export function lastCheckIns(projects: readonly SetupProject[] | null | undefined): Map<string, string | null> {
  const out = new Map<string, string | null>()
  for (const p of projects ?? []) {
    const d = p.steps.find((s) => s.id === 'sdk_installed')?.diagnostic
    out.set(p.project_id, d?.last_sdk_seen_at ?? null)
  }
  return out
}

/**
 * The app's newest ship: the newer of its newest production deploy and its newest dated release.
 * Release age reads it (console walk r8, 2026-12-11, #10: "204d" from three seven-month-old test
 * releases while mushi-mushi deployed an hour before). 'unread' when the deploys were not read (the
 * server sent no `lastDeploy`): the release alone could be months older than the app (follow-up 6).
 */
export function lastShipOf(card: Pick<PortfolioCard, 'lastDeploy' | 'latestRelease'>): { kind: 'deploy' | 'release'; label: string | null; at: string } | null | 'unread' {
  if (card.lastDeploy === undefined) return 'unread'
  const d = card.lastDeploy ? { kind: 'deploy' as const, ...card.lastDeploy } : null
  const r = card.latestRelease?.publishedAt ? { kind: 'release' as const, label: card.latestRelease.version, at: card.latestRelease.publishedAt } : null
  if (!d || !r) return d ?? r
  return Date.parse(d.at) >= Date.parse(r.at) ? d : r
}

/** @internal Exported for tests; the page uses rankApps. One app's signals, score and reasons. */
export function appSignals(card: PortfolioCard, checkIns: ReadonlyMap<string, string | null>, now: number): AppSignals {
  const reasons: AppReason[] = []
  const urgency = appUrgency(card)
  const tier = tierOf(card)

  if (tier === 0) {
    const failing = appProblems(card).find((p) => p.state === 'error')
    reasons.push({
      id: 'broken',
      short: urgency.short,
      title: failing ? 'A part is failing' : 'Blueprint unreadable',
      to: urgency.next?.to ?? '/recipe',
      weight: 100,
    })
  }

  const ciUnread = card.unreadable.includes('ci')
  const ciFailsToday = card.ciFailsToday == null ? null : { value: card.ciFailsToday, atLeast: ciUnread }
  if (ciFailsToday && ciFailsToday.value > 0) {
    const n = ciFailsToday.value
    reasons.push({ id: 'ci', title: 'Code checks failing', short: `${n}${ciFailsToday.atLeast ? '+' : ''} code ${n === 1 ? 'check' : 'checks'} failing`, to: CI_BROKE_PATH, weight: 15 * Math.min(n, 4) })
  }

  const radarUnread = card.unreadable.includes('gate_runs') || card.unreadable.includes('findings')
  const risksNote = radarUnread
    ? 'Not every risk check could be read'
    : !card.radar.checkedAt || card.radar.status === 'never_run'
      ? 'The risk checks have not run yet'
      : card.radar.status === 'error'
        ? 'The last risk check could not finish'
        : null
  const risks = risksNote ? null : { error: card.radar.open.error, warn: card.radar.open.warn }
  if (risks && risks.error > 0) {
    reasons.push({ id: 'risks', title: 'Serious risks open', short: plural(risks.error, 'serious risk'), to: '/recipe', weight: 10 * Math.min(risks.error, 5) })
  }

  const openBugs = { value: openBugCount(card), atLeast: card.unreadable.includes('reports') }
  if (openBugs.value > 0) {
    const n = `${openBugs.value}${openBugs.atLeast ? '+' : ''}`
    const urgent = Math.min(card.urgentBugs ?? 0, openBugs.value)
    reasons.push({
      id: 'bugs',
      title: 'Open bug reports',
      short: `${n} open ${openBugs.value === 1 ? 'bug' : 'bugs'}${urgent > 0 && openBugs.value > 1 ? ` (${urgent} urgent)` : ''}`,
      to: '/reports',
      weight: 8 * Math.log2(1 + openBugs.value) + 6 * Math.min(urgent, 5),
    })
  }
  const updates = updatesText(card.libraryUpdates)
  if (updates) reasons.push({ id: 'updates', title: 'Library updates to make', short: updates, to: UPDATES_HREF, weight: 4 })

  const known = checkIns.has(card.projectId)
  const seenAt = checkIns.get(card.projectId) ?? null
  const freshness: SdkFreshness | 'unknown' = known ? sdkFreshness(seenAt, now) : 'unknown'
  if (freshness === 'cold' && seenAt) {
    const days = Math.floor((now - Date.parse(seenAt)) / DAY_MS)
    reasons.push({ id: 'silent', title: 'The app stopped checking in', short: `no check-in for ${days} days`, to: '/connect', weight: 10 })
  }

  if (tier !== 0) {
    const drift = appProblems(card).filter((p) => p.state === 'drift')
    if (drift.length > 0) {
      reasons.push({
        id: 'fix',
        // Scoped by name (round 3): "2 parts to fix" beside the grid's "Risks 8" read as one count
        // with two values. These are App blueprint parts, not risks.
        short: drift.length === 1 ? `${drift[0].label} to fix` : `${drift.length} setup items to fix`,
        title: drift.length === 1 ? `${drift[0].label} to fix` : 'Setup items to fix',
        to: urgency.level === 'fix' && urgency.next ? urgency.next.to : '/recipe',
        weight: 6 * drift.length,
      })
    }
  }

  if (risks && risks.warn > 0) {
    // "7 risks to look at" beside the grid's "Risks 9" (2 serious + 7): the total ties them (round 3).
    const watchShort = risks.error > 0 ? `${risks.warn} of ${risks.error + risks.warn} risks to look at` : plural(risks.warn, 'risk to look at', 'risks to look at')
    reasons.push({ id: 'watch', title: 'Risks to look at', short: watchShort, to: '/recipe', weight: 2 * Math.min(risks.warn, 5) })
  }
  if (freshness === 'stale' && seenAt) {
    reasons.push({ id: 'quiet', title: 'The app went quiet', short: `last check-in ${shortAge(seenAt, now)} ago`, to: '/connect', weight: 2 })
  }

  const sdkUnread = card.unreadable.includes('sdk')
  const behind = sdkUnread ? undefined : card.sdk.find((e) => e.status === 'behind' && !e.fresh)
  const fresh = sdkUnread || behind ? undefined : card.sdk.find((e) => e.status === 'behind' && e.fresh)
  const current = sdkUnread ? undefined : card.sdk.find((e) => e.status === 'current')
  const sdk: AppSignals['sdk'] = behind ? 'behind' : fresh ? 'new' : current ? 'current' : 'unknown'
  const sdkNote = sdkUnread
    ? 'The SDK versions could not be read'
    : behind
      ? `${behind.package ?? 'SDK'} ${behind.version} → ${behind.latest}`
      : fresh
        ? `${fresh.package ?? 'SDK'} ${fresh.version}; ${fresh.latest} came out this week`
        : current
        ? `${current.package ?? 'SDK'} ${current.version} (latest)`
        : (card.sdk[0]?.reason ?? 'No SDK has reported yet')
  if (behind) reasons.push({ id: 'sdk', title: 'SDK out of date', short: `SDK update to ${behind.latest} waits`, to: '/connect', weight: 2 })

  const ship = lastShipOf(card)
  // One rounding for a deploy's age on every page (lib/deployAge.ts, review r9 NEW 11).
  const releaseAgeDays = ship && ship !== 'unread' ? (deployAge(ship.at, now)?.days ?? null) : null

  // Failing checks first, as on Home and in the menu (ADR 0176); the rest by weight.
  reasons.sort((a, b) => checksFirst(a, b) || b.weight - a.weight)
  const score = reasons.reduce((n, r) => n + r.weight, 0)
  return { card, tier, openBugs, updates, risks, risksNote, sdk, sdkNote, releaseAgeDays, ciFailsToday, checkIn: { freshness, at: seenAt }, score, reasons }
}

/** Every app's signals, worst first (tier, then score, then name), or A to Z. */
export function rankApps(
  cards: readonly PortfolioCard[],
  checkIns: ReadonlyMap<string, string | null>,
  now: number,
  by: 'worst' | 'name' = 'worst',
): AppSignals[] {
  const rows = cards.map((c) => appSignals(c, checkIns, now))
  if (by === 'name') return rows.sort((a, b) => a.card.name.localeCompare(b.card.name))
  return rows.sort((a, b) => a.tier - b.tier || b.score - a.score || a.card.name.localeCompare(b.card.name))
}

/** Apps that need their owner (broken or tier "needs you"), worst first. */
export function appsNeedingYou(ranked: readonly AppSignals[]): AppSignals[] {
  return ranked.filter((r) => r.tier <= 1 && r.reasons.length > 0)
}

/** What to say when no app needs you. */
export function clearSentence(ranked: readonly AppSignals[]): string {
  // A part that could not be read may hide a reason: never "clear" over it.
  if (ranked.some((r) => r.card.unreadable.length > 0)) return 'No app needs you, in what could be read just now.'
  // Red CI is no small chore, also where nothing in the app itself waits for a person.
  const ciRed = ranked.filter((r) => r.reasons.some((x) => x.id === 'ci')).length
  if (ciRed > 0) return `No app needs you right now. ${plural(ciRed, 'app has', 'apps have')} failing code checks.`
  const chores = ranked.filter((r) => r.reasons.length > 0).length
  if (chores > 0) return `No app needs you right now. ${plural(chores, 'app has', 'apps have')} small chores, like an SDK update.`
  return ranked.length === 1 ? `${ranked[0].card.name} is clear.` : `All ${ranked.length} apps are clear.`
}

/** The highlight key of an app: its table row, its line among the worst apps and its app card share it. */
export function appKey(projectId: string): string {
  return `app:${projectId}`
}

/** The way in to an app's top problem. */
export const ACTION_LABEL: Record<AppReasonId, string> = {
  broken: 'See why',
  ci: 'See what failed',
  risks: 'Open risks',
  bugs: 'Open bugs',
  updates: 'See the updates',
  silent: 'Check the connection',
  fix: 'See what to fix',
  watch: 'Open risks',
  quiet: 'Check the connection',
  sdk: 'Update SDK',
}

/**
 * What the picture says first on All apps (ADR 0168): the worst app and what is wrong with it, or that none needs you.
 * The second only when every read answered (`complete`). `inGroup`: a group filter is on, so it counts that group's apps.
 */
export function appsLead(ranked: readonly AppSignals[], { complete = true, inGroup = false }: { complete?: boolean; inGroup?: boolean } = {}): PageLead | null {
  if (ranked.length === 0) return null
  const needing = appsNeedingYou(ranked)
  const worst = needing[0]
  // A read that failed may hide an app: no count of the rest then, and never "clear".
  const allRead = complete && !ranked.some((r) => r.card.unreadable.length > 0)
  if (!worst) {
    if (!allRead) return null
    const [headline, ...rest] = clearSentence(ranked).split(/(?<=\.) (?=\d)/)
    return { headline: headline!, ...(rest.length ? { facts: rest.join(' ') } : {}) }
  }
  const { projectId, name } = worst.card
  const here = inGroup ? ' in this group' : ''
  const [top, ...more] = worst.reasons
  // REGRESSION (newcomer test, 2026-12-27): "the worst one is first" over a picture whose deepest hole was another app's.
  const moreBugsElsewhere = ranked.some((r) => r.openBugs.value > worst.openBugs.value)
  return {
    headline: `Start with ${name}: ${top!.short}.`,
    facts: [
      more.length ? `Also ${more.slice(0, 2).map((r) => r.short).join(' and ')}.` : null,
      ranked.length === 1 || (!allRead && needing.length < ranked.length) ? null : needing.length === 1 ? `No other app${here} needs you.` : `${needing.length === ranked.length ? `All ${ranked.length}` : `${needing.length} of ${ranked.length}`} apps${here} need you.${moreBugsElsewhere ? ' Worst first counts failed checks, risks and open bugs together.' : ' The worst one is first.'}`,
    ].filter(Boolean).join(' ') || undefined,
    action: { label: ACTION_LABEL[top!.id], to: appLink(top!.to, projectId), projectId },
  }
}
