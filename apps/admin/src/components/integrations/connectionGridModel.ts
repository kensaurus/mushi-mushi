/**
 * FILE: apps/admin/src/components/integrations/connectionGridModel.ts
 * PURPOSE: The connection grid at the top of Integrations (console journeys
 *          2026-10-27): "Which tools are connected? What's broken?"
 *
 *          One tile per tool a solo builder wires up (Sentry, GitHub, Slack,
 *          Langfuse, Cursor, Linear, and Claude Code once it is set up), each
 *          with the SAME verdict its card
 *          below shows: Sentry through the shared sentryConnectionFromPageData
 *          (also read by Settings → General), Slack through the Slack card's
 *          own slackCardConnection, the rest through connectionFromProbe on
 *          the card's required fields. The page used to open on a server
 *          banner that called Sentry "needs attention" while its card said it
 *          was importing.
 */

import type { ConnectionState } from '../ui/ConnectionStatus'
import { formatRelative } from '../ui/metrics'
import { connectionFromProbe, type ConnectionView, type InboundDeliveryLike } from '../../lib/integrationConnection'
import { platformRequiredOk } from '../../lib/platformIntegrationForm'
import { sentryConnectionFromPageData } from '../../lib/useSentryConnection'
import { slackCardConnection } from './slackConnection'
import { PLATFORM_DEFS, ROUTING_PROVIDERS, type HealthRow, type Kind, type PlatformResponse } from './types'
import { GITHUB_ACCESS_LABEL, githubAccessMissingSentence, type GithubAccess } from '../../lib/githubAccess'

export type GridToolId =
  | 'sentry'
  | 'github'
  | 'slack'
  | 'discord'
  | 'teams'
  | 'langfuse'
  | 'cursor_cloud'
  | 'claude_code_agent'
  | 'linear'
  | 'jira'
  | 'github_issues'
  | 'pagerduty'

/** The kinds POST /v1/admin/health/integration/:kind can check without sending anything. */
type GridCheckKind =
  | 'github'
  | 'slack'
  | 'cursor_cloud'
  | 'claude_code_agent'
  | 'linear'
  | 'jira'
  | 'github_issues'
  | 'pagerduty'
  | 'sentry'
  | 'langfuse'

/**
 * Connected and never checked reads as a connection, not an unknown (owner,
 * 2026-11-18: the GitHub tile said "Not tested yet · Nothing yet" while its
 * drawer said "Connected: kensaurus/kensaur.us").
 */
const NEVER_CHECKED_LABEL = 'Connected · not checked yet'

export interface GridTile {
  id: GridToolId
  label: string
  /** BrandIcon brand. */
  brand: string
  /** The card below this tile summarises. */
  anchor: string
  view: ConnectionView
  /** When something last happened: an event received, or the last check. */
  lastAt: string | null
  lastLabel: 'Last event' | 'Checked' | 'Imported' | null
  /** Whether it is set up could not be read: neither connected nor missing. */
  unread?: boolean
  /** Its last checks, newest first; empty while it is not set up. */
  answers: readonly HealthRow[]
  /** Set up, and no check has ever run: the tile offers "Check now". */
  neverChecked?: boolean
  /** The read-only check this tool has; null for Discord and Teams, whose only test posts a message. */
  checkKind: GridCheckKind | null
}

export interface ConnectionGridInput {
  platform: PlatformResponse | null
  history: readonly HealthRow[]
  sentryDeliveries: InboundDeliveryLike[] | null
  sentryDeliveriesFailed?: boolean
  slack: { configured: boolean | null; canPost: boolean; channelId: string | null }
  /** Alert channels the page offers beside Slack; the sentence counts them too. */
  discordConfigured?: boolean | null
  teamsConfigured?: boolean | null
  /** The read that says which alert channels are set up failed: they are unknown, not missing. */
  channelsUnread?: boolean
  /** The same for the app's GitHub status. */
  githubUnread?: boolean
  linearConnected: boolean
  /** Saved issue-tracker routes (Jira, GitHub Issues, PagerDuty); a paused one says so and needs nobody. */
  routing?: ReadonlyArray<{ integration_type: string; is_active: boolean }>
  /**
   * The app's GitHub status from the dispatch preflight (lib/githubAccess.ts),
   * the one the GitHub card shows. Without it (still loading) the tile reads
   * the token form, which misses a GitHub App install.
   */
  github?: GithubAccess | null
  now?: number
}

/** The tools that deliver Alert events. */
const ALERT_CHANNELS: readonly GridToolId[] = ['slack', 'discord', 'teams']

/** @internal Exported for tests. */
export const NOT_READ_LABEL = 'Could not be read'

const STATE_RANK: Record<ConnectionState, number> = {
  attention: 0,
  expiring: 1,
  checking: 2,
  paused: 3,
  working: 4,
  not_connected: 5,
}

