/**
 * @vitest-environment jsdom
 */

/**
 * How much Settings asks of a builder (ADR 0069, "Done is measured"): a
 * fresh account's Settings showed 689 words, 58 controls and 6 tabs
 * (fresh-account walk, 2026-11-24). General leads with what a builder needs,
 * AI keys and where bug alerts go; Sentry, the older Slack webhook, the
 * Supabase link, bug sorting, daily limits and the widget line sit in one
 * collapsed "Advanced" group that opens when a link points into it.
 *
 * Two apps, hand-built (the repo is public): a brand-new one with nothing
 * saved, and an established one with Slack, Sentry and a Supabase link
 * saved. Only the data layer is mocked; the General panel renders for real.
 */
import { act, createElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { comprehensionProblems } from '../lib/comprehension'
import { SETTINGS_TAB_LABELS } from '../lib/settingsTabExplainer'

const PROJECT = '44444444-4444-4444-8444-444444444444'

interface Fixture {
  /** null: the summary cannot be read. */
  stats: Record<string, unknown> | null
  settings: Record<string, unknown>
}

const STATS_BASE = {
  hasAnyProject: true,
  projectId: PROJECT,
  updatedAt: '2026-11-24T08:00:00Z',
  reporterNotificationsEnabled: false,
  stage2Model: null,
  sdkConfigEnabled: true,
  sdkConfigUpdatedAt: null,
  byokAnthropicConfigured: false,
  byokOpenaiConfigured: false,
  byokFirecrawlConfigured: false,
  byokKeysConfigured: 0,
  byokKeysPassing: 0,
  byokKeysFailing: 0,
  byokKeysUntested: 0,
  byokKeysExpiring: 0,
  autofixEnabled: false,
}

const FRESH: Fixture = {
  stats: { ...STATS_BASE, projectName: 'my-new-app', slackConfigured: false, slackCanPost: false, sentryConfigured: false, githubRepoConfigured: false },
  settings: {},
}

const ESTABLISHED: Fixture = {
  stats: { ...STATS_BASE, projectName: 'lets-talk', slackConfigured: true, slackCanPost: true, sentryConfigured: true, githubRepoConfigured: true, autofixEnabled: true },
  settings: {
    slack_channel_id: 'C0123ABCDEF',
    slack_bot_token_ref_set: true,
    sentry_dsn: 'https://public@o0.ingest.sentry.io/1',
    sentry_webhook_secret_set: true,
    sentry_consume_user_feedback: true,
    supabase_project_ref: 'abcdefghijklmnopqrst',
    fix_branch_template: 'bugfix/MUSHI-{reportId}-{category}',
    stage1_confidence_threshold: 0.85,
    dedup_threshold: 0.82,
  },
}

/**
 * Ratchets: the counts after ADR 0069 (lower them when they drop). +2 controls
 * and +20 words on 2026-11-30 (ADR 0075): "Fixes waiting for review", the open-PR cap that
 * stops automatic fixes piling up faster than anyone reviews them. +3 controls
 * and +31 words on 2026-11-30 (ADR 0075 §5): the autonomy dial, one control
 * with three positions (Diagnose only / when I ask / confident diagnoses). It
 * replaces nothing on this page: before it, whether Mushi Mushi fixed bugs on its own
 * was a hidden side effect of the Integrations autofix switch.
 */
// +1 control and +9 words (2026-12-01): "Your app's web address" on General, the owner's direct
// ask (Screens refused 6 of 8 apps because no tab could store an address).
// +16 words (2026-12-01, U13): the "For every app" heading and its one line, which mark the
// account-wide tools (onboarding emails, the team Slack bot) that were already on General.
// +1 control and +16 words (2026-12-02, ADR 0093): "Two-step sign-in" in "For every app",
// one status line and one "Turn on" button. The console has no personal account page, and a
// team that requires two-step sign-in links here to set it up.
// +1 control (2026-12-05, Screens check "Disconnected Slack setup has no direct route"): "Connect
// Slack" in the Bug alerts row's empty action slot, only while Slack is not connected (words kept).
// +1 control (2026-12-07, console IA r13 "one job per view"): the Security tab. Security's setup
// (probe endpoint, live-test logins) moved here from the Security status page, which dropped its
// 24 form controls (check:status-forms).
const BUDGET = {
  fresh: { controls: 37, words: 394 },
  established: { controls: 37 },
}

// `byok`: the plan includes own AI keys (only the AI keys test turns it on; the budgets stay on Free).
const state = vi.hoisted(() => ({ fx: null as unknown as Fixture, byok: false, keys: [] as unknown[], project: null as string | null, role: 'owner', reload: vi.fn() }))
const pageData = (data: unknown) => ({ data, loading: false, error: null, errorCode: null, errorMessage: null, isValidating: false, lastFetchedAt: null, reload: vi.fn() })

function dataFor(path: string): unknown {
  const fx = state.fx
  if (path === '/v1/admin/settings/stats') return fx.stats
  if (path === '/v1/admin/settings') return fx.settings
  if (path === '/v1/admin/byok/keys') return { keys: state.keys, legacyKeys: [], sharing: null, universal: null }
  // A new app starts at "Diagnose only" (ADR 0075 §5); an owner may change it.
  // Nobody has linked a Slack account (ADR 0093): the card has nothing to manage.
  if (path === '/v1/admin/slack/links') return { links: [] }
  if (path === `/v1/admin/projects/${PROJECT}/autofix`) return { autofix_enabled: false, autofix_mode: 'diagnose_only', can_toggle: true }
  return null
}

vi.mock('../lib/usePageData', () => ({
  usePageData: (path: string | null) =>
    path === '/v1/admin/settings/stats' && !state.fx.stats
      ? { ...pageData(null), error: 'The server had a problem. (DB_ERROR)', errorCode: 'DB_ERROR', errorMessage: 'The server had a problem.', reload: state.reload }
      : pageData(path ? dataFor(path) : null),
}))
vi.mock('../lib/supabase', () => ({
  apiFetch: vi.fn(async (path: string) => ({ ok: true, data: dataFor(path) })),
  apiFetchMutate: vi.fn(async () => ({ ok: true, data: null })),
  invalidateApiCache: () => {},
  supabase: {
    auth: {
      getSession: async () => ({ data: { session: null } }),
      // A brand-new account has no authenticator app yet (two-step card, ADR 0093).
      mfa: {
        listFactors: async () => ({ data: { all: [], totp: [] }, error: null }),
        getAuthenticatorAssuranceLevel: async () => ({ data: { currentLevel: 'aal1', nextLevel: 'aal1' }, error: null }),
      },
    },
  },
}))
vi.mock('../lib/useSetupStatus', () => ({
  useSetupStatus: () => ({ activeProject: { project_name: state.fx.stats?.projectName, project_slug: state.fx.stats?.projectName } }),
  invalidateSetupStatus: () => {},
}))
// A builder on the Free plan: no own-key pool, not staff.
vi.mock('../lib/useEntitlements', async (importOriginal) => ({
  // The AI keys tab reads isByokLocked from the real module.
  ...(await importOriginal<object>()),
  useEntitlements: () => ({ canEditProject: state.role !== 'viewer', projectRole: state.role, has: (flag: string) => state.byok && flag === 'byok', isOperator: false, isSuperAdmin: false, loading: false, planName: state.byok ? 'Studio' : 'Free' }),
}))
vi.mock('../components/ProjectSwitcher', () => ({ useActiveProjectId: () => state.project }))
vi.mock('../lib/realtime', () => ({ useRealtimeReload: () => ({ channelState: 'idle' }) }))
vi.mock('../lib/pageContext', () => ({ usePublishPageContext: () => {} }))
vi.mock('../lib/copy', () => ({ usePageCopy: () => null }))
vi.mock('../lib/toast', () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }) }))
vi.mock('../components/PagePosture', () => ({
  POSTURE_PRIORITY: { status: 0, nudge: 5, recommended: 10, heroOrSnapshot: 20, guide: 30 },
  PagePosture: ({ slots }: { slots: Array<{ show?: boolean; children: ReactNode }> }) =>
    createElement('div', null, ...slots.filter((s) => s.show !== false).map((s) => s.children)),
}))

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const CONTROLS = 'a[href], button, [role="button"], [role="radio"], [role="tab"], input, select, textarea, summary'

