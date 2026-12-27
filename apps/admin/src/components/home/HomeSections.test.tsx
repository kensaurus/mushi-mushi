/**
 * @vitest-environment jsdom
 */

/**
 * The per-app Home sections (components/home/*). Each one:
 *   - shows its numbers with a link to where they came from;
 *   - says "could not read" when its read failed and how to connect when it
 *     is not connected, never an empty box or an uncounted 0;
 *   - keeps the owner's actions to one button per line.
 */

import { act, createElement, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({ fetch: vi.fn() }))
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }))
vi.mock('../../lib/supabase', () => ({ apiFetch: api.fetch }))
vi.mock('../../lib/toast', () => ({ useToast: () => toast }))

import { HealthStrip, healthAtLabel, showHealthDetail } from './HealthStrip'
import { NeedsYouCard } from './NeedsYouCard'
import { ReleaseCard, releaseIsEmpty, releaseStuckLine } from './ReleaseCard'
import { SitemapCard } from './SitemapCard'
import { WeekCard } from './WeekCard'
import { ActivityCard } from './ActivityCard'
import { AccessCard, sdkChip } from './AccessCard'
import { AppCard } from './AppCard'
import { HowThisWorks } from './HowThisWorks'
import type { FixFirstItem, HealthSignal, HomeAccess, HomeApp, HomeRelease, HomeSection, HomeSitemap, NeedsYouItem, WeekRow } from '../../lib/projectHome'
import { comprehensionProblems } from '../../lib/comprehension'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

/**
 * The server's own sentences (ADR 0131 N4): a fixture typed by hand never carried the CI-red
 * state, so the guard never saw Needs you and Health say the same thing (yen-yen, 2026-12-08).
 * Loaded at run time: a static import from outside src/ breaks the admin typecheck (rootDir).
 */
interface ServerHome {
  ciSignal: (input: { repo: string | null; branch: string | null; jobs: unknown[] }) => HealthSignal
  buildNeedsYou: (input: { projectId: string; health: HealthSignal[]; criticalWaiting: null; pipeline: null; sdk: null }) => NeedsYouItem[]
}
const serverHome = async () =>
  (await import(/* @vite-ignore */ pathToFileURL(resolve(__dirname, '../../../../../packages/server/supabase/functions/_shared/project-home.ts')).href)) as ServerHome

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const P = '11111111-1111-4111-8111-111111111111'
const ok = <T,>(data: T): HomeSection<T> => ({ status: 'ok', data, connect: null, error: null })
const failed = <T,>(error: string): HomeSection<T> => ({ status: 'error', data: null, connect: null, error })
const notConnected = <T,>(label: string, to: string): HomeSection<T> => ({ status: 'not_connected', data: null, connect: { label, to }, error: null })

let container: HTMLDivElement
let root: Root
beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  api.fetch.mockReset()
  toast.success.mockReset()
  toast.error.mockReset()
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

async function render(el: ReactElement) {
  await act(async () => {
    root.render(createElement(MemoryRouter, null, el))
  })
}
const text = () => container.textContent ?? ''
const hrefs = () => Array.from(container.querySelectorAll('a')).map((a) => a.getAttribute('href'))
const byTestId = (id: string) => container.querySelector(`[data-testid="${id}"]`)

const signal = (over: Partial<HealthSignal>): HealthSignal => ({
  id: 'site',
  label: 'Site up',
  status: 'ok',
  light: 'good',
  headline: 'Up',
  detail: null,
  at: null,
  href: '/inventory?tab=discovery',
  connect: null,
  ...over,
})

describe('HealthStrip', () => {
  it('shows each light with a word, its headline and a link to its source', async () => {
    await render(
      createElement(HealthStrip, {
        section: ok([
          signal({ id: 'site', light: 'bad', headline: '2 pages broken' }),
          signal({ id: 'errors', label: 'Errors today', light: 'good', headline: '3 new', href: '/reports?days=1' }),
          signal({ id: 'sdk', label: 'SDK sending', status: 'not_connected', light: 'off', headline: 'Never checked in', href: '/connect', connect: { label: 'Set up the SDK', to: '/connect' } }),
          signal({ id: 'ci', label: 'CI on main', status: 'error', light: 'off', headline: 'Could not read', href: '/ci' }),
        ]),
      }),
    )
    // The state is the value's mark (named for screen readers), not a second
    // word pill beside it (round-2 sweep 2026-11-18: "Good" + "Passing").
    expect(byTestId('home-health-site')!.querySelector('svg[aria-label="Problem"]')).toBeTruthy()
    expect(byTestId('home-health-site')!.textContent).toContain('2 pages broken')
    expect(byTestId('home-health-site')!.textContent).not.toContain('Problem')
    // An incoming bug is information, never a green "Good" (round-2 sweep).
    expect(byTestId('home-health-errors')!.querySelector('svg[data-tone="info"]')).toBeTruthy()
    expect(byTestId('home-health-errors')!.textContent).not.toContain('Good')
    // Plain words over the server's "Set up the SDK" (audit 2026-11-11).
    expect(byTestId('home-health-sdk')!.textContent).toContain('Add the report button')
    expect(byTestId('home-health-ci')!.querySelector('svg[aria-label="Unknown"]')).toBeTruthy()
    expect(hrefs()).toEqual(expect.arrayContaining(['/inventory?tab=discovery', '/reports?days=1', '/connect', '/ci']))
  })

  // Fresh-eyes sweep 2026-11-18: "Passing / 4 checks green on the latest commit" said one state twice.
  it('keeps the detail sentence only for a light that shows a problem, with a shape for every light', async () => {
    expect(showHealthDetail({ light: 'good', detail: '4 checks green on the latest commit.' })).toBe(false)
    expect(showHealthDetail({ light: 'off', detail: 'Mushi is not checking your live site yet.' })).toBe(false)
    // Grey, and its reason stood only in the tooltip (walk of 2026-12-27).
    expect(showHealthDetail({ light: 'off', headline: 'Last check did not run', detail: 'The Firecrawl key was refused.' })).toBe(true)
    expect(showHealthDetail({ light: 'bad', detail: '2 pages return 500.' })).toBe(true)
    await render(createElement(HealthStrip, { section: ok([signal({ id: 'ci', light: 'good', headline: 'Passing', detail: '4 checks green on the latest commit.' }), signal({ id: 'site', light: 'bad', headline: '2 pages broken', detail: '2 pages return 500.' })]) }))
    expect(byTestId('home-health-ci')!.textContent).not.toContain('4 checks green')
    expect(byTestId('home-health-ci')!.querySelector('a[title="4 checks green on the latest commit."]')).toBeTruthy()
    expect(byTestId('home-health-site')!.textContent).toContain('2 pages return 500.')
    expect(byTestId('home-health-site')!.querySelector('svg[data-tone="danger"]')).toBeTruthy()
    expect(byTestId('home-health-ci')!.querySelector('svg[data-tone="ok"]')).toBeTruthy()
  })

  it('says it could not read when the section failed', async () => {
    await render(createElement(HealthStrip, { section: failed<HealthSignal[]>('timeout') }))
    expect(container.querySelector('[role="alert"]')!.textContent).toContain("Could not read the app's health")
  })
})