function latestProbe(history: readonly HealthRow[], kind: string): HealthRow | undefined {
  return history.find((h) => h.kind === kind)
}

/**
 * Relabel a configured tool that no check has reached yet. Only a known
 * configured tool qualifies: "checking" also means still loading (Slack
 * settings, Sentry deliveries), and that must not read as connected.
 */
function withNeverChecked(tile: TileVerdict, configured: boolean, probe: HealthRow | undefined): TileVerdict {
  const unchecked = configured && tile.view.state === 'checking' && (!probe || probe.status === 'unknown')
  if (!unchecked) return { ...tile, neverChecked: undefined }
  return { ...tile, view: { ...tile.view, label: NEVER_CHECKED_LABEL }, neverChecked: true }
}

function platformTile(input: ConnectionGridInput, kind: Kind, id: GridToolId, label: string, brand: string): TileVerdict {
  const def = PLATFORM_DEFS.find((d) => d.kind === kind)
  const config = input.platform?.platform?.[kind] ?? {}
  const configured = def ? platformRequiredOk(def, config, input.platform?.sourceByField) : false
  const probe = latestProbe(input.history, kind)
  const tile: TileVerdict = {
    id,
    label,
    brand,
    anchor: `platform-card-${kind}`,
    view: connectionFromProbe({ configured, probe, now: input.now }),
    lastAt: configured ? (probe?.checked_at ?? null) : null,
    lastLabel: configured && probe ? 'Checked' : null,
    checkKind: kind,
  }
  return withNeverChecked(tile, configured, probe)
}

/** GitHub: a linked repo the App cannot reach is amber, never "Not connected". */
function githubTile(input: ConnectionGridInput): TileVerdict {
  const fromToken = platformTile(input, 'github', 'github', 'GitHub', 'github')
  const access = input.github
  if (!access) return fromToken
  if (access.state === 'connected') {
    const probe = latestProbe(input.history, 'github')
    return withNeverChecked(
      {
        ...fromToken,
        view: connectionFromProbe({ configured: true, probe, now: input.now }),
        lastAt: probe?.checked_at ?? null,
        lastLabel: probe ? 'Checked' : null,
      },
      true,
      probe,
    )
  }
  if (access.state === 'repo_no_access') {
    return {
      ...fromToken,
      view: { state: 'attention', label: GITHUB_ACCESS_LABEL.repo_no_access, detail: githubAccessMissingSentence(access.repo) },
      lastAt: null,
      lastLabel: null,
      neverChecked: undefined,
    }
  }
  return { ...fromToken, view: { state: 'not_connected' }, lastAt: null, lastLabel: null, neverChecked: undefined }
}

/** Every tool with its verdict and its last answers. */
export function buildConnectionGrid(input: ConnectionGridInput): GridTile[] {
  return connectionTiles(input).map((tile) => {
    const unread = (input.channelsUnread && ALERT_CHANNELS.includes(tile.id)) || (input.githubUnread && tile.id === 'github')
    if (unread) {
      return { ...tile, view: { state: 'checking', label: NOT_READ_LABEL }, unread: true, neverChecked: undefined, lastAt: null, lastLabel: null, answers: [] }
    }
    return { ...tile, answers: tile.view.state === 'not_connected' ? [] : input.history.filter((h) => h.kind === (tile.checkKind ?? tile.id)) }
  })
}

type TileVerdict = Omit<GridTile, 'answers'>

