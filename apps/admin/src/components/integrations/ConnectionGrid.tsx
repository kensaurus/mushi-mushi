/**
 * FILE: apps/admin/src/components/integrations/ConnectionGrid.tsx
 * PURPOSE: Integrations IS this grid (owner, 2026-11-18: "the tile grid becomes
 *          the page"). One status sentence, then every tool as one row of its
 *          group, grouped the way a solo builder wires them (code, alerts, fix
 *          agent, trackers, monitoring). A row opens that tool's settings (the
 *          page's drawer) and has the tool's one next step at its right edge:
 *          Fix with the reason under the name, Check now, or Connect. With one
 *          broken tool the sentence says the reason and has the Fix. The verdicts come from connectionGridModel.ts, which reuses
 *          each card's own rules.
 *
 *          Every state is a StatusMark (colour plus glyph): ✓ checked and
 *          working, ✕ not working, ⧗ expiring, ‖ paused by the team, ◷ still loading, ○ not connected,
 *          never checked or last checked too long ago (with a "Check now" beside it). A
 *          green ✓ only means a check ran and passed (round-2 review
 *          2026-11-18: "✓ NOT CHECKED" on the GitHub tile).
 */

import type { ReactNode } from 'react'
import { BrandIcon } from '../ui/BrandIcon'
import { Btn, RelativeTime } from '../ui'
import { IntegrationsGround } from '../ground/places/IntegrationsGround'
import { AnswerMarks } from './AnswerMarks'
import type { ConnectionState } from '../ui/ConnectionStatus'
import { usePageData } from '../../lib/usePageData'
import type { InboundDeliveryLike } from '../../lib/integrationConnection'
import { sentryConfiguredFromPlatform } from '../../lib/useSentryConnection'
import { AlertCards, type SignalAlert } from '../signal/AlertCards'
import { HighlightProvider } from '../signal/linkedHighlight'
import { StatusPill, type RunStatus } from '../signal/StatusMark'
import {
  alertChannelGap,
  brokenConnections,
  buildConnectionGrid,
  connectionGridSentence,
  connectionTally,
  type ConnectionGridInput,
  type GridToolId,
  type GridTile,
} from './connectionGridModel'

const CONNECTION_STATUS: Record<ConnectionState, RunStatus> = {
  working: 'passed',
  attention: 'failed',
  expiring: 'slow',
  paused: 'paused',
  // Still loading (Slack settings, Sentry deliveries). Set up and never
  // checked is relabelled in the model and reads as connected below.
  checking: 'waiting',
  not_connected: 'idle',
}

/** A tile's status mark (also the page drawer's header). Never checked, or too long ago, is hollow ○, never ✓ or ✕. */
function tileRunStatus(tile: Pick<GridTile, 'view' | 'neverChecked' | 'unread'>): RunStatus {
  return tile.unread || tile.neverChecked || tile.view.stale ? 'idle' : CONNECTION_STATUS[tile.view.state]
}

/** A tile's state in words, for its row and the drawer's header. */
function tileWord(tile: Pick<GridTile, 'view'>): string {
  return tile.view.label ?? (tile.view.stale ? 'Old check' : CONNECTION_WORD[tile.view.state])
}

/** A connection state in words. */
const CONNECTION_WORD: Record<ConnectionState, string> = {
  working: 'Working',
  // Not "Needs you": that name is the bugs count on Home and Fixes (live walk 2026-12-01, U1).
  attention: 'Not working',
  expiring: 'Expiring',
  paused: 'Paused',
  checking: 'Checking',
  not_connected: 'Not connected',
}

/** A row's one next step, at its right edge. */
const STEP =
  'tap phone:mr-4 inline-flex h-7 max-sm:h-10 shrink-0 items-center justify-center rounded-sm border border-edge bg-surface-raised px-2.5 text-xs font-medium text-fg ' +
  'hover:border-accent hover:text-accent disabled:opacity-60 ' +
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand'