const need = (id: string, impact: number): NeedsYouItem => ({ id, impact, text: `Thing ${id}.`, action: { label: 'Open', to: `/${id}` } })

describe('HealthStrip layout and times', () => {
  // ADR 0147: the lights are equal cells of one line; they wrap on a narrow screen.
  it('renders five lights as five cells of one line, each with its label and value', async () => {
    const ids = ['site', 'errors', 'sdk', 'ci', 'setup'] as const
    await render(createElement(HealthStrip, { section: ok(ids.map((id) => signal({ id }))) }))
    const table = container.querySelector('[data-testid="home-health"] ul')!
    const items = Array.from(table.children)
    expect(items).toHaveLength(5)
    expect(table.className).toContain('auto-fit')
    for (const id of ids) expect(byTestId(`home-health-${id}`)!.querySelector('a[data-tone]')).toBeTruthy()
  })

  it('says what the time is: the site light reads "Checked <when>", not a bare time', async () => {
    const at = new Date(Date.now() - 26 * 3600 * 1000).toISOString()
    await render(createElement(HealthStrip, { section: ok([signal({ id: 'site', at })]) }))
    expect(byTestId('home-health-site')?.textContent).toMatch(/Checked (yesterday|1 day ago)/)
    expect(healthAtLabel('ci')).toBe('Last run')
    expect(healthAtLabel('unknown')).toBe('Updated')
    // r4 P2-12: a check that did not run was only tried.
    expect(healthAtLabel('site', 'Last check did not run')).toBe('Last tried')
  })
})

// ADR 0131 N4 / ADR 0118: with CI red on main, Home said "3 checks failed: …" in Needs you and
// again on the Health row, and named two of the three checks. Both lines here come from the
// server's own functions, rendered together as Home renders them.
describe('Home with CI failing on main', () => {
  it('names every failing check once, and reads', async () => {
    const { ciSignal, buildNeedsYou } = await serverHome()
    const names = ['Filesystem CVE scan', 'Supabase security advisors (remote)', 'Unit tests']
    const ci = ciSignal({
      repo: 'o/r',
      branch: 'main',
      jobs: names.map((job_name) => ({ run_id: 1, run_attempt: 1, job_name, status: 'completed', conclusion: 'failure', infra: false, gh_created_at: '2026-12-08T00:00:00Z', completed_at: '2026-12-08T00:05:00Z' })),
    })
    const needs = buildNeedsYou({ projectId: P, health: [ci], criticalWaiting: null, pipeline: null, sdk: null })
    await render(createElement('div', null, createElement(NeedsYouCard, { section: ok(needs) }), createElement(HealthStrip, { section: ok([ci]) })))
    expect(text()).toContain('CI on your main branch is failing.')
    for (const n of names) expect(text().split(n).length - 1, n).toBe(1)
    expect(comprehensionProblems(container)).toEqual([])
  })
})