function connectionTiles(input: ConnectionGridInput): TileVerdict[] {
  const sentryView =
    sentryConnectionFromPageData({
      platform: input.platform,
      history: input.history as HealthRow[],
      deliveries: input.sentryDeliveries,
      deliveriesFailed: input.sentryDeliveriesFailed,
      now: input.now,
    }) ?? { state: 'checking' as const, detail: 'Checking Sentry…' }
  const sentryConfig = input.platform?.platform?.sentry ?? {}
  const sentryDelivery = input.sentryDeliveries?.[0]?.created_at ?? null
  const sentryImport = typeof sentryConfig.sentry_auto_import_last_at === 'string' ? sentryConfig.sentry_auto_import_last_at : null
  const sentryProbe = latestProbe(input.history, 'sentry')
  const sentry: TileVerdict = {
    id: 'sentry',
    label: 'Sentry',
    brand: 'sentry',
    anchor: 'platform-card-sentry',
    view: sentryView,
    lastAt: sentryView.state === 'not_connected' ? null : (sentryDelivery ?? sentryImport ?? sentryProbe?.checked_at ?? null),
    lastLabel:
      sentryView.state === 'not_connected'
        ? null
        : sentryDelivery
          ? 'Last event'
          : sentryImport
            ? 'Imported'
            : sentryProbe
              ? 'Checked'
              : null,
    checkKind: 'sentry',
  }

  const slackProbe = latestProbe(input.history, 'slack')
  const slack: TileVerdict = withNeverChecked(
    {
      id: 'slack',
      label: 'Slack',
      brand: 'slack',
      anchor: 'integrations-slack',
      view: slackCardConnection({
        slackConfigured: input.slack.configured,
        canPost: input.slack.canPost,
        channelId: input.slack.channelId,
        probe: slackProbe,
        now: input.now,
      }),
      lastAt: input.slack.configured ? (slackProbe?.checked_at ?? null) : null,
      lastLabel: input.slack.configured && slackProbe ? 'Checked' : null,
      checkKind: 'slack',
    },
    input.slack.configured === true && input.slack.canPost,
    slackProbe,
  )

  // A builder who connects only Discord read "Nothing is connected yet"
  // (first-time user test, 2026-10-28): every alert channel is a tile.
  const webhookTile = (id: 'discord' | 'teams', label: string, brand: string, known: boolean | null | undefined): TileVerdict => {
    const configured = known === true
    const probe = latestProbe(input.history, id)
    const tile: TileVerdict = {
      id,
      label,
      brand,
      anchor: `integrations-${id}`,
      // Not read yet is not "Not connected" (as Slack, 2026-10-31).
      view: known === null ? { state: 'checking' } : connectionFromProbe({ configured, probe, now: input.now }),
      lastAt: configured ? (probe?.checked_at ?? null) : null,
      lastLabel: configured && probe ? 'Checked' : null,
      // Their only test posts a message: that stays a deliberate press in the drawer.
      checkKind: null,
    }
    return withNeverChecked(tile, configured, probe)
  }
  const discord = webhookTile('discord', 'Discord', 'discord', input.discordConfigured)
  const teams = webhookTile('teams', 'Teams', 'microsoftteams', input.teamsConfigured)

  const linearProbe = latestProbe(input.history, 'linear')
  const linearPaused = isPaused(input, 'linear')
  const linear: TileVerdict = withNeverChecked(
    {
      id: 'linear',
      label: 'Linear',
      brand: 'linear',
      anchor: 'integrations-linear',
      view: input.linearConnected && linearPaused
        ? { state: 'paused', detail: LINEAR_PAUSED }
        : connectionFromProbe({ configured: input.linearConnected, probe: linearProbe, now: input.now }),
      lastAt: input.linearConnected ? (linearProbe?.checked_at ?? null) : null,
      lastLabel: input.linearConnected && linearProbe ? 'Checked' : null,
      checkKind: 'linear',
    },
    input.linearConnected,
    linearProbe,
  )

  // Claude Code is the other fix agent. The integrations stats (and so the
  // sidebar badge) count it when it is set up, so the grid shows it then too.
  const claude = platformTile(input, 'claude_code_agent', 'claude_code_agent', 'Claude Code', 'claude')

  // Langfuse counts only when it is the user's own: Mushi's environment default
  // made a new app read "2 connected" with nothing connected (2026-10-28).
  const langfuseDef = PLATFORM_DEFS.find((d) => d.kind === 'langfuse')
  const langfuseOwn = (langfuseDef?.fields ?? []).some((f) => {
    const source = input.platform?.sourceByField?.[f.name]
    return source === 'project' || source === 'org'
  })

  // Langfuse that is only Mushi Mushi's own default reads as not connected:
  // the user's Langfuse is not (it still has a tile, so it can be set up).
  const langfuse = langfuseOwn
    ? platformTile(input, 'langfuse', 'langfuse', 'Langfuse', 'langfuse')
    : { ...platformTile(input, 'langfuse', 'langfuse', 'Langfuse', 'langfuse'), view: { state: 'not_connected' as const }, lastAt: null, lastLabel: null, neverChecked: undefined }

  // Same order as the page: what a solo builder needs first, monitoring last
  // (AGENTS.md positioning; first-time user test, 2026-10-28). The tiles are
  // the page now (owner, 2026-11-18), so every tool has one, set up or not.
  return [
    githubTile(input),
    slack,
    discord,
    teams,
    platformTile(input, 'cursor_cloud', 'cursor_cloud', 'Cursor', 'cursor'),
    claude,
    linear,
    ...ROUTING_PROVIDERS.map((p) => routingTile(input, p.type, p.healthKind, p.label)),
    sentry,
    langfuse,
  ]
}

/** The team paused this tracker: nothing is sent there. */
export const isPaused = (input: Pick<ConnectionGridInput, 'routing'>, type: string): boolean =>
  input.routing?.some((r) => r.integration_type === type && !r.is_active) ?? false

export const LINEAR_PAUSED = 'Nothing is sent to Linear.'
export const ROUTE_PAUSED = 'New reports are not forwarded here.'