/** Every row: its words open the settings, its step stands beside them. */
const ROW = 'flex min-w-0 items-center'
const ROW_WORDS =
  'min-h-10 max-sm:min-h-12 min-w-0 flex-1 phone:px-4 py-1.5 text-left text-fg hover:bg-surface-hover ' +
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand'

/** Along the wire: where bugs come from, the code, who fixes, who is told. */
const ON_THE_WIRE: readonly GridToolId[] = ['sentry', 'langfuse', 'github', 'cursor_cloud', 'claude_code_agent', 'linear', 'jira', 'github_issues', 'pagerduty', 'slack', 'discord', 'teams']

/** One group of tiles. */
export interface ConnectionGroup {
  /** Anchor id on the group, for links that point at a whole section. */
  id?: string
  /** The group's heading (a PanelSectionLabel). */
  heading: ReactNode
  /** One plain line under the heading. */
  lede?: ReactNode
  tools: readonly GridToolId[]
}

/** The tiles for the page, with the Sentry deliveries the Sentry card also reads (cached). */
export function useConnectionTiles(props: Omit<ConnectionGridInput, 'sentryDeliveries' | 'sentryDeliveriesFailed'>): GridTile[] {
  const sentryConfigured = sentryConfiguredFromPlatform(props.platform)
  const deliveries = usePageData<{ deliveries?: InboundDeliveryLike[] }>(
    sentryConfigured ? '/v1/admin/integrations/inbound-deliveries?source=sentry' : null,
  )
  return buildConnectionGrid({
    ...props,
    sentryDeliveries: sentryConfigured ? (deliveries.data?.deliveries ?? null) : [],
    sentryDeliveriesFailed: Boolean(deliveries.error),
  })
}

