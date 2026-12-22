/**
 * FILE: packages/server/src/__tests__/signal-heat.test.ts
 * PURPOSE: The Signals tab's 30-day strip per screen (owner's North Star UI spec, 2026-12-14,
 *          §3.5, G4, G10, T10; _shared/signal-heat.ts, GET /v1/admin/signals/heat).
 *
 * What it proves: a screen is measured only by a visit the web SDK watched (a quiet Sentry day is
 * never "measured, none"); a watched visit that found a rage click is a signal, so a watched day
 * with one is never grey; a guess that left the 14-day list (expired, dismissed, promoted) still
 * counts its day; code-audit findings, which name files, get their own row; the read is two
 * indexed reads with no status or lane filter, and a failed read is null, never empty.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { makeFakeDb } from './__stubs__/fake-supabase.ts'
import { buildSignalHeat, HEAT_DAYS, readSignalHeat, type HeatGuessRow, type HeatSessionRow } from '../../supabase/functions/_shared/signal-heat.ts'

const ROOT = resolve(__dirname, '../../supabase/functions')
const NOW = Date.parse('2026-12-14T12:00:00Z')
const at = (days: number, hour = 12) => new Date(NOW - days * 86_400_000 + (hour - 12) * 3_600_000).toISOString()
const hourOf = (iso: string) => new Date(Math.floor(Date.parse(iso) / 3_600_000) * 3_600_000).toISOString()

const session = (over: Partial<HeatSessionRow>): HeatSessionRow => ({ entry_route: '/fixes', started_at: at(1), rage_clicks: 0, ...over })
const guess = (over: Partial<HeatGuessRow>): HeatGuessRow => ({
  source: 'sentry',
  signal_kind: null,
  description: 'Rage click: 3x on button[Play] at /practice',
  url: 'https://android.glot-it-native.invalid/practice/',
  created_at: at(2),
  meta_source: null,
  ...over,
})

describe('buildSignalHeat', () => {
  it('measured comes only from visits whose SDK counts rage clicks; ids fold into the screen', () => {
    const heat = buildSignalHeat({
      sessions: [
        session({ entry_route: '/reports/17d139cb-8262-4eae-8036-d9e8100c3248', started_at: at(3) }),
        session({ entry_route: '/reports/0b1c2d3e-8262-4eae-8036-d9e8100c3248', started_at: at(2) }),
        // An SDK that does not count rage clicks watched nothing.
        session({ entry_route: '/screens', rage_clicks: null }),
      ],
      guesses: [],
    })
    expect(heat.windowDays).toBe(HEAT_DAYS)
    expect(heat.rows.map((r) => r.route)).toEqual(['/reports/:id'])
    expect(heat.rows[0]!.measured).toEqual([hourOf(at(3)), hourOf(at(2))])
    expect(heat.rows[0]!.signals).toEqual([])
  })

  it('a watched visit that found rage clicks is one signal, so that day is never "measured, none"', () => {
    const heat = buildSignalHeat({ sessions: [session({ rage_clicks: 4 }), session({ rage_clicks: 1 }), session({ rage_clicks: 0 })], guesses: [] })
    expect(heat.rows[0]!.measured).toEqual([hourOf(at(1))])
    expect(heat.rows[0]!.signals).toEqual([[hourOf(at(1)), 2]])
  })

  it('a Sentry guess marks its screen and day, but never makes the screen measured', () => {
    const heat = buildSignalHeat({ sessions: [], guesses: [guess({})] })
    expect(heat.rows).toEqual([{ kind: 'screen', route: '/practice', measured: [], signals: [[hourOf(at(2)), 1]] }])
  })

  it('rows leave, days stay (G10): guesses that left the 14-day list still count their days', () => {
    // The builder has no status, lane or expiry to filter on: a guess that arrived is a day.
    const heat = buildSignalHeat({
      sessions: [],
      guesses: [guess({ created_at: at(25) }), guess({ created_at: at(20) }), guess({ created_at: at(16) }), guess({ created_at: at(2) })],
    })
    const days = new Set(heat.rows[0]!.signals.map(([h]) => h.slice(0, 10)))
    expect(days.size).toBe(4)
  })

  it('code-audit findings get their own row; test and seed reports and non-guesses are left out', () => {
    const heat = buildSignalHeat({
      sessions: [],
      guesses: [
        guess({ source: 'code_audit', description: 'x', url: null }),
        guess({ source: 'code_audit', description: 'y', url: null, created_at: at(4) }),
        guess({ meta_source: 'admin_test_report' }),
        guess({ description: 'TypeError: x is undefined' }),
        guess({ signal_kind: 'web_vital', description: 'Poor INP: 624', url: 'https://kensaur.us/glot-it/settings' }),
        guess({ signal_kind: 'title_pattern', description: 'Gateway Timeout', url: null }),
      ],
    })
    expect(heat.rows.map((r) => [r.kind, r.route, r.signals.reduce((n, [, c]) => n + c, 0)])).toEqual([
      ['screen', '/glot-it/settings', 1],
      ['code_audit', null, 2],
      ['no_page', null, 1],
    ])
    expect(heat.rows.every((r) => r.kind === 'screen' || r.measured.length === 0)).toBe(true)
  })

  it('shows the screens with signals on the most days first and counts the rest', () => {
    const heat = buildSignalHeat({
      sessions: [session({ entry_route: '/quiet' }), session({ entry_route: '/also-quiet' })],
      guesses: [guess({ url: 'https://x.test/busy', created_at: at(1) }), guess({ url: 'https://x.test/busy', created_at: at(5) }), guess({ url: 'https://x.test/once' })],
      screensMax: 2,
    })
    expect(heat.rows.map((r) => r.route)).toEqual(['/busy', '/once'])
    expect(heat.moreScreens).toBe(2)
  })
})

describe('readSignalHeat', () => {
  const P = 'a0000000-0000-4000-8000-0000000000aa'
  const seed = () => ({
    end_user_sessions: [
      { project_id: P, entry_route: '/fixes', started_at: at(1), rage_clicks: 0, is_bot: false },
      { project_id: P, entry_route: '/fixes', started_at: at(1), rage_clicks: 0, is_bot: true },
      { project_id: P, entry_route: '/fixes', started_at: at(40), rage_clicks: 0, is_bot: false },
      { project_id: 'other', entry_route: '/fixes', started_at: at(1), rage_clicks: 2, is_bot: false },
    ],
    reports: [
      // Expired, dismissed and promoted guesses: all still count (G10).
      { project_id: P, source: 'sentry', signal_kind: null, description: 'Rage click: 3x on a', url: 'https://x.test/practice', created_at: at(20), lane: 'signal', status: 'new', signal_expired_at: at(6) },
      { project_id: P, source: 'sentry', signal_kind: null, description: 'Dead click: on b', url: 'https://x.test/practice', created_at: at(18), lane: 'signal', status: 'dismissed' },
      { project_id: P, source: 'sentry', signal_kind: null, description: 'rage tap: 3x on c', url: 'https://x.test/practice', created_at: at(16), lane: 'bug', status: 'classified', signal_promoted_at: at(10) },
      // A person's bug is not a guess.
      { project_id: P, source: 'widget', signal_kind: null, description: 'Rage click: but typed by a person', url: 'https://x.test/practice', created_at: at(3), lane: 'bug' },
    ],
  })

  it('reads the window for the apps in scope, bots left out, every guess that arrived whatever happened to it', async () => {
    const heat = await readSignalHeat(makeFakeDb(seed()) as never, [P], NOW)
    expect(heat!.rows.map((r) => [r.route, r.measured.length, r.signals.length])).toEqual([
      ['/practice', 0, 3],
      ['/fixes', 1, 0],
    ])
    expect(heat!.capped).toBe(false)
  })

  it('a failed read is null, never an empty strip', async () => {
    const db = makeFakeDb(seed(), { failRead: (t) => (t === 'reports' ? 'boom' : null) })
    expect(await readSignalHeat(db as never, [P], NOW)).toBeNull()
  })

  it('no apps: an empty strip, no read', async () => {
    expect(await readSignalHeat(makeFakeDb({}) as never, [], NOW)).toEqual({ windowDays: HEAT_DAYS, rows: [], moreScreens: 0, capped: false })
  })

  it('never filters on status, lane or expiry, and the route sits in api-more behind the console session', () => {
    const src = readFileSync(resolve(ROOT, '_shared/signal-heat.ts'), 'utf8')
    const reader = src.slice(src.indexOf('export async function readSignalHeat'))
    expect(reader).not.toMatch(/\.eq\('(status|lane)'|signal_expired_at|\.neq\(/)
    const route = readFileSync(resolve(ROOT, 'api/routes/signal-heat.ts'), 'utf8')
    expect(route).toMatch(/app\.get\('\/v1\/admin\/signals\/heat', jwtAuth/)
    expect(readFileSync(resolve(ROOT, 'api-more/index.ts'), 'utf8')).toMatch(/registerSignalHeatRoutes\(app\)/)
    expect(readFileSync(resolve(ROOT, 'api/index.ts'), 'utf8')).toContain("forwardToApiMore(['/v1/admin/signals/heat'])")
  })
})