/** Jira, GitHub Issues or PagerDuty, with the same verdict as its card (RoutingProviderCard). */
function routingTile(
  input: ConnectionGridInput,
  type: 'jira' | 'github' | 'pagerduty',
  healthKind: 'jira' | 'github_issues' | 'pagerduty',
  label: string,
): TileVerdict {
  const saved = input.routing?.find((r) => r.integration_type === type)
  const probe = latestProbe(input.history, healthKind)
  const view: ConnectionView =
    saved && !saved.is_active
      ? { state: 'paused', detail: ROUTE_PAUSED }
      : connectionFromProbe({ configured: Boolean(saved), probe, now: input.now })
  const tile: TileVerdict = {
    id: healthKind,
    label,
    brand: type === 'github' ? 'github' : type,
    anchor: `integrations-${healthKind}`,
    view,
    lastAt: saved ? (probe?.checked_at ?? null) : null,
    lastLabel: saved && probe ? 'Checked' : null,
    checkKind: healthKind,
  }
  return withNeverChecked(tile, Boolean(saved), probe)
}

/** Tiles whose card asks for a fix, worst first. "Not connected" and "Paused" are choices, not problems. */
export function brokenConnections(tiles: readonly GridTile[]): GridTile[] {
  return tiles
    .filter((t) => t.view.state === 'attention' || t.view.state === 'expiring')
    .sort((a, b) => STATE_RANK[a.view.state] - STATE_RANK[b.view.state])
}

/** Connected tools: checked and working, never checked yet, and paused by the team. */
export function connectionTally(tiles: readonly GridTile[]): { working: number; unchecked: number; paused: number } {
  const connected = tiles.filter((t) => t.view.state !== 'not_connected' && !t.unread)
  const unchecked = connected.filter((t) => t.view.state === 'checking').length
  const paused = connected.filter((t) => t.view.state === 'paused').length
  return { working: connected.length - unchecked - paused, unchecked, paused }
}

const named = (tiles: readonly GridTile[]) => {
  const names = tiles.map((t) => t.label)
  return names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
}

/** A tool that fails and one nobody checked for weeks are two things: the second may work. */
function brokenSentence(broken: readonly GridTile[]): string {
  const old = broken.filter((t) => t.view.stale)
  const failing = broken.filter((t) => !t.view.stale)
  const ages = new Set(old.map((t) => (t.lastAt ? formatRelative(t.lastAt) : '')))
  const when = ages.size === 1 ? [...ages][0] : ''
  return [
    failing.length > 0 && `${named(failing)} ${failing.length === 1 ? 'is' : 'are'} not working.`,
    old.length > 0 && `${named(old)} ${old.length === 1 ? 'was' : 'were'} ${when ? `last checked ${when}` : 'checked too long ago'}.`,
  ].filter(Boolean).join(' ')
}

/** The page's one status sentence. */
export function connectionGridSentence(tiles: readonly GridTile[]): { sentence: string; tone: 'ok' | 'warn' | 'neutral' } {
  const broken = brokenConnections(tiles)
  const connected = tiles.filter((t) => t.view.state !== 'not_connected')
  if (broken.length > 0) {
    return { sentence: brokenSentence(broken), tone: 'warn' }
  }
  if (connected.length === 0) {
    return { sentence: 'Nothing is connected yet. Start with GitHub so Mushi Mushi can open fix PRs.', tone: 'neutral' }
  }
  // Count each tool once: "1 connected, 1 not tested yet" was one tool, set
  // up and never tested, read as two (integrator's new-user walk, 2026-10-28).
  const { working, unchecked, paused } = connectionTally(tiles)
  const parts = [
    working > 0 && `${working} connected and working`,
    unchecked > 0 && (working > 0 ? `${unchecked} not checked yet` : `${unchecked} connected, not checked yet`),
    paused > 0 && (working + unchecked > 0 ? `${paused} paused` : `${paused} connected, paused`),
  ].filter(Boolean)
  // Only tools whose state could not be read are left: they are in no count.
  if (parts.length === 0) return { sentence: 'Some connections could not be read.', tone: 'neutral' }
  return { sentence: `${parts.join(', ')}.`, tone: working > 0 && unchecked === 0 ? 'ok' : 'neutral' }
}

/**
 * Alert events with no channel to go to: at least one event is on and Slack,
 * Discord and Teams are all not connected (round-2 review 2026-11-18: eight
 * toggles ON with nothing connected read as "1 working"). A channel still
 * loading counts as present, so the gap never flashes while settings load;
 * `eventsOn` null (prefs not loaded) is not a gap either.
 */
export function alertChannelGap(tiles: readonly GridTile[], eventsOn: number | null): boolean {
  if (eventsOn == null || eventsOn <= 0) return false
  const channels = tiles.filter((t) => ALERT_CHANNELS.includes(t.id))
  if (channels.length === 0) return false
  return channels.every((t) => t.view.state === 'not_connected')
}