function measure(el: Element) {
  const words: string[] = []
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
  for (let n = walker.nextNode(); n; n = walker.nextNode()) words.push(...(n.textContent ?? '').split(/\s+/).filter(Boolean))
  return {
    controls: el.querySelectorAll(CONTROLS).length,
    words: words.length,
    tabs: el.querySelectorAll('[role="radio"], [role="tab"]').length,
  }
}

describe('Settings control budget (ADR 0069)', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    globalThis.ResizeObserver ??= class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver
    window.matchMedia ??= ((query: string) => ({
      matches: true,
      media: query,
      onchange: null,
      addEventListener() {},
      removeEventListener() {},
      addListener() {},
      removeListener() {},
      dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia
    Element.prototype.scrollIntoView ??= function scrollIntoView() {}
    try { localStorage.clear() } catch { /* no storage */ }
    state.byok = false
    state.keys = []
    state.project = PROJECT
    state.role = 'owner'
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  async function mountSettings(fx: Fixture, entry = '/settings') {
    state.fx = fx
    const { SettingsPage } = await import('./SettingsPage')
    await act(async () => {
      root.render(createElement(MemoryRouter, { initialEntries: [entry] }, createElement(SettingsPage)))
    })
    for (let i = 0; i < 8; i += 1) await act(async () => { await Promise.resolve() })
    return measure(container)
  }

  const ADVANCED = ['slack-webhook', 'error-tracking', 'supabase', 'bug-sorting', 'daily-limits', 'widget']

  // Before (2026-11-24, same fixture, whole DOM): 61 controls, 615 words, 6 tabs.
  it('a brand-new app: General leads with bug alerts, the rest in a closed Advanced group', async () => {
    const m = await mountSettings(FRESH)
    console.log('[settings-budget] fresh', JSON.stringify(m))
    expect(container.querySelector('#slack')).not.toBeNull()
    for (const id of ADVANCED) expect(container.querySelector(`#${id}`), id).toBeNull()
    expect(container.querySelector('[data-testid="settings-advanced-toggle"]')?.getAttribute('aria-expanded')).toBe('false')
    expect(m.controls).toBeLessThanOrEqual(BUDGET.fresh.controls)
    expect(m.words).toBeLessThanOrEqual(BUDGET.fresh.words)
  })

  // Before (2026-11-24, same fixture, whole DOM): 63 controls, 636 words, 6 tabs.
  it('an established app: saved Sentry and Supabase stay one click away', async () => {
    const m = await mountSettings(ESTABLISHED)
    console.log('[settings-budget] established', JSON.stringify(m))
    for (const id of ADVANCED) expect(container.querySelector(`#${id}`), id).toBeNull()
    expect(m.controls).toBeLessThanOrEqual(BUDGET.established.controls)
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="settings-advanced-toggle"]')!.click()
    })
    for (const id of ADVANCED) expect(container.querySelector(`#${id}`), id).not.toBeNull()
  })

  // mushi-report cb83f73a: an unsaved edit stayed on screen after switching apps, and Save wrote it to the other app.
  it('drops an unsaved edit when the app is switched, so it cannot be saved onto the other app', async () => {
    await mountSettings(ESTABLISHED)
    const budget = () => container.querySelector<HTMLInputElement>('#spend-limit-monthly_llm_budget_usd')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(budget(), '75')
      budget().dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(budget().value).toBe('75')
    state.project = '55555555-5555-4555-8555-555555555555'
    await mountSettings(ESTABLISHED)
    expect(budget().value).toBe('')
  })

  // mushi-report e412e270: with no app, Settings was one "No apps yet" and passkeys, two-step sign-in
  // and the display settings could not be reached.
  it('with no app, the account and display settings still open', async () => {
    state.project = null
    await mountSettings(FRESH)
    const tabs = [...container.querySelectorAll('[data-testid="settings-tab-strip"] [role="tab"]')].map((t) => t.textContent)
    expect(tabs).toEqual([SETTINGS_TAB_LABELS.general, SETTINGS_TAB_LABELS.security, SETTINGS_TAB_LABELS.display])
    expect(container.querySelector('[data-testid="no-app-state"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="settings-account-wide"]')).not.toBeNull()
    // It spoke of a banner and of tabs that are not there without an app.
    expect(container.textContent).not.toContain('The banner says')
    for (const [entry, found] of [['/settings?tab=security', /Your authenticator app/], ['/settings?tab=display', /Display/]] as const) {
      await act(async () => root.unmount())
      root = createRoot(container)
      await mountSettings(FRESH, entry)
      expect(container.querySelector('[role="tabpanel"]')?.textContent, entry).toMatch(found)
      expect(container.querySelector('[data-testid="no-app-state"]'), entry).toBeNull()
    }
  })

  // The whole page was replaced by "Couldn't load your settings" when only its summary failed.
  it('without its summary, every tab still opens and nothing states an empty default', async () => {
    const unread: Fixture = { stats: null, settings: ESTABLISHED.settings }
    for (const [entry, found] of [['/settings', '#web-address'], ['/settings?tab=sdk', '#connection'], ['/settings?tab=display', '#sidebar-pages']] as const) {
      await mountSettings(unread, entry)
      expect(container.querySelector(found), entry).not.toBeNull()
      expect(container.querySelectorAll('[data-testid="settings-tab-strip"] [role="tab"]').length, entry).toBe(7)
      expect(container.querySelector('[data-testid="settings-tab-strip"]')?.textContent, entry).not.toMatch(/\d/)
      expect(container.textContent, entry).not.toMatch(/widget is off|cannot be sent yet|Connect Slack|Couldn't load/)
      expect(container.querySelector('[data-testid="numbers-unread"]')?.textContent, entry).toMatch(/Could not read what still needs you on these tabs\.\s*Retry/)
      await act(async () => root.unmount())
      root = createRoot(container)
    }
    await mountSettings(unread)
    await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="numbers-unread"] button')!.click())
    expect(state.reload).toHaveBeenCalledOnce()
  })

  it('opens Advanced when a link points into it', async () => {
    await mountSettings(ESTABLISHED, '/settings#supabase')
    expect(container.querySelector('#supabase')).not.toBeNull()
  })

  // Owner, 2026-12-30: "how do i access the one prompt configurator ... i dont see it anywhere" (from the AI keys tab).
  it('every tab has the way to the one prompt setup, for owners and admins with an app', async () => {
    const door = () => container.querySelector('[data-testid="settings-one-prompt"] a')
    const fresh = async (entry: string) => {
      await act(async () => root.unmount())
      root = createRoot(container)
      await mountSettings(ESTABLISHED, entry)
    }
    for (const tab of Object.keys(SETTINGS_TAB_LABELS)) {
      await fresh(`/settings?tab=${tab}`)
      expect(door()?.textContent, tab).toBe('Set up or fix with one prompt')
      expect(door()?.getAttribute('href'), tab).toBe('/onboarding?tab=prompt')
      // Never the page's filled button (ADR 0099).
      expect(door()?.getAttribute('data-button-strength'), tab).not.toBe('main')
    }
    for (const role of ['member', 'viewer']) {
      state.role = role
      await fresh('/settings')
      expect(door(), role).toBeNull()
    }
    state.role = 'owner'
    state.project = null
    await fresh('/settings')
    expect(door()).toBeNull()
  })

  // MB-013: an old /marketplace link lands here (lib/retiredPages.tsx), and only then says where plugins went.
  it('tells someone who followed an old Plugins link that plugins install through the API', async () => {
    await mountSettings(ESTABLISHED, '/settings?retired=plugins')
    const line = container.querySelector('[data-testid="settings-retired-plugins"]')
    expect(line?.textContent).toContain('Plugins are installed through the API for now')
    expect(line?.querySelector('a')?.getAttribute('href')).toMatch(/\/plugins$/)
    await act(async () => root.unmount())
    root = createRoot(container)
    await mountSettings(ESTABLISHED)
    expect(container.querySelector('[data-testid="settings-retired-plugins"]')).toBeNull()
  })

  // ADR 0118 named Settings › AI keys for the comprehension guard; ADR 0131 N4
  // keeps its sidebar badge to keys that need a decision (never saved keys).
  it('the AI keys tab reads: no sentence twice, no raw id, no off-vocabulary status word', async () => {
    state.byok = true
    const key = (id: string, provider: string, hint: string, test: 'ok' | 'failed') => ({
      id, provider_slug: provider, label: null, priority: 0, status: 'active', key_hint: hint, key_fingerprint: id, base_url: null,
      test_status: test, last_tested_at: '2026-12-05T00:00:00Z', last_used_at: null, cooldown_until: null, created_at: '2026-11-01T00:00:00Z', scope: 'project',
    })
    for (const [fx, keys] of [[FRESH, []], [ESTABLISHED, [key('k1', 'anthropic', 'sk-ant-…QW7A', 'ok'), key('k2', 'openai', 'sk-proj-…NYIA', 'failed')]]] as const) {
      state.keys = [...keys]
      await mountSettings(fx, '/settings?tab=byok')
      // The key rows, not the Free-plan upgrade prompt.
      if (keys.length > 0) expect(container.textContent).toContain('NYIA')
      expect(comprehensionProblems(container), String(fx.stats?.projectName)).toEqual([])
      await act(async () => root.unmount())
      root = createRoot(container)
    }
  })
})