describe('NeedsYouCard', () => {
  it('says what changed since you last looked, from the count this browser saw (live walk 2026-12-01: 36, 35, 23)', async () => {
    window.localStorage.setItem('mushi:active_project_id', P)
    window.localStorage.setItem(`mushi:needs-you-seen:${P}`, '33')
    const fixes: NeedsYouItem = { ...need('fixes_need_you', 75), count: 36 }
    await render(createElement(NeedsYouCard, { section: ok([fixes]) }))
    expect(byTestId('home-needs-you-since')?.textContent).toBe('+3 since you last looked')
    expect(window.localStorage.getItem(`mushi:needs-you-seen:${P}`)).toBe('36')
    window.localStorage.removeItem(`mushi:needs-you-seen:${P}`)
    window.localStorage.removeItem('mushi:active_project_id')
  })

  it('a failed Fixes read is an unknown count, never "36 fewer since you last looked"', async () => {
    window.localStorage.setItem('mushi:active_project_id', P)
    window.localStorage.setItem(`mushi:needs-you-seen:${P}`, '36')
    await render(createElement(NeedsYouCard, { section: ok([need('a', 90)]), partial: ['fixes'] }))
    expect(byTestId('home-needs-you-since')).toBeNull()
    // The stored count is left alone for the next visit.
    expect(window.localStorage.getItem(`mushi:needs-you-seen:${P}`)).toBe('36')
    window.localStorage.removeItem(`mushi:needs-you-seen:${P}`)
    window.localStorage.removeItem('mushi:active_project_id')
  })

  it("writes when a key ends in the reader's time zone, before and after the moment", async () => {
    vi.stubEnv('TZ', 'Asia/Tokyo')
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-29T00:00:00Z') })
    try {
      const row = { ...need('provider_key_ending:k1', 66), text: 'The Supabase key of glot.it ends soon.' }
      await render(createElement(NeedsYouCard, { section: ok([{ ...row, endsAt: '2027-01-03T18:38:00Z' }]) }))
      expect(text()).toContain('The Supabase key of glot.it ends soon.')
      expect(text()).toContain('Ends 4 Jan 2027 03:38, your time.')
      await render(createElement(NeedsYouCard, { section: ok([{ ...row, endsAt: '2026-12-28T18:00:00Z' }]) }))
      expect(text()).toContain('Ended 29 Dec 03:00, your time.')
    } finally {
      vi.useRealTimers()
      vi.unstubAllEnvs()
    }
  })

  it('opens its items for the app Home shows, leaving a stored All apps (journey walk 2026-11-28)', async () => {
    window.localStorage.setItem('mushi:active_project_id', P)
    window.localStorage.setItem('mushi:project_scope', 'all')
    await render(createElement(NeedsYouCard, { section: ok([need('a', 90)]) }))
    const button = byTestId('home-needs-you')!.querySelector('a')!
    await act(async () => button.click())
    expect(window.localStorage.getItem('mushi:project_scope')).toBeNull()
    expect(window.localStorage.getItem('mushi:active_project_id')).toBe(P)
    window.localStorage.removeItem('mushi:active_project_id')
  })

  it('leaves the task Kenji says over the page to him, with no second filled button (ADR 0167)', async () => {
    await render(createElement(NeedsYouCard, { section: ok([need('a', 90), need('b', 80)]), saidAbove: 'a' }))
    expect(byTestId('home-needs-you-a')).toBeNull()
    expect(byTestId('home-needs-you-b')).toBeTruthy()
    expect(text()).toContain('Then these')
    expect(byTestId('home-needs-you')!.querySelector('[data-button-strength="main"]')).toBeNull()
    await render(createElement(NeedsYouCard, { section: ok([need('a', 90)]), saidAbove: 'a' }))
    expect(text()).toBe('Nothing else needs you right now.')
  })

  it('puts leading items first and stops at five, one button each', async () => {
    await render(createElement(NeedsYouCard, { section: ok(['a', 'b', 'c', 'd', 'e'].map((id, i) => need(id, 90 - i))), leading: [need('setup', 200)] }))
    const rows = byTestId('home-needs-you')!.querySelectorAll('li')
    expect(rows).toHaveLength(5)
    expect(rows[0].textContent).toContain('Thing setup.')
    expect(rows[0].querySelectorAll('a')).toHaveLength(1)
    expect(text()).not.toContain('Thing e.')
  })

  it('shows each key repair for an automatic-fix outage and opens the keys page', async () => {
    const row: NeedsYouItem = {
      id: 'pipeline_autofix_no_agent',
      impact: 76,
      text: 'Automatic fixes are stopped. Key "main" is used up until 22 Nov.',
      steps: ['Key "main": wait until 22 Nov, or add another Cursor key.'],
      action: { label: 'Fix keys', to: '/credits#cursor-fix-bugs' },
    }
    await render(createElement(NeedsYouCard, { section: ok([row]) }))
    const line = byTestId('home-needs-you-pipeline_autofix_no_agent')!
    expect(line.textContent).toContain('Key "main" is used up until 22 Nov.')
    expect(byTestId('home-needs-you-pipeline_autofix_no_agent-repairs')!.textContent).toContain('wait until 22 Nov, or add another Cursor key.')
    expect(line.querySelector('a')!.getAttribute('href')).toBe('/credits#cursor-fix-bugs')
  })

  it('carries a stuck local worker with the way to the Workers tab (ADR 0048 amendment 2026-10-28)', async () => {
    const worker: NeedsYouItem = { id: 'worker_run_stuck:c1', impact: 85, text: 'Local worker: glot: a run has held an agent space for 4 h.', action: { label: 'Open Workers', to: '/pipeline?tab=workers&project=p1' } }
    await render(createElement(NeedsYouCard, { section: ok([worker, need('a', 80)]) }))
    const row = byTestId('home-needs-you-worker_run_stuck:c1')!
    expect(row.textContent).toContain('Local worker: glot: a run has held an agent space for 4 h.')
    expect(row.querySelector('a')!.getAttribute('href')).toBe('/pipeline?tab=workers&project=p1')
  })

  // Owner's walkthrough, 2026-11-17: the setup checklist's "do this next" and
  // this card's first button were two primary next steps.
  it('has no primary button while the setup step above is the next step', async () => {
    await render(createElement(NeedsYouCard, { section: ok([need('a', 90), need('b', 80)]) }))
    const primaryBefore = byTestId('home-needs-you')!.querySelectorAll('a')[0]!.className
    await render(createElement(NeedsYouCard, { section: ok([need('a', 90), need('b', 80)]), primaryElsewhere: true }))
    const links = Array.from(byTestId('home-needs-you')!.querySelectorAll('a'))
    expect(links.every((a) => a.className === links[1]!.className)).toBe(true)
    expect(links[0]!.className).not.toBe(primaryBefore)
    expect(byTestId('home-needs-you-after-setup')).toBeTruthy()
  })

  // ADR 0099: one primary per section. Each one-click "Fix these first" fix and the first Needs you
  // row were all primary, so the card showed up to four; the primary is the first row on the card.
  it('gives the one primary button to the first row on the card, cause or Needs you row', async () => {
    const oneClick = (id: string): FixFirstItem => ({ id, key: id, part: 'ai_keys', severity: 'critical', title: id, detail: '', affects: null, fix: { kind: 'one_click', label: `Fix ${id}`, to: `/fix/${id}` } })
    const primaries = () => Array.from(container.querySelectorAll('a')).filter((a) => a.dataset.buttonStrength === 'main')
    await render(createElement(NeedsYouCard, { section: ok([need('a', 90), need('b', 80)]), fixFirst: ok([oneClick('k1'), oneClick('k2')]) }))
    expect(primaries().map((a) => a.getAttribute('href'))).toEqual(['/fix/k1'])
    // A first cause with only a guided fix has no button: the first Needs you row keeps the primary.
    const guided: FixFirstItem = { ...oneClick('g'), fix: { kind: 'guided', label: 'How to fix', steps: ['Do it.'] } }
    await render(createElement(NeedsYouCard, { section: ok([need('a', 90)]), fixFirst: ok([guided, oneClick('k2')]) }))
    expect(primaries()).toHaveLength(1)
    expect(byTestId('home-needs-you-a')!.querySelector('a')!.dataset.buttonStrength).toBe('main')
    await render(createElement(NeedsYouCard, { section: ok([need('a', 90)]), fixFirst: ok([oneClick('k1')]), primaryElsewhere: true }))
    expect(primaries()).toHaveLength(0)
  })

  it('says nothing needs you, and warns when a check could not be read', async () => {
    await render(createElement(NeedsYouCard, { section: ok([]), partial: ['pipeline'] }))
    expect(byTestId('home-needs-you-clear')).toBeTruthy()
    expect(text()).toContain('may be missing an item')
  })

  it('shows Fix these first above the list: each root cause once, how many wait on it, and its one fix (plan-simplicity Phase 1)', async () => {
    const cause = (id: string, over: Partial<FixFirstItem> = {}): FixFirstItem => ({
      id,
      key: id,
      part: 'ai_keys',
      severity: 'critical',
      title: `Cause ${id}`,
      detail: `Detail ${id}.`,
      affects: null,
      fix: { kind: 'one_click', label: `Fix ${id}`, to: `/fix/${id}` },
      ...over,
    })
    const causes = [
      cause('review_followup_key', { affects: 24 }),
      cause('autofix_agent_key', { affects: 1 }),
      cause('deploy_events', { fix: { kind: 'guided', label: 'How to fix', steps: ['Connect GitHub deployments.'] } }),
      cause('extra'),
    ]
    await render(createElement(NeedsYouCard, { section: ok([]), fixFirst: ok(causes) }))
    const block = byTestId('home-fix-first')!
    expect(block.textContent).toContain('Fix these first')
    expect(block.querySelectorAll('[data-testid^="home-fix-first-"]')).toHaveLength(3)
    expect(byTestId('home-fix-first-review_followup_key')!.textContent).toContain('24 fixes wait for this.')
    expect(byTestId('home-fix-first-autofix_agent_key')!.textContent).toContain('1 bug waits for this.')
    expect(byTestId('home-fix-first-review_followup_key')!.querySelector('a')!.getAttribute('href')).toBe('/fix/review_followup_key')
    expect(byTestId('home-fix-first-deploy_events')!.textContent).toContain('Connect GitHub deployments.')
    expect(text()).not.toContain('Cause extra')
    // The list below no longer claims nothing needs you.
    expect(byTestId('home-needs-you-clear')!.textContent).toBe('Nothing else needs you right now.')
  })

  it('lets the field guide say all clear only for a watched app with every read answered', async () => {
    await render(createElement(NeedsYouCard, { section: ok([]), hasReports: true }))
    expect(byTestId('home-needs-you-clear')!.querySelector('[data-mascot-pose="allclear"]')).toBeTruthy()
    expect(text()).toContain("I'll list it here the moment something does.")
    // A new app with no reports is unchecked, not clear.
    await render(createElement(NeedsYouCard, { section: ok([]) }))
    expect(byTestId('home-needs-you-clear')!.querySelector('[data-mascot-pose]')).toBeNull()
    // A read that failed may hide an item, so no all-clear either.
    await render(createElement(NeedsYouCard, { section: ok([]), partial: ['pipeline'], hasReports: true }))
    expect(byTestId('home-needs-you-clear')!.querySelector('[data-mascot-pose]')).toBeNull()
  })

  it('shows no Fix these first block without root causes (or from an older server)', async () => {
    await render(createElement(NeedsYouCard, { section: ok([need('a', 80)]) }))
    expect(byTestId('home-fix-first')).toBeNull()
    await render(createElement(NeedsYouCard, { section: ok([]), fixFirst: ok([]) }))
    expect(byTestId('home-fix-first')).toBeNull()
  })
})