export function ConnectionGrid({
  tiles,
  groups,
  onOpen,
  onConnect,
  canManage = true,
  onCheck,
  checkingId = null,
  alertEventsOn = null,
  githubKnown = true,
  reading = false,
}: {
  tiles: readonly GridTile[]
  groups: readonly ConnectionGroup[]
  /** Open the tool's settings. */
  onOpen: (id: GridToolId) => void
  /** Start setting the tool up (opens its settings ready to fill in). */
  onConnect: (id: GridToolId) => void
  /** False for members and viewers: every tool still opens, no Connect and no Fix. */
  canManage?: boolean
  /** Run the tool's read-only check (a connected tool nobody has checked yet). */
  onCheck?: (tile: GridTile) => void
  /** The tool whose check is running now. */
  checkingId?: GridToolId | null
  /** Alert events switched on (null while the prefs load). With no channel connected they go nowhere. */
  alertEventsOn?: number | null
  /** False while the app's GitHub status is still being read: no "Connect GitHub" before the answer. */
  githubKnown?: boolean
  /** An answer about which tools are set up is still on its way: nothing is counted before it. */
  reading?: boolean
}) {
  const broken = brokenConnections(tiles)
  const { sentence } = connectionGridSentence(tiles)
  const first = broken[0]
  // One broken connection: its reason and its Fix go in the sentence. With more, each
  // row says its own, so the sentence only names them.
  const only = broken.length === 1 ? first : null
  const checkOnly = Boolean(only && canCheckNow(only, onCheck))
  const tally = connectionTally(tiles)
  // GitHub is the one tool the product needs, so without it that is the next step, before a channel.
  const noGithub = githubKnown && broken.length === 0 && tiles.some((t) => t.id === 'github' && t.view.state === 'not_connected')
  const gap = alertChannelGap(tiles, alertEventsOn)
  // The switches below draw OFF while no channel exists (2026-11-19), so "8 alert
  // events go nowhere" above eight OFF switches read as a contradiction
  // (2026-11-24). Say what is missing; the saved count stays as the metric.
  // This app's own channel: the team Slack bot in Settings may be on at the same time, and never
  // sends these (2026-12-29: "No alert channel" beside "On for every app").
  const gapText = "This app has no channel for its bug alerts yet"
  const showTally = broken.length === 0 && !gap && !noGithub && tally.working + tally.unchecked + tally.paused > 0
  // Nothing broken: one short sentence. How many of each stands on the soil under the picture.
  const lead: ReactNode =
    only?.view.stale ? (
      `${only.label} was checked too long ago. ${only.view.detail ?? ''}`
    ) : only?.view.detail ? (
      `${only.label} is not working: ${only.view.detail}`
    ) : noGithub && tally.working + tally.unchecked + tally.paused > 0 ? (
      'GitHub is not connected, so fixes cannot arrive as pull requests.'
    ) : broken.length === 0 && gap && !noGithub ? (
      <span data-testid="integrations-channel-gap">{gapText}</span>
    ) : showTally ? (
      <span data-testid="integrations-tally">{tiles.some((t) => t.unread) ? 'Some connections could not be read' : tally.unchecked + tally.paused === 0 ? 'Everything you connected works' : tally.working === 0 ? 'Connected, not checked yet' : tally.unchecked > 0 ? `${tally.working} work, ${tally.unchecked} not checked yet` : 'Nothing is broken'}</span>
    ) : (
      sentence
    )
  const gapAlert: SignalAlert = {
    id: 'alert-channel-gap',
    severity: 'serious',
    label: 'No channel',
    title: gapText,
    detail: 'Slack, Discord and Teams are all not connected for this app. One channel is enough. The team Slack bot in Settings does not send these.',
    metric: { value: String(alertEventsOn ?? 0), unit: alertEventsOn === 1 ? 'event waiting' : 'events waiting' },
    ...(canManage ? { action: { label: 'Connect Slack', onClick: () => onConnect('slack') } } : {}),
  }
  // A broken tool leads the status row, so the gap gets a card of its own.
  const alerts: SignalAlert[] = gap && broken.length > 0 ? [gapAlert] : []
  const byId = new Map(tiles.map((t) => [t.id, t]))

  return (
    <section aria-label="Connections" className="flex min-w-0 flex-col gap-[var(--page-gap,1rem)]" data-testid="integrations-connection-grid">
      <IntegrationsGround
        tiles={tiles}
        order={ON_THE_WIRE}
        ready={!reading}
        title={reading ? 'Asking your services…' : lead}
        onOpen={onOpen}
        action={
          reading ? null : only && (canManage || checkOnly) ? (
            <Btn
              kind={checkOnly ? 'run' : 'open'}
              glyph={checkOnly ? 'refresh' : undefined}
              size="sm"
              variant="primary"
              disabled={checkOnly && checkingId === only.id}
              onClick={() => (checkOnly ? onCheck!(only) : onOpen(only.id))}
            >
              {checkOnly ? 'Check' : 'Fix'} {only.label}
            </Btn>
          ) : canManage && (noGithub || (broken.length === 0 && gap)) ? (
            // GitHub opens its settings; Slack is asked for its consent there.
            <Btn
              external={!noGithub}
              kind={noGithub ? 'open' : 'send'}
              glyph={noGithub ? undefined : 'link'}
              size="sm"
              variant="primary"
              onClick={() => onConnect(noGithub ? 'github' : 'slack')}
              data-testid={noGithub ? 'integrations-connect-github' : 'integrations-channel-gap-connect'}
            >
              {noGithub ? 'Connect GitHub' : 'Connect Slack'}
            </Btn>
          ) : null
        }
      />
      {alerts.length > 0 && (
        <HighlightProvider>
          <AlertCards alerts={alerts} emptyText={null} label="Connections that need you" testIdPrefix="integrations" />
        </HighlightProvider>
      )}
      {/* Groups sit on one grid, so every heading starts on a shared column line
          (a wrapping flex row left ERRORS at a different x than FIX AGENT). */}
      <div className="grid grid-cols-1 gap-[var(--page-gap,1rem)] sm:grid-cols-2 xl:grid-cols-3">
        {groups.map((g, gi) => {
          const groupTiles = g.tools.map((id) => byId.get(id)).filter((t): t is GridTile => Boolean(t))
          if (groupTiles.length === 0) return null
          // The connected tools first, then the ones not set up; one row each, to the panel's edges.
          const live = groupTiles.filter((t) => t.view.state !== 'not_connected')
          const off = groupTiles.filter((t) => t.view.state === 'not_connected')
          return (
            <div
              key={gi}
              id={g.id}
              className="connection-group flex min-w-0 max-w-full flex-col scroll-mt-chrome phone:max-w-none"
              data-testid="integrations-group"
            >
              {g.heading}
              {/* A <div>: a lede can be a note that opens, which no <p> may hold. */}
              {g.lede ? <div className="-mt-1 mb-2 w-0 min-w-full text-xs leading-snug text-fg-secondary">{g.lede}</div> : null}
              <div className="panel-bleed -mb-3 divide-y divide-rule-subtle border-t border-rule-subtle">
                {live.length > 0 && (
                  <ul className="divide-y divide-rule-subtle">
                    {live.map((tile) => (
                      <ConnectionTile
                        key={tile.id}
                        tile={tile}
                        onOpen={onOpen}
                        canManage={canManage}
                        onCheck={onCheck}
                        checkRunning={checkingId === tile.id}
                        // The status row says it, with its button.
                        said={only?.id === tile.id}
                      />
                    ))}
                  </ul>
                )}
                {off.length > 0 && (
                  <ul className="flex flex-wrap gap-2 py-3 phone:px-4" aria-label={`Not connected: ${off.map((t) => t.label).join(', ')}`}>
                    {off.map((tile) => (
                      <OffTile key={tile.id} tile={tile} onOpen={onOpen} onConnect={canManage ? onConnect : undefined} />
                    ))}
                  </ul>
                )}
              </div>
            </div>
          )
        })}
      </div>
    </section>
  )
}

