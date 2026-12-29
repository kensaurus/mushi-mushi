/**
 * @vitest-environment jsdom
 *
 * The Integrations grid is the page (owner, 2026-11-18): a tile per tool with
 * its state as a shape and a word, grouped; a tile opens its settings; a tile
 * not set up has a Connect button beside it; a broken one has its reason and
 * Fix in its own row.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HealthRow, PlatformResponse } from './types'

vi.mock('../../lib/usePageData', () => ({
  usePageData: () => ({ data: { deliveries: [] }, loading: false, error: null, isValidating: false, reload: vi.fn(), lastFetchedAt: null }),
}))

import { ConnectionGrid, useConnectionTiles, type ConnectionGroup } from './ConnectionGrid'
import { labelInNameProblems } from '../../lib/labelInName'
import type { GridTile, GridToolId } from './connectionGridModel'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const recent = new Date(Date.now() - 5 * 60_000).toISOString()
const platform: PlatformResponse = {
  platform: { github: { github_repo_url: 'https://github.com/acme/app', github_installation_token_ref: 'ref' } },
}
const history: HealthRow[] = [
  { id: 'g', kind: 'github', status: 'down', latency_ms: 30, message: 'HTTP 401 Bad credentials', source: 'cron', checked_at: recent },
]

const failingPager: HealthRow = { id: 'p', kind: 'pagerduty', status: 'down', latency_ms: 30, message: 'HTTP 403', source: 'cron', checked_at: recent }

const GROUPS: ConnectionGroup[] = [
  { heading: createElement('p', null, 'Your code'), tools: ['github'] },
  { heading: createElement('p', null, 'Alerts'), tools: ['slack', 'discord', 'teams'] },
  { heading: createElement('p', null, 'Fix agent'), tools: ['cursor_cloud', 'claude_code_agent'] },
  { id: 'integrations-routing', heading: createElement('p', null, 'Issue trackers'), tools: ['linear', 'jira', 'github_issues', 'pagerduty'] },
  { heading: createElement('p', null, 'Errors you already catch (optional)'), tools: ['sentry', 'langfuse'] },
]

function Harness(props: {
  history: HealthRow[]
  onOpen: (id: GridToolId) => void
  onConnect: (id: GridToolId) => void
  onCheck?: (tile: GridTile) => void
  canManage?: boolean
  checkingId?: GridToolId | null
  routing?: Array<{ integration_type: string; is_active: boolean }>
  alertEventsOn?: number | null
  platform?: PlatformResponse
  githubKnown?: boolean
  reading?: boolean
}) {
  const tiles = useConnectionTiles({
    platform: props.platform ?? platform,
    history: props.history,
    slack: { configured: false, canPost: false, channelId: null },
    linearConnected: false,
    routing: props.routing,
  })
  return createElement(ConnectionGrid, {
    tiles,
    groups: GROUPS,
    onOpen: props.onOpen,
    onConnect: props.onConnect,
    onCheck: props.onCheck,
    canManage: props.canManage,
    checkingId: props.checkingId,
    alertEventsOn: props.alertEventsOn,
    githubKnown: props.githubKnown,
    reading: props.reading,
  })
}

function render(
  history: HealthRow[],
  extra: { routing?: Array<{ integration_type: string; is_active: boolean }>; checkingId?: GridToolId | null; alertEventsOn?: number | null; canManage?: boolean; platform?: PlatformResponse; githubKnown?: boolean; reading?: boolean } = {},
) {
  const onOpen = vi.fn()
  const onConnect = vi.fn()
  const onCheck = vi.fn()
  act(() => {
    root.render(createElement(MemoryRouter, null, createElement(Harness, { history, onOpen, onConnect, onCheck, ...extra })))
  })
  return { onOpen, onConnect, onCheck }
}

describe('ConnectionGrid', () => {
  it('counts nothing while an answer is still on its way', () => {
    render(history, { reading: true })
    const picture = host.querySelector('[data-testid="integrations-ground"]')!
    expect(picture.textContent).toContain('Asking your services…')
    expect(picture.textContent).not.toMatch(/\d+ (working|not connected|not working)/)
    expect(picture.querySelectorAll('.ground-plate')).toHaveLength(0)
  })

  it('shows every tool in its group, the broken one first in the sentence, and one Fix button', () => {
    render(history)
    const tiles = host.querySelectorAll('[data-state]')
    expect(tiles).toHaveLength(12)
    expect(host.querySelectorAll('[data-testid="integrations-group"]')).toHaveLength(5)
    expect(host.querySelector('#integrations-routing')?.textContent).toContain('Issue trackers')
    // Named by its own words, then where it goes (WCAG 2.5.3; Screens run 20261212-061113-ffvp).
    const broken = host.querySelector('[data-state="attention"]')!
    expect(broken.getAttribute('aria-label')).toBeNull()
    expect(broken.textContent).toMatch(/^GitHub\s*Not working.*Open its settings\.$/)
    expect(labelInNameProblems(host)).toEqual([])
    // One broken connection: its reason is in the sentence, with no alert
    // cards saying it again (console sweep 2026-10-28).
    expect(host.querySelector('[aria-label="Connection status"]')?.textContent).toMatch(/GitHub is not working: .+/)
    const fixButtons = Array.from(host.querySelectorAll('button')).filter((b) => b.textContent === 'Fix GitHub')
    expect(fixButtons).toHaveLength(1)
    expect(host.querySelector('[data-testid="integrations-alerts"]')).toBeNull()
    // Never the old "Set it up below" pointer.
    expect(host.textContent).not.toContain('Set it up below')
    // States are status marks: broken is failed, not set up is idle.
    expect(host.querySelector('[data-testid="integration-tile-github"] [data-testid="status-mark"]')?.getAttribute('data-status')).toBe('failed')
    expect(host.querySelector('[data-testid="integration-tile-slack"] [data-status]')?.getAttribute('data-status')).toBe('idle')
    // 2026-11-19: no hollow ○ before a tool that is not set up (it read as a radio button); Connect says it.
    expect(host.querySelector('[data-testid="integration-tile-slack"] [data-testid="status-mark"]')).toBeNull()
  })

  // Owner, 2026-11-18: a connected repo nobody had checked read "Not tested
  // yet · Nothing yet" with a blue dot.
  // Round-2 review 2026-11-18: a green check beside "NOT CHECKED" claimed a pass nobody ran.
  it('a connected tool nobody has checked reads not checked with a hollow mark and a Check now beside it', () => {
    const { onCheck, onOpen } = render([])
    const tile = host.querySelector('[data-testid="integration-tile-github"]')!
    // The short word shows (the long one truncated to "CONNECTED · NOT …"); the full one is the tooltip.
    expect(tile.textContent).toContain('Not checked')
    // Named by its words (the short "Not checked"), then the full state and where it goes.
    expect(tile.querySelector('[data-state]')?.textContent).toContain('Connected · not checked yet. Open its settings.')
    expect(labelInNameProblems(tile)).toEqual([])
    expect(tile.textContent).not.toContain('Nothing yet')
    // Nothing broken, and no check ran: never "everything works". The counts stand under the picture.
    expect(host.querySelector('[data-testid="integrations-tally"]')?.textContent).toBe('Connected, not checked yet')
    expect(host.querySelector('[aria-label="Connection status"]')?.textContent).toContain('1 not checked or paused')
    expect(tile.querySelector('[data-testid="status-mark"]')?.getAttribute('data-status')).toBe('idle')
    // The tally does not draw a second dot beside the status row's own one.
    expect(host.querySelector('[data-testid="integrations-tally"] [data-tone="ok"]')).toBeNull()
    const check = host.querySelector<HTMLButtonElement>('[data-testid="integration-check-github"]')!
    expect(check.textContent).toBe('Check now')
    expect(check.closest('[data-state]')).toBeNull()
    act(() => check.click())
    expect(onCheck).toHaveBeenCalledWith(expect.objectContaining({ id: 'github', checkKind: 'github' }))
    expect(onOpen).not.toHaveBeenCalled()
    // A checked tool has no Check now.
    render(history)
    expect(host.querySelector('[data-testid="integration-check-github"]')).toBeNull()
  })

  it('shows the running mark while the check runs', () => {
    render([], { checkingId: 'github' })
    const tile = host.querySelector('[data-testid="integration-tile-github"]')!
    expect(tile.querySelector('[data-testid="status-mark"]')?.getAttribute('data-status')).toBe('running')
    expect(host.querySelector<HTMLButtonElement>('[data-testid="integration-check-github"]')!.disabled).toBe(true)
  })

  it('offers no Connect and no Fix to someone who may not manage the tools, and still opens every tool', () => {
    const { onOpen } = render(history, { canManage: false, alertEventsOn: 8 })
    expect([...host.querySelectorAll('button')].map((b) => b.textContent).filter((t) => /^(Connect|Fix)/.test(t ?? ''))).toEqual([])
    expect(host.querySelector('[data-testid="integration-tile-discord"]')?.textContent).toContain('Not connected')
    act(() => (host.querySelector('[data-state="attention"]') as HTMLButtonElement).click())
    expect(onOpen).toHaveBeenLastCalledWith('github')
  })

  it('opens the settings when a tile or Fix is pressed', () => {
    const { onOpen } = render(history)
    act(() => (host.querySelector('[data-state="attention"]') as HTMLButtonElement).click())
    expect(onOpen).toHaveBeenLastCalledWith('github')
    act(() => Array.from(host.querySelectorAll('button')).find((b) => b.textContent === 'Fix GitHub')!.click())
    expect(onOpen).toHaveBeenCalledTimes(2)
  })

  it('starts connecting a tool that is not set up with one press on it', () => {
    const { onConnect, onOpen } = render(history)
    const connect = host.querySelector<HTMLButtonElement>('[data-testid="integration-tile-slack"] button')!
    expect(connect.textContent).toMatch(/^Slack: Not connected\. Connect it\./)
    act(() => connect.click())
    expect(onConnect).toHaveBeenCalledWith('slack')
    expect(onOpen).not.toHaveBeenCalled()
    // A tile that is connected opens its settings.
    expect(host.querySelector('[data-testid="integration-tile-github"]')?.textContent).not.toContain('Connect it')
  })

  it('puts the tools not set up in a list of their own, a row each, under the connected ones', () => {
    render(history)
    const alerts = host.querySelectorAll('[data-testid="integrations-group"]')[1]
    const row = alerts.querySelector('ul[aria-label^="Not connected"]')!
    expect(row.getAttribute('aria-label')).toBe('Not connected: Slack, Discord, Teams')
    expect(row.querySelectorAll('li')).toHaveLength(3)
    expect(host.querySelector('[data-testid="integration-tile-github"]')?.closest('ul[aria-label^="Not connected"]')).toBeNull()
  })

  it('gives each broken connection its reason and Fix in its own row when more than one is not working', () => {
    const { onOpen } = render([...history, failingPager], { routing: [{ integration_type: 'pagerduty', is_active: true }] })
    // Said once: no card above repeats what the row says.
    expect(host.querySelectorAll('[data-testid^="integrations-alert-"]')).toHaveLength(0)
    expect(host.querySelector('[aria-label="Connection status"]')?.textContent).toMatch(/PagerDuty/)
    // The signs in the picture open their tool too; they are hidden from the keyboard and a screen reader, whose way is the row.
    expect(Array.from(host.querySelectorAll('[aria-label="Connection status"] button:not([aria-hidden="true"])'))).toHaveLength(0)
    const row = host.querySelector('[data-testid="integration-tile-pagerduty"]')!
    expect(row.textContent).toContain('Not working')
    act(() => row.querySelector<HTMLButtonElement>('button[aria-label="Fix PagerDuty"]')!.click())
    expect(onOpen).toHaveBeenCalledWith('pagerduty')
    expect(host.querySelector('button[aria-label="Fix GitHub"]')).not.toBeNull()
  })

  it('a check older than its limit reads as old with a hollow mark, says when it was, and can be run again', () => {
    const old = new Date(Date.now() - 21 * 86_400_000).toISOString()
    const { onCheck } = render([{ ...history[0], status: 'ok', message: null, checked_at: old }])
    const row = host.querySelector('[data-testid="integration-tile-github"]')!
    expect(row.textContent).toContain('Old check')
    expect(row.textContent).toContain('Checked 3 weeks ago')
    expect(row.querySelector('[data-testid="status-mark"]')?.getAttribute('data-status')).toBe('idle')
    act(() => host.querySelector<HTMLButtonElement>('[data-testid="integration-check-github"]')!.click())
    expect(onCheck).toHaveBeenCalledWith(expect.objectContaining({ id: 'github' }))
  })

  it('a paused tool keeps its tile, with the pause sign, and is no problem', () => {
    render([{ ...history[0], status: 'ok', message: null }, failingPager], { routing: [{ integration_type: 'pagerduty', is_active: false }] })
    const tile = host.querySelector('[data-testid="integration-tile-pagerduty"]')!
    expect(tile.querySelector('[data-testid="status-pill"]')?.textContent).toBe('Paused')
    expect(tile.querySelector('button')?.dataset.status).toBe('paused')
    expect(tile.className).not.toContain('bg-warn-muted')
    expect(host.querySelectorAll('[data-testid^="integrations-alert-"]')).toHaveLength(0)
    expect(host.querySelector('[data-testid="integrations-tally"]')?.textContent).toBe('Nothing is broken')
    expect(host.querySelector('[aria-label="Connection status"]')?.textContent).toMatch(/1 working.*1 not checked or paused/)
  })

  // Round-2 review 2026-11-18: eight alert events ON with Slack, Discord and
  // Teams all unconnected read as "1 working". The gap leads the page.
  it('leads with the missing alert channel and a Connect Slack button when events are on and no channel is connected', () => {
    const { onConnect } = render([], { alertEventsOn: 8 })
    const status = host.querySelector('[aria-label="Connection status"]')!
    expect(status.querySelector('[data-testid="integrations-channel-gap"]')?.textContent).toBe("This app has no channel for its bug alerts yet")
    expect(host.querySelector('[data-testid="integrations-tally"]')).toBeNull()
    act(() => host.querySelector<HTMLButtonElement>('[data-testid="integrations-channel-gap-connect"]')!.click())
    expect(onConnect).toHaveBeenCalledWith('slack')
  })

  it('without GitHub, Connect GitHub is the next step before an alert channel', () => {
    const { onConnect } = render([], { alertEventsOn: 8, platform: { platform: {} } })
    const status = host.querySelector('[aria-label="Connection status"]')!
    expect(status.textContent).toMatch(/Start with GitHub/)
    expect(host.querySelector('[data-testid="integrations-channel-gap-connect"]')).toBeNull()
    act(() => host.querySelector<HTMLButtonElement>('[data-testid="integrations-connect-github"]')!.click())
    expect(onConnect).toHaveBeenCalledWith('github')
    // Its state still being read, or a person who may not connect it: no such button.
    render([], { platform: { platform: {} }, githubKnown: false })
    expect(host.querySelector('[data-testid="integrations-connect-github"]')).toBeNull()
    render([], { platform: { platform: {} }, canManage: false })
    expect(host.querySelector('[data-testid="integrations-connect-github"]')).toBeNull()
  })

  it('draws the last answers of a connected tool, from the second check on', () => {
    const marks = () => host.querySelector('[data-testid="integration-tile-github"] [data-testid="answer-marks"]')
    render([{ ...history[0]!, status: 'ok' }])
    expect(marks()).toBeNull()
    render([{ ...history[0]!, status: 'ok', latency_ms: 320 }, { ...history[0]!, id: 'g2' }])
    expect(marks()?.querySelectorAll('[data-answer]')).toHaveLength(2)
    expect(marks()?.textContent).toBe('320 ms')
    expect(labelInNameProblems(host)).toEqual([])
  })

  it('has no gap while the prefs load or when every event is off', () => {
    render([], { alertEventsOn: null })
    expect(host.querySelector('[data-testid="integrations-channel-gap"]')).toBeNull()
    render([], { alertEventsOn: 0 })
    expect(host.querySelector('[data-testid="integrations-channel-gap"]')).toBeNull()
  })

  it('gives the gap its own card when a broken tool leads the status row', () => {
    render(history, { alertEventsOn: 3 })
    expect(host.querySelector('[aria-label="Connection status"]')?.textContent).toMatch(/GitHub is not working/)
    expect(host.querySelector('[data-testid="integrations-alert-alert-channel-gap"]')?.textContent).toContain("This app has no channel for its bug alerts yet")
  })
})