const release = (over: Partial<HomeRelease> = {}): HomeRelease => ({
  stations: [
    { id: 'fix', label: 'Fixes', count: 5, stuck: 3 },
    { id: 'ci', label: 'CI', count: 1, stuck: 0 },
    { id: 'train', label: 'Waiting to merge', count: 2, stuck: 0 },
    { id: 'merged', label: 'Merged', count: 4, stuck: 0 },
    { id: 'deployed', label: 'Deployed', count: 0, stuck: 0 },
  ],
  train: { state: 'testing', prNumber: 57, members: 2, createdAt: '2026-10-27T10:00:00Z', repo: 'o/r', active: true },
  lastDeploy: { at: '2026-10-27T09:00:00Z', version: 'v1.103.0', ok: true },
  waiting: { counts: { critical: 1, high: 2, medium: 0, low: 3, unrated: 4 }, total: 10 },
  waitingError: null,
  ...over,
})

describe('ReleaseCard', () => {
  it('says the newest version a bug report carried when it is newer than the last deploy check (2026-12-01)', async () => {
    await render(
      createElement(ReleaseCard, {
        section: ok(release({ lastDeploy: { at: '2026-10-13T11:00:00Z', version: '1.105.0', ok: true }, lastSeen: { version: '1.117.0', at: '2026-11-29T19:00:00Z', seenIn: 'report' } })),
        projectId: P,
      }),
    )
    expect(text()).toContain('Version 1.117.0 seen in a bug report')
    expect(text()).not.toContain('1.105.0')
  })

  // Lead's walk 2026-12-10 (mushi-mushi): "Version 0.1.787 seen in a bug report 5 days ago" while commit
  // 13856c5 had been live since that morning. The deploy says what is live; a report version is apart.
  it('says what is live from the newest deploy, and a report version apart, labelled', async () => {
    const live = { at: '2026-10-27T09:00:00Z', commit: '13856c5dced551d7e34428c88a8189b814414136', version: null, source: 'github_deployment' }
    await render(createElement(ReleaseCard, { section: ok(release({ live, seenInApp: { version: '0.1.787', at: '2026-10-22T09:00:00Z', seenIn: 'report' }, lastSeen: { version: '0.1.787', at: '2026-10-22T09:00:00Z', seenIn: 'report' } })), projectId: P }))
    const line = byTestId('home-release-live')!
    expect(line.textContent).toMatch(/^Commit 13856c5 is live, deployed /)
    expect(byTestId('home-release-seen-in-app')!.textContent).toMatch(/^Version 0\.1\.787 seen in a bug report /)
    expect(byTestId('home-release-last-seen')).toBeNull()
    await render(createElement(ReleaseCard, { section: ok(release({ live: null, seenInApp: null })), projectId: P }))
    expect(byTestId('home-release-live')!.textContent).toBe('No deploy seen yet.')
  })

  it('draws the stations with counts and stuck badges, the train and the last deploy', async () => {
    await render(createElement(ReleaseCard, { section: ok(release()), projectId: P }))
    const stations = byTestId('home-release-stations')!
    const labels = Array.from(stations.querySelectorAll('a')).map((a) => a.getAttribute('aria-label'))
    expect(labels).toEqual(['Fixes: 5, 3 stuck', 'CI: 1', 'Waiting to merge: 2', 'Merged: 4', 'Deployed: 0'])
    expect(stations.textContent).toContain('3 stuck')
    expect(text()).toContain('Release batch #57 with 2 fixes is running CI')
    expect(text()).toContain('Version 1.103.0 seen live')
    expect(hrefs()).toContain(`/pipeline?project=${P}`)
  })

  it('shows bugs waiting as one bar by severity, each linking to its open list', async () => {
    await render(createElement(ReleaseCard, { section: ok(release()), projectId: P }))
    const waiting = byTestId('home-release-waiting')!
    expect(waiting.textContent).toContain('10 open bugs')
    expect(waiting.textContent).not.toContain('waiting for a fix')
    expect(waiting.querySelector('[role="img"]')!.getAttribute('aria-label')).toBe('Critical 1, High 2, Low 3, Not rated yet 4')
    // The legend names only severities with bugs: no "Medium 0" chip (round-2 sweep 2026-11-18).
    expect(waiting.querySelector('ul')!.textContent).not.toContain('Medium')
    expect(hrefs()).toEqual(expect.arrayContaining(['/reports?status=open&severity=critical', '/reports?status=open&severity=low', '/reports?status=open']))
  })

  // Scorecard 2026-12-03: "55 stuck" beside stations of 12 + 43 + 1 + 4 read as a wrong sum, and a
  // footnote explained that the stations count fix work. The line now leads with the total in
  // progress, the late stations say "Fixes merged" / "Fixes deployed" (server labels), no footnote.
  it('says the work in progress and the stuck part in one line that adds up with the stations, with no footnote', async () => {
    const stations = [
      { id: 'waiting' as const, label: 'Waiting for a fix', count: 12, stuck: 9 },
      { id: 'fix' as const, label: 'Being written or reviewed', count: 43, stuck: 42 },
      { id: 'ci' as const, label: 'CI', count: 1, stuck: 0 },
      { id: 'train' as const, label: 'Waiting to merge', count: 4, stuck: 4 },
      { id: 'merged' as const, label: 'Fixes merged', count: 0, stuck: 0 },
      { id: 'deployed' as const, label: 'Fixes deployed', count: 1, stuck: 0 },
    ]
    await render(createElement(ReleaseCard, { section: ok(release({ stations })), projectId: P }))
    // J8b: the 3 bugs only waiting for a fix are not in progress; the 9 stuck waiting ones are.
    expect(byTestId('home-release-stuck')!.textContent).toContain('57 in progress, 55 stuck.')
    expect(byTestId('home-release-scope')).toBeNull()
    expect(text()).not.toContain('The stations follow')
  })

  // Scorecard 2026-12-02: Health read "Passing" while the stations carried "11 stuck" and "16 stuck"
  // in small type. The stuck work is one line, from the same station counts.
  it('says the stuck work in one line, from the stations it sums', async () => {
    const stations = [{ id: 'waiting' as const, label: 'Waiting for a fix', count: 54, stuck: 11 }, { id: 'fix' as const, label: 'Being written or reviewed', count: 6, stuck: 16 }, ...release().stations.slice(2).map((s) => ({ ...s, stuck: 0 }))]
    await render(createElement(ReleaseCard, { section: ok(release({ stations })), projectId: P }))
    // Where it is stuck is each station's own "N stuck" below, not a second list in the line (2026-12-05).
    // J8b: of the 54 waiting for a fix, only the 11 stuck ones were started.
    expect(byTestId('home-release-stuck')!.textContent).toContain('27 stuck.')
    expect(byTestId('home-release-stuck')!.textContent).not.toContain('waiting for a fix')
    expect(comprehensionProblems(document.body)).toEqual([])
    expect(releaseStuckLine(stations.map((s) => ({ ...s, stuck: 0 })))).toBeNull()
  })

  // J8b (user-walk 2026-12-06): 7 bugs nobody asked to fix read as "8 in progress".
  it('does not count bugs waiting for a fix as in progress', () => {
    const stations = release().stations.map((s) => ({ ...s, count: s.id === 'waiting' ? 7 : s.id === 'fix' ? 2 : 0, stuck: s.id === 'fix' ? 1 : 0 }))
    expect(releaseStuckLine(stations)).toBe('2 in progress, 1 stuck.')
  })

  // ADR 0131 N4 (yen-yen Home 2026-12-08): "43 in progress, 28 stuck" above stations reading
  // 29 / 19 (18 failed) / 0 / 0 / 3 / 1. The line counted 18 failed fix runs and left out the 3
  // merged fixes whose stuck it counted. The line and the station numbers now share one function.
  it('the line in progress is the sum of the in-progress station numbers it sits above', async () => {
    const station = (id: HomeRelease['stations'][number]['id'], label: string, count: number, stuck: number, failed = 0) => ({ id, label, count, stuck, failed })
    const tiles = () =>
      Array.from(byTestId('home-release-stations')!.querySelectorAll('li')).map((li) => ({
        n: Number(li.querySelector('a')!.textContent),
        label: li.querySelector('span > span')!.textContent,
        stuck: Number(/(\d+) stuck/.exec(li.textContent ?? '')?.[1] ?? (/all stuck/.test(li.textContent ?? '') ? li.querySelector('a')!.textContent : 0)),
      }))
    // Not all stuck: 19 in progress = 4 stuck waiting + 9 + 2 + 1 + 3.
    const stations = [
      station('waiting', 'Waiting for a fix', 29, 4),
      station('fix', 'Being written or reviewed', 19, 3, 10),
      station('ci', 'CI', 2, 0),
      station('train', 'Waiting to merge', 1, 0),
      station('merged', 'Merged, not deployed yet', 3, 1),
      station('deployed', 'Fixes deployed', 1, 0),
    ]
    await render(createElement(ReleaseCard, { section: ok(release({ stations })), projectId: P }))
    const shown = tiles()
    // The fix station shows the work at that step and names the failed runs apart.
    expect(shown[1]).toMatchObject({ n: 9, label: 'Being written or reviewed' })
    expect(byTestId('home-release-stations')!.textContent).toContain('10 failed')
    const inProgressTiles = shown[0].stuck + shown.slice(1, 5).reduce((n, t) => n + t.n, 0)
    const stuckTiles = shown.reduce((n, t) => n + t.stuck, 0)
    expect(byTestId('home-release-stuck')!.textContent).toContain(`${inProgressTiles} in progress, ${stuckTiles} stuck.`)
    expect(inProgressTiles).toBe(19)
    expect(comprehensionProblems(document.body)).toEqual([])

    // yen-yen's own numbers: every fix in progress is stuck, so the line says the one number.
    const yen = [
      station('waiting', 'Waiting for a fix', 29, 24),
      station('fix', 'Being written or reviewed', 19, 1, 18),
      station('ci', 'CI', 0, 0),
      station('train', 'Waiting to merge', 0, 0),
      station('merged', 'Merged, not deployed yet', 3, 3),
      station('deployed', 'Fixes deployed', 1, 0),
    ]
    expect(releaseStuckLine(yen)).toBe('28 stuck.')
    await render(createElement(ReleaseCard, { section: ok(release({ stations: yen })), projectId: P }))
    expect(tiles().map((t) => t.n)).toEqual([29, 1, 0, 0, 3, 1])
  })

  it('says only the total when everything in progress is stuck', () => {
    const stations = release().stations.map((s) => ({ ...s, count: s.id === 'ci' || s.id === 'train' ? 1 : 0, stuck: s.id === 'ci' || s.id === 'train' ? 1 : 0 }))
    expect(releaseStuckLine(stations)).toBe('2 stuck.')
  })

  // Fresh-eyes sweep 2026-11-18: five "0" chips said one fact five times.
  it('collapses an untouched release to one "No fix PRs yet" line', async () => {
    const zero = release({ stations: release().stations.map((s) => ({ ...s, count: 0, stuck: 0 })), train: null })
    expect(releaseIsEmpty(zero)).toBe(true)
    expect(releaseIsEmpty(release())).toBe(false)
    await render(createElement(ReleaseCard, { section: ok(zero), projectId: P }))
    expect(byTestId('home-release-stations')).toBeNull()
    expect(byTestId('home-release-empty')!.textContent).toBe('No fix PRs yet')
    expect(byTestId('home-release-waiting')).toBeTruthy()
  })

  it('says how to connect, or that it could not read', async () => {
    await render(createElement(ReleaseCard, { section: notConnected<HomeRelease>('Connect GitHub', '/connect'), projectId: P }))
    expect(text()).toContain('Connect your GitHub repo')
    expect(hrefs()).toContain('/connect')
    await render(createElement(ReleaseCard, { section: failed<HomeRelease>('fix_attempts: timeout'), projectId: P }))
    expect(text()).toContain('Could not read the release')
    expect(text()).toContain('fix_attempts: timeout')
  })
})