/** It has a read-only check, and no check that still counts. */
const canCheckNow = (tile: GridTile, onCheck: unknown): boolean => Boolean((tile.neverChecked || tile.view.stale) && tile.checkKind && onCheck)

/** A tool that is not set up: its logo, its name and Connect. */
function OffTile({
  tile,
  onOpen,
  onConnect,
}: {
  tile: GridTile
  onOpen: (id: GridToolId) => void
  onConnect?: (id: GridToolId) => void
}) {
  const word = tileWord(tile)
  return (
    <li data-testid={`integration-tile-${tile.id}`}>
      <button
        type="button"
        onClick={() => (onConnect ? onConnect(tile.id) : onOpen(tile.id))}
        data-state={tile.view.state}
        data-status="idle"
        title={word}
        className="empty-plug"
      >
        <BrandIcon brand={tile.brand} size={20} decorative />
        <span className="truncate">{tile.label}</span>
        {/* Named by the word on it first (WCAG 2.5.3), then what a dashed frame says to the eye. */}
        <span className="sr-only">: {word}. {onConnect ? 'Connect it.' : 'Open its settings.'}</span>
        {onConnect ? <span aria-hidden="true" className="empty-plug-add">+</span> : null}
      </button>
    </li>
  )
}

function ConnectionTile({
  tile,
  onOpen,
  canManage,
  onCheck,
  checkRunning,
  said,
}: {
  tile: GridTile
  onOpen: (id: GridToolId) => void
  canManage: boolean
  onCheck?: (tile: GridTile) => void
  checkRunning: boolean
  /** The page's status row has this tool's reason and its button. */
  said: boolean
}) {
  const state = tile.view.state
  const status: RunStatus = checkRunning ? 'running' : tileRunStatus(tile)
  const fullWord = checkRunning ? 'Checking now…' : tileWord(tile)
  // "Connected · not checked yet" truncated to "CONNECTED · NOT …": the tile
  // shows the short word, the full one is its tooltip.
  const word = !checkRunning && tile.neverChecked ? 'Not checked' : fullWord
  const canCheck = canCheckNow(tile, onCheck)
  const title = tile.view.detail ?? (word !== fullWord ? fullWord : undefined)
  const fine = status === 'passed' && tile.answers.length > 1
  const needsYou = !tile.view.stale && (state === 'attention' || state === 'expiring')
  const reason = needsYou && !said && !checkRunning ? tile.view.detail : undefined
  // Wraps instead of truncating: a 160px tile cut "Last import 14 minutes ago" to
  // "Last import …" and hid the one fact the line is for (2026-11-24).
  const when = tile.lastAt && tile.lastLabel && state !== 'not_connected' && !reason ? <>{tile.lastLabel} <RelativeTime value={tile.lastAt} /></> : null
  // Beside the state, or under the name where a button takes the row's end.
  const whenText = when ? <span className={`text-2xs text-fg-faint ${canCheck ? 'block pl-9' : 'ml-auto'}`}>{when}</span> : null
  return (
    // The open target and its step are siblings: a button never sits inside a button.
    <li className={`${ROW} ${needsYou ? 'bg-warn-muted' : ''}`} data-testid={`integration-tile-${tile.id}`}>
      <button
        type="button"
        onClick={() => onOpen(tile.id)}
        // Named by its own words (name, state, last check) then where it goes: an aria-label of
        // "GitHub: Working. Open its settings." did not hold "Checked 31 minutes ago", and axe ran
        // the blocks together ("GitHubWorkingChecked"); the spaces below keep them apart (WCAG
        // 2.5.3; Screens run 20261212-061113-ffvp).
        data-state={state}
        data-status={status}
        title={fine ? undefined : title}
        className={ROW_WORDS}
      >
        <span className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5">
          <span className="flex min-w-0 items-center gap-2">
            <BrandIcon brand={tile.brand} size={28} decorative />
            <span className="min-w-0 truncate text-base font-semibold">{tile.label}</span>
          </span>{' '}
          {/* The state is one pill (mark + word), not a mark plus a separate uppercase caption. */}
          {fine ? (
            // Its last answers are the state: green columns up to now. The words stay for who cannot see them.
            <><span className="ml-auto" title={title}><AnswerMarks rows={tile.answers} time /></span><span className="sr-only">{word}. {when}</span></>
          ) : (
            <><span className="flex min-w-0"><StatusPill status={status} label={word} className="max-w-full truncate" /></span>{' '}{canCheck ? null : whenText}</>
          )}
        </span>
        {reason ? <span className="block pl-9 text-sm leading-snug text-fg-secondary">{reason}</span> : null}
        {canCheck ? whenText : null}
        {/* How it answered the last checks. One check is only its state again. */}
        {!fine && tile.answers.length > 1 ? <span className="mt-0.5 block pl-9"><AnswerMarks rows={tile.answers} time /></span> : null}
        {/* After the words on screen: the full state when the pill shows the short one, and where it goes. */}
        <span className="sr-only"> {word !== fullWord ? `${fullWord}. ` : ''}Open its settings.</span>
      </button>
      {canCheck ? (
        <button
          type="button"
          className={STEP}
          onClick={() => onCheck!(tile)}
          disabled={checkRunning}
          // Starts with its words ("Check now"): "Check GitHub now" split them (WCAG 2.5.3).
          aria-label={`${checkRunning ? 'Checking…' : 'Check now'}: ${tile.label}`}
          data-testid={`integration-check-${tile.id}`}
        >
          {checkRunning ? 'Checking…' : 'Check now'}
        </button>
      ) : needsYou && !said && canManage ? (
        <button type="button" className={STEP} onClick={() => onOpen(tile.id)} aria-label={`Fix ${tile.label}`}>
          Fix
        </button>
      ) : null}
    </li>
  )
}
