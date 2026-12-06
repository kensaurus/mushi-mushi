/**
 * FILE: apps/admin/src/lib/apiFetchTabTeam.test.ts
 * PURPOSE: UW-3 (user-walk, 2026-12-06). A tab keeps the team it is on when another tab of the
 *          same browser switches team. The active team lives in localStorage, which every tab
 *          shares. A team switch in tab 2 (its `storage` event) used to re-scope tab 1: tab 1's
 *          next requests left with tab 2's X-Mushi-Org-Id and the whole page became
 *          "Project not found (PROJECT_NOT_FOUND)". Retry kept failing, because the team gate
 *          remembered it had already checked this project. When tab 1 did switch back, it wrote
 *          the shared store, tab 2 switched back in turn, and both tabs stacked
 *          "Switched to team ..." toasts.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    auth: {
      getSession: () =>
        Promise.resolve({ data: { session: { access_token: 'test-token', expires_at: 9_999_999_999 } } }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }),
    },
  }),
}))

vi.mock('@sentry/react', () => ({
  addBreadcrumb: vi.fn(),
  captureException: vi.fn(),
  captureMessage: vi.fn(),
}))

vi.mock('./env', () => ({
  RESOLVED_SUPABASE_URL: 'http://supabase.local',
  RESOLVED_SUPABASE_ANON_KEY: 'anon',
  RESOLVED_API_URL: 'http://api.local',
}))

const ORG_KENJI = '11111111-1111-4111-8111-111111111111'
const ORG_PERSONAL = '22222222-2222-4222-8222-222222222222'
const NEW_APP = '44444444-4444-4444-8444-444444444444'
const SBC_APP = '55555555-5555-4555-8555-555555555555'
const TEAM_OF: Record<string, string> = { [NEW_APP]: ORG_PERSONAL, [SBC_APP]: ORG_KENJI }
const KEY = 'mushi:active_org_id'

type Call = { url: string; org: string | undefined }

/** The API: a request for NEW_APP succeeds only under its own team, like the real one. */
function api(calls: Call[]) {
  return vi.fn(async (url: string, init?: RequestInit) => {
    const headers = (init?.headers ?? {}) as Record<string, string>
    calls.push({ url, org: headers['X-Mushi-Org-Id'] })
    const body = url.endsWith('/v1/admin/workspace/projects')
      ? {
          ok: true,
          data: {
            teams: [
              { id: ORG_KENJI, name: 'kenji', role: 'admin', isPersonal: false },
              { id: ORG_PERSONAL, name: 'Personal workspace', role: 'owner', isPersonal: true },
            ],
            projects: [
              { id: NEW_APP, name: 'lazycow-studio', organizationId: ORG_PERSONAL },
              { id: SBC_APP, name: 'Solo Boss', organizationId: ORG_KENJI },
            ],
          },
        }
      : headers['X-Mushi-Org-Id'] === TEAM_OF[headers['X-Mushi-Project-Id'] ?? '']
        ? { ok: true, data: { fine: true } }
        : { ok: false, error: { code: 'PROJECT_NOT_FOUND', message: 'Project not found' } }
    return new Response(JSON.stringify(body), {
      status: body.ok ? 200 : 404,
      headers: { 'Content-Type': 'application/json' },
    })
  })
}

async function freshModules() {
  vi.resetModules()
  const supabase = await import('./supabase')
  const activeOrg = await import('./activeOrg')
  const crossTeam = await import('./crossTeamProject')
  return { ...supabase, ...activeOrg, ...crossTeam }
}

/** What another tab's team switch looks like from this tab: the shared value changes, then `storage`. */
function otherTabSwitchesTo(orgId: string) {
  const oldValue = window.localStorage.getItem(KEY)
  window.localStorage.setItem(KEY, orgId)
  window.dispatchEvent(new StorageEvent('storage', { key: KEY, oldValue, newValue: orgId }))
}