describe('SitemapCard', () => {
  const map: HomeSitemap = {
    pages: [
      { path: '/', label: 'Home', depth: 0, views: 40, bugs: 0, broken: false },
      { path: '/lessons', label: 'lessons', depth: 1, views: 12, bugs: 0, broken: false },
      { path: '/lessons/:id', label: ':id', depth: 2, views: 30, bugs: 3, broken: false },
      { path: '/pricing', label: 'pricing', depth: 1, views: 0, bugs: 0, broken: true },
    ],
    totalPages: 9,
    sampled: true,
  }

  it('indents the tree and badges visits, bugs and broken pages', async () => {
    await render(createElement(SitemapCard, { section: ok(map) }))
    const rows = byTestId('home-sitemap')!.querySelectorAll('li')
    expect(rows).toHaveLength(4)
    expect(rows[0].textContent).toContain('Home (/)')
    expect(rows[2].className).toContain('pl-8')
    expect(rows[2].textContent).toContain('30 page views')
    expect(rows[2].textContent).toContain('3 open bugs')
    expect(rows[2].querySelector('a')!.getAttribute('href')).toBe('/reports?status=open')
    expect(rows[3].textContent).toContain('Broken')
    expect(text()).toContain('4 of 9 pages')
    expect(text()).toContain('latest 5,000 page views')
  })

  // Scorecard 2026-12-02: five rows listed over "3 of 3 pages". The footer counts the rows shown.
  it('lists exactly the pages its footer counts', async () => {
    const tree: HomeSitemap = {
      pages: [
        { path: '/', label: 'Home', depth: 0, views: 0, bugs: 0, broken: false },
        { path: '/app', label: 'app', depth: 1, views: 0, bugs: 0, broken: false },
        { path: '/app/admin/dashboard', label: 'dashboard', depth: 2, views: 0, bugs: 2, broken: false },
        { path: '/app/admin/reports/:id', label: ':id', depth: 2, views: 0, bugs: 1, broken: false },
        { path: '/app/admin/audit', label: 'audit', depth: 2, views: 0, bugs: 1, broken: false },
      ],
      totalPages: 3,
      sampled: false,
    }
    await render(createElement(SitemapCard, { section: ok(tree) }))
    const rows = byTestId('home-sitemap')!.querySelectorAll('li')
    expect(rows).toHaveLength(3)
    expect(text()).toContain('3 of 3 pages')
    expect(text()).not.toContain('Home (/)')
    expect(rows[0].className).toContain('pl-0')
  })

  it('says what fills the map when nothing has', async () => {
    await render(createElement(SitemapCard, { section: notConnected<HomeSitemap>('Install the SDK', '/connect') }))
    expect(text()).toContain('No page visits, bug reports or site checks yet')
    // One plain line, not a dashed box inside the card (sweep 2026-11-18).
    expect(container.querySelector('[class*="border-dashed"]')).toBeNull()
  })
})

describe('WeekCard', () => {
  it('shows this week, last week and a change; only more critical bugs are amber', async () => {
    await render(
      createElement(WeekCard, {
        section: ok<WeekRow[]>([
          { id: 'reports', label: 'Bug reports', thisWeek: 8, lastWeek: 5, moreIsBetter: false, href: '/reports?days=7' },
          { id: 'merged', label: 'Fixes merged', thisWeek: 1, lastWeek: 3, moreIsBetter: true, href: '/fixes' },
          { id: 'critical', label: 'Critical bugs', thisWeek: 2, lastWeek: 1, moreIsBetter: false, href: '/reports?days=7&severity=critical' },
          { id: 'sessions', label: 'App sessions', thisWeek: 0, lastWeek: 0, moreIsBetter: true, href: '/portfolio?view=users' },
        ]),
      }),
    )
    const rows = byTestId('home-week')!.querySelectorAll('tbody tr')
    // The change is a dot + word label (ADR 0077): its tone is the dot's colour.
    expect(rows[0].textContent).toContain('+3')
    expect(rows[0].querySelector('[data-badge]')!.getAttribute('data-tone')).toBe('neutral')
    expect(rows[1].textContent).toContain('−2')
    expect(rows[1].querySelector('[data-badge]')!.getAttribute('data-tone')).toBe('neutral')
    expect(rows[2].querySelector('[data-badge]')!.getAttribute('data-tone')).toBe('warn')
    expect(rows[2].querySelector('[data-testid="badge-dot"]')!.className).toContain('bg-warn')
    // A row that was 0 both weeks folds to one line (round-2 sweep 2026-11-18).
    expect(rows).toHaveLength(3)
    expect(byTestId('home-week-quiet')!.textContent).toBe('None either week: app sessions')
    expect(text()).not.toContain('same')
    expect(hrefs()).toEqual(['/reports?days=7', '/fixes', '/reports?days=7&severity=critical', '/portfolio?view=users'])
  })
})