describe('a tab keeps its team when another tab switches team (UW-3)', () => {
  beforeEach(() => {
    vi.unstubAllGlobals()
    window.localStorage.clear()
    window.history.replaceState({}, '', '/')
  })

  it("keeps sending this tab's team after another tab switches, and does not switch back or toast", async () => {
    const calls: Call[] = []
    vi.stubGlobal('fetch', api(calls))
    const m = await freshModules()
    m.setActiveOrgIdSnapshot(ORG_PERSONAL)
    m.rememberTeamProject(ORG_PERSONAL, NEW_APP)
    window.history.replaceState({}, '', `/onboarding?project=${NEW_APP}&org=${ORG_PERSONAL}`)
    const toasts: unknown[] = []
    const onSwitch = (e: Event) => toasts.push((e as CustomEvent).detail)
    window.addEventListener(m.TEAM_AUTO_SWITCH_EVENT, onSwitch)
    try {
      otherTabSwitchesTo(ORG_KENJI)
      const res = await m.apiFetch('/v1/admin/activation?project_id=' + NEW_APP)
      expect(res.ok).toBe(true)
      expect(calls.map((c) => c.org)).toEqual([ORG_PERSONAL])
      expect(m.getActiveOrgIdSnapshot()).toBe(ORG_PERSONAL)
      // No fight over the shared value: the other tab keeps the team it chose, and no toast.
      expect(window.localStorage.getItem(KEY)).toBe(ORG_KENJI)
      expect(toasts).toEqual([])
    } finally {
      window.removeEventListener(m.TEAM_AUTO_SWITCH_EVENT, onSwitch)
    }
  })

  it('a deep link resolved once still answers under its team after another tab switches', async () => {
    const calls: Call[] = []
    vi.stubGlobal('fetch', api(calls))
    const m = await freshModules()
    m.setActiveOrgIdSnapshot(ORG_KENJI)
    window.history.replaceState({}, '', `/onboarding?project=${NEW_APP}`)
    // First request: the gate reads the directory and moves this tab to Personal workspace.
    expect((await m.apiFetch('/v1/admin/a')).ok).toBe(true)
    otherTabSwitchesTo(ORG_KENJI)
    const res = await m.apiFetch('/v1/admin/b')
    expect(res.ok).toBe(true)
    expect(calls.filter((c) => c.url.endsWith('/v1/admin/b')).map((c) => c.org)).toEqual([ORG_PERSONAL])
  })

  it('Retry after PROJECT_NOT_FOUND re-resolves the team instead of failing the same way', async () => {
    const calls: Call[] = []
    vi.stubGlobal('fetch', api(calls))
    const m = await freshModules()
    m.setActiveOrgIdSnapshot(ORG_KENJI)
    window.history.replaceState({}, '', `/onboarding?project=${NEW_APP}`)
    expect((await m.apiFetch('/v1/admin/a')).ok).toBe(true)
    // Something in this same tab puts the old team back (the other UW-3 hypothesis).
    m.setActiveOrgIdSnapshot(ORG_KENJI)
    const failed = await m.apiFetch('/v1/admin/b')
    expect(failed.ok).toBe(false)
    expect(failed.error?.code).toBe('PROJECT_NOT_FOUND')
    const retried = await m.apiFetch('/v1/admin/b')
    expect(retried.ok).toBe(true)
    expect(calls.filter((c) => c.url.endsWith('/v1/admin/b')).map((c) => c.org)).toEqual([ORG_KENJI, ORG_PERSONAL])
  })

  // Second repro (repo-hygiene): /pipeline?project=<Solo Boss>, a kenji app, opened while the
  // shared team was Personal workspace (another tab). It rendered blank under five stacked
  // "Switched to team kenji" toasts: each time the other tab handed the team back, this tab
  // switched again. Now it switches once, keeps kenji, and every request answers.
  it('a deep link into another team switches once, then keeps that team while the other tab works', async () => {
    const calls: Call[] = []
    vi.stubGlobal('fetch', api(calls))
    const m = await freshModules()
    await m.readProjectDirectory() // this browser has seen both apps before
    m.setActiveOrgIdSnapshot(ORG_PERSONAL)
    calls.length = 0
    window.history.replaceState({}, '', `/pipeline?project=${SBC_APP}`)
    const switches: unknown[] = []
    const onSwitch = (e: Event) => switches.push((e as CustomEvent).detail)
    window.addEventListener(m.TEAM_AUTO_SWITCH_EVENT, onSwitch)
    try {
      const first = await Promise.all([1, 2, 3, 4, 5].map((i) => m.apiFetch(`/v1/admin/pipeline/${i}`)))
      expect(first.every((r) => r.ok)).toBe(true)
      // The other tab (still on Personal workspace) writes its team back, twice.
      otherTabSwitchesTo(ORG_PERSONAL)
      otherTabSwitchesTo(ORG_PERSONAL)
      const later = await Promise.all([6, 7].map((i) => m.apiFetch(`/v1/admin/pipeline/${i}`)))
      expect(later.every((r) => r.ok)).toBe(true)
      expect(calls.every((c) => c.org === ORG_KENJI)).toBe(true)
      expect(switches).toEqual([{ teamId: ORG_KENJI, teamName: 'kenji', projectId: SBC_APP }])
    } finally {
      window.removeEventListener(m.TEAM_AUTO_SWITCH_EVENT, onSwitch)
    }
  })

  it('the "Switched to team" toast is claimed once per team and app (both header switchers listen)', async () => {
    const m = await freshModules()
    const d = { teamId: ORG_KENJI, projectId: SBC_APP }
    expect(m.claimSwitchAnnouncement(d, 1_000)).toBe(true)
    expect(m.claimSwitchAnnouncement(d, 1_500)).toBe(false)
    expect(m.claimSwitchAnnouncement({ teamId: ORG_PERSONAL, projectId: NEW_APP }, 1_600)).toBe(true)
    expect(m.claimSwitchAnnouncement(d, 40_000)).toBe(true)
  })

  it("a tab that never chose a team still follows the other tab's switch", async () => {
    vi.stubGlobal('fetch', api([]))
    const m = await freshModules()
    window.localStorage.setItem(KEY, ORG_PERSONAL)
    otherTabSwitchesTo(ORG_KENJI)
    expect(m.getActiveOrgIdSnapshot()).toBe(ORG_KENJI)
  })
})