describe('WeekCard lead trend', () => {
  it('draws bug reports at the width of the panel, with every day in its label and the busiest day named', async () => {
    const daily = [0, 1, 0, 2, 0, 0, 1, 3, 0, 1, 0, 2, 60, 1]
    await render(createElement(WeekCard, { section: ok<WeekRow[]>([{ id: 'reports', label: 'Bug reports', thisWeek: 67, lastWeek: 4, moreIsBetter: false, href: '/reports?days=7', daily }]) }))
    const chart = byTestId('day-columns')!
    expect(chart.getAttribute('aria-label')).toMatch(/^Bug reports per day, oldest first: \w+ \d+ 0, /)
    expect(chart.getAttribute('aria-label')).toContain('Today 1')
    expect(chart.querySelectorAll('[data-day]')).toHaveLength(14)
    expect(chart.querySelector('[data-day="12"]')!.textContent).toBe('60')
    // From zero: the busiest day fills the axis it set (60 of 60).
    expect(chart.querySelector<HTMLElement>('[data-day="12"] > span')!.style.height).toContain('100%')
    expect(byTestId('home-week-lead')!.textContent).toContain('67bug reports this week, 4 last week')
    // Its only row is the trend, so there is no table to repeat it.
    expect(byTestId('home-week')).toBeNull()
  })
})

describe('WeekCard sparkline', () => {
  it("draws each other row's 14 days, last week grey and this week dark, with the days in its label", async () => {
    const daily = [0, 1, 0, 2, 0, 0, 1, 3, 0, 1, 0, 2, 4, 1]
    await render(
      createElement(WeekCard, {
        section: ok<WeekRow[]>([
          { id: 'critical', label: 'Critical bugs', thisWeek: 11, lastWeek: 4, moreIsBetter: false, href: '/reports?days=7&severity=critical', daily },
          { id: 'merged', label: 'Fixes merged', thisWeek: 1, lastWeek: 3, moreIsBetter: true, href: '/fixes' },
        ]),
      }),
    )
    const spark = byTestId('home-week-spark-Critical bugs')!
    expect(spark.getAttribute('role')).toBe('img')
    expect(spark.getAttribute('aria-label')).toBe('Critical bugs per day, last week: 0, 1, 0, 2, 0, 0, 1; this week: 3, 0, 1, 0, 2, 4, 1')
    const bars = spark.querySelectorAll('rect')
    expect(bars).toHaveLength(14)
    expect([...bars].filter((b) => b.getAttribute('data-week') === 'this')).toHaveLength(7)
    // The tallest day fills the height; an empty day is a 1 px tick, not a gap.
    expect(bars[12]!.getAttribute('height')).toBe(spark.getAttribute('height'))
    // The y-axis tick names the busiest day.
    expect(spark.querySelector('text')?.textContent).toBe('4')
    expect(bars[0]!.getAttribute('height')).toBe('1')
    // A row without a series (an older server) draws nothing.
    expect(byTestId('home-week-spark-Fixes merged')).toBeNull()
  })
})

describe('ActivityCard', () => {
  it('lists grouped sentences with links, or says the week was quiet', async () => {
    await render(createElement(ActivityCard, { section: ok([{ id: 'm', text: '3 fixes merged today', to: '/fixes' }]) }))
    expect(byTestId('home-activity')!.textContent).toBe('3 fixes merged today')
    expect(hrefs()).toEqual(['/fixes'])
    await render(createElement(ActivityCard, { section: ok([]) }))
    expect(text()).toContain('A quiet week')
  })
})

const access = (over: Partial<HomeAccess> = {}): HomeAccess => ({
  projectId: P,
  createdAt: '2026-01-01T00:00:00Z',
  repo: { url: 'https://github.com/kensaurus/glot.it', branch: 'main' },
  members: { total: 3, people: [{ name: 'Kenji Sato', avatarUrl: null, role: 'owner' }, { name: 'Ana', avatarUrl: 'https://avatars.githubusercontent.com/u/2', role: 'member' }] },
  sdk: { package: '@mushi-mushi/web', version: '1.30.0', latest: '1.33.0', status: 'outdated' },
  keys: [{ label: 'Web SDK', kind: 'sdk', lastUsedAt: null, createdAt: '2026-01-02T00:00:00Z' }],
  keysTotal: 3,
  keysReadable: true,
  ...over,
})

describe('AccessCard', () => {
  it('shows the repo, people, SDK against latest and keys by label', async () => {
    await render(createElement(AccessCard, { section: ok(access()), auditLog: false }))
    const t = byTestId('home-access')!.textContent ?? ''
    expect(t).toContain('kensaurus/glot.it')
    expect(t).toContain('3 people')
    expect(t).toContain('KS')
    expect(t).toContain('@mushi-mushi/web 1.30.0')
    expect(t).toContain('latest stable 1.33.0')
    expect(t).toContain('Update available')
    expect(t).toContain('Web SDK')
    expect(byTestId('home-keys-unused')!.textContent).toBe('1 never used: Web SDK')
    expect(t).toContain('All 3 keys')
    expect(hrefs()).not.toContain('/team?view=audit')
  })

  // Only an app's check-in is recorded as a use: `mushi` and an editor may use their key every day.
  it('does not call a key for an editor or the command line never used', async () => {
    const key = (label: string, kind: 'sdk' | 'mcp' | 'other') => ({ label, kind, lastUsedAt: null, createdAt: '2026-01-02T00:00:00Z' })
    await render(createElement(AccessCard, { section: ok(access({ keys: [key('cli-login', 'mcp'), key('cli-login', 'mcp'), key('ops', 'other')] })), auditLog: false }))
    expect(byTestId('home-keys-unused')).toBeNull()
    expect(byTestId('home-keys-unrecorded')!.textContent).toBe('Not for an app, use not recorded: cli-login ×2, ops')
    // Every key is listed, and the way to revoke one is still there.
    expect(byTestId('home-access')!.textContent).toContain('Revoke or replace a key')
    expect(hrefs()).toContain(`/projects?tab=list#keys-${P}`)
  })

  // Walk r8 #18: "All 10 keys →" opened /projects ("Active keys 84", every app, no list).
  it('"All N keys" opens this app\'s own key list, and "Create a key" its Make key row', async () => {
    await render(createElement(AccessCard, { section: ok(access()), auditLog: false }))
    expect(hrefs()).toContain(`/projects?tab=list#keys-${P}`)
    expect(hrefs()).not.toContain('/projects')
    await render(createElement(AccessCard, { section: ok(access({ keys: [], keysTotal: 0 })), auditLog: false }))
    expect(hrefs()).toContain(`/projects?tab=list#mint-key-${P}`)
  })

  // Lead's walk 2026-12-10: the app ran the 1.46.0 prerelease while stable was 1.45.0.
  it('an SDK ahead of the latest stable reads that the next version is not out yet, never a bare Up to date', async () => {
    await render(createElement(AccessCard, { section: ok(access({ sdk: { package: '@mushi-mushi/web', version: '1.46.0', latest: '1.45.0', status: 'up-to-date' } } as never)), auditLog: false }))
    const t = byTestId('home-access')!.textContent ?? ''
    expect(t).toContain('latest stable 1.45.0')
    expect(t).toContain("Up to date (the next version isn't out yet)")
    expect(t).not.toMatch(/Up to date(?! \(the next)/)
    expect(sdkChip({ version: '1.45.0', latest: '1.45.0', status: 'up-to-date' }).text).toBe('Up to date')
    expect(sdkChip({ version: '1.46.0', latest: '1.45.0', status: 'deprecated' }).text).toBe('No longer supported')
  })

  // ADR 0069: Needs you's "Update" already opens Connect; the chip is not a second button there.
  it('keeps the SDK chip a label when Needs you carries the update', async () => {
    await render(createElement(AccessCard, { section: ok(access()), auditLog: false, sdkLinkElsewhere: true }))
    expect(byTestId('home-access')!.textContent).toContain('Update available')
    expect(hrefs()).not.toContain('/connect')
  })

  it('links the audit log only on a plan that has it', async () => {
    await render(createElement(AccessCard, { section: ok(access()), auditLog: true }))
    expect(hrefs()).toContain('/team?view=audit')
  })
})

const app = (over: Partial<HomeApp> = {}): HomeApp => ({
  name: 'glot.it',
  slug: 'glot-it',
  iconUrl: null,
  liveUrl: 'https://glot.it',
  platforms: ['web', 'ios'],
  version: { value: 'v1.103.0', at: '2026-10-27T09:00:00Z' },
  sdkOrigin: 'https://glot.it',
  repoUrl: null,
  thumbnail: null,
  thumbnailState: { available: true, canRefresh: true, reason: null, lastError: null, lastAttemptAt: null },
  ...over,
})

describe('AppCard', () => {
  it('shows the name, live address, platforms and version, and no screenshot (North Star spec A1, 2026-12-14)', async () => {
    await render(createElement(AppCard, { section: ok(app({ thumbnail: { url: 'https://x.supabase.co/sign/a.png', capturedAt: '2026-10-27T08:00:00Z', pageUrl: 'https://glot.it' } })), projectId: P }))
    const card = byTestId('home-app-card')!
    // The live-site screenshot was the biggest thing on Home: it is gone, even when the server sends one.
    expect(card.querySelector('img[src="https://x.supabase.co/sign/a.png"]')).toBeNull()
    expect(byTestId('home-app-picture')).toBeNull()
    expect(card.textContent).not.toContain('Picture taken')
    expect(Array.from(container.querySelectorAll('button')).some((b) => b.textContent?.includes('Refresh picture'))).toBe(false)
    expect(card.textContent).toContain('glot.it')
    expect(card.textContent).toContain('Web')
    expect(card.textContent).toContain('iOS')
    expect(byTestId('home-app-version')!.textContent).toBe('Version 1.103.0')
    expect(hrefs()).toContain('https://glot.it')
  })

  it('names the version in words, never a bare number with a dot (ADR 0131, live walk finding 7)', async () => {
    await render(createElement(AppCard, { section: ok(app({ version: { value: '36', at: '2026-11-17T09:00:00Z' } })), projectId: P }))
    const version = byTestId('home-app-version')!
    expect(version.textContent).toBe('Version 36')
    expect(version.querySelector('[data-testid="badge-dot"]')).toBeNull()
    // It may come from a bug report, so the hover never claims it was seen live.
    expect(version.getAttribute('title')).toMatch(/^Newest version seen /)
  })

  it('names what is live by the deploy: its version, else its commit; a report version only with no deploy (2026-12-10)', async () => {
    const live = { at: '2026-10-27T09:00:00Z', commit: '13856c5dced551d7e34428c88a8189b814414136', version: null, source: 'github_deployment' }
    await render(createElement(AppCard, { section: ok(app({ version: { value: '0.1.787', at: '2026-10-22T09:00:00Z' }, live, seenInApp: { version: '0.1.787', at: '2026-10-22T09:00:00Z', seenIn: 'report' } })), projectId: P }))
    expect(byTestId('home-app-version')!.textContent).toBe('Commit 13856c5')
    expect(byTestId('home-app-version')!.getAttribute('title')).toMatch(/^Live since /)
    await render(createElement(AppCard, { section: ok(app({ live: { ...live, version: '1.4.0' } })), projectId: P }))
    expect(byTestId('home-app-version')!.textContent).toBe('Version 1.4.0')
    await render(createElement(AppCard, { section: ok(app({ live: null, seenInApp: { version: '0.1.787', at: '2026-10-22T09:00:00Z', seenIn: 'report' } })), projectId: P }))
    expect(byTestId('home-app-version')!.textContent).toBe('Version 0.1.787 seen in a report')
    await render(createElement(AppCard, { section: ok(app({ live: null, seenInApp: null })), projectId: P }))
    expect(byTestId('home-app-version')).toBeNull()
  })

  it('names a site under a path by its path, not just the domain', async () => {
    await render(createElement(AppCard, { section: ok(app({ name: 'mushi-mushi', liveUrl: 'https://kensaur.us/mushi-mushi/' })), projectId: P }))
    expect(byTestId('home-app-card')!.textContent).toContain('kensaur.us/mushi-mushi')
  })

  it('says nothing about screenshots, and "No deploy seen yet" stays on the Release card', async () => {
    await render(createElement(AppCard, { section: ok(app({ version: null, thumbnailState: { available: true, canRefresh: false, reason: 'Add a Firecrawl key in Settings to take a screenshot.', lastError: 'Out of credits', lastAttemptAt: null } })), projectId: P }))
    expect(text()).not.toContain('Firecrawl')
    expect(text()).not.toContain('screenshot')
    expect(text()).not.toContain('No deploy seen yet')
  })
})

describe('HowThisWorks', () => {
  it('opens by default only when asked (a new app with no reports)', async () => {
    await render(createElement(HowThisWorks, { defaultOpen: true }))
    expect(text()).toContain('Mushi explains it')
    expect(text()).not.toMatch(/PDCA/)
    await render(createElement(HowThisWorks, { defaultOpen: false, key: 'closed' }))
    expect(byTestId('home-how-this-works')!.querySelector('button')!.getAttribute('aria-expanded')).toBe('false')
  })
})
