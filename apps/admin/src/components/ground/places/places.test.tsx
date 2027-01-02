// @vitest-environment jsdom
/**
 * FILE: apps/admin/src/components/ground/places/places.test.tsx
 * PURPOSE: The pictures over the inner pages draw only what was counted: a green sign or lamp stands for a check
 *          that ran and passed, a flag for a deploy that is listed, and the title says what the picture shows.
 */
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DeployRow, DeployTimelineData } from '../../releases/DeployTimeline'
import { resetGroundEntrance } from '../GroundBand'
import { failedCallLamps, HealthGround, healthLamps, healthTitle, layLamps } from './HealthGround'
import { signState } from './IntegrationsGround'
import { PointsGround } from './PointsGround'
import { ReleasesGround, dayLabels, flagPlaces } from './ReleasesGround'
import { changedAtSync, layBeds, skillBeds } from './SkillsGround'

let root: Root
let host: HTMLDivElement
const draw = (el: ReactNode) => act(() => root.render(<MemoryRouter>{el}</MemoryRouter>))
const text = (id: string) => host.querySelector(`[data-testid="${id}"]`)?.textContent ?? ''

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1200)
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(216)
  resetGroundEntrance()
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.restoreAllMocks()
})

const at = (day: number, hour = 3) => new Date(Date.UTC(2026, 11, day, hour)).toISOString()
const deploy = (day: number, ok = true, over: Partial<DeployRow> = {}): DeployRow => ({ commit: `c${day}${ok}`, at: at(day), ok, fixes: [], moreFixes: 0, ...over }) as DeployRow
const timeline = (deploys: DeployRow[], over: Partial<DeployTimelineData> = {}): DeployTimelineData => ({ deploys, moreDeploys: 0, windowDays: 30, notLiveYet: [], live: { commit: 'abcdef1234', version: null, at: at(28) }, ...over }) as DeployTimelineData

describe('What went live', () => {
  it('stands the flags in the order of the deploys, with a gap between two days and each day named once', () => {
    const places = flagPlaces([deploy(28), deploy(28, true, { commit: 'x' }), deploy(27)], 0, 500)
    expect(places.map((p) => p.row.commit)).toEqual(['c27true', 'x', 'c28true'])
    expect(places.filter((p) => p.day)).toHaveLength(2)
    expect(places[1]!.x - places[0]!.x).toBeGreaterThan(places[2]!.x - places[1]!.x)
  })
  // yen-yen, 2027-01-01: "30 Dec" and "1 Jan" were written over each other.
  it('never writes one day over the next, and always names the newest', () => {
    const named = dayLabels(flagPlaces([29, 28, 27, 26, 25].map((d) => deploy(d)), 0, 500))
    expect(named.at(-1)!.day).toBe('29 Dec')
    named.slice(1).forEach((d, i) => expect(d.x - named[i]!.x).toBeGreaterThan(50))
    expect(dayLabels([{ x: 0, day: '27 Dec' }, { x: 40, day: '28 Dec' }, { x: 75, day: '29 Dec' }]).map((d) => d.day)).toEqual(['27 Dec', '29 Dec'])
  })
  it('leaves out the oldest flags when there is no room, never the newest', () => {
    const places = flagPlaces(Array.from({ length: 40 }, (_, i) => deploy(28, true, { commit: `n${i}` })), 0, 100)
    expect(places.length).toBeLessThan(40)
    expect(places.at(-1)!.row.commit).toBe('n0')
  })
  it('says that the newest deploy failed and what people have instead', () => {
    draw(<ReleasesGround data={timeline([deploy(29, false), deploy(28)])} />)
    expect(text('releases-ground')).toContain('The newest deploy failed')
    expect(text('releases-ground')).toMatch(/People still have an earlier one, deployed .* \(abcdef1\)\./)
    expect(text('releases-ground')).toMatch(/1 went live.*1 failed/)
  })
  it('does not call it zero failures when the failed runs could not be read', () => {
    draw(<ReleasesGround data={timeline([deploy(28)], { unread: ['failed deploy runs'] })} />)
    expect(text('releases-ground')).toContain('– failed: not read')
    expect(text('releases-ground')).not.toMatch(/0 failed/)
    expect(host.querySelector('.ground-kenji')).toBeNull()
    draw(<ReleasesGround data={timeline([deploy(28)])} />)
    expect(text('releases-ground')).toContain('0 failed')
    expect(host.querySelector('.ground-kenji')).not.toBeNull()
  })
  it('says how many days it shows, the version seen in a bug report, and that an app has no live site', () => {
    draw(<ReleasesGround data={timeline([deploy(28)], { live: null, noLiveSite: true, seenInApp: { version: '1.4.0', at: at(28), seenIn: 'report' } })} />)
    expect(text('releases-ground')).toMatch(/This app has no live site.*A merged fix is done\..*Shown: the last 30 days\..*1\.4\.0 seen in a bug report/)
    expect(text('releases-ground')).not.toContain('No deploy seen yet')
  })
  it('is an empty field before the first deploy, with no count of failures', () => {
    draw(<ReleasesGround data={timeline([], { live: null, moreDeploys: 0 })} />)
    expect(text('releases-ground')).toContain('No deploy seen yet')
    expect(text('releases-ground')).toContain('Each deploy of your app plants a flag here.')
    expect(text('releases-ground')).not.toContain('failed')
  })
  it('counts the listed deploys and says how many it left out', () => {
    draw(<ReleasesGround data={timeline([deploy(28)], { moreDeploys: 85 })} />)
    expect(text('releases-ground')).toContain('Shown: the newest 1 of 86 in 30 days.')
  })
})

describe('Integrations', () => {
  const tile = (state: string, over = {}) => ({ view: { state, stale: false }, neverChecked: false, unread: false, ...over }) as unknown as Parameters<typeof signState>[0]
  it('lights a sign only for a check that ran and passed', () => {
    expect(signState(tile('working'))).toBe('on')
    expect(signState(tile('working', { neverChecked: true }))).toBe('dark')
    expect(signState(tile('working', { unread: true }))).toBe('dark')
    expect(signState(tile('working', { view: { state: 'working', stale: true } }))).toBe('dark')
    expect(signState(tile('attention'))).toBe('broken')
    expect(signState(tile('paused'))).toBe('dark')
    expect(signState(tile('not_connected'))).toBe('off')
  })
})

describe('Health', () => {
  const fn = (calls: number, errors: number) => ({ calls, errors }) as never
  it('puts what has errors first, and does not light a job nobody read', () => {
    const lamps = healthLamps(null, undefined, { api: fn(100, 5), rag: fn(10, 1), idle: fn(0, 0) })
    expect(lamps.map((l) => [l.name, l.state])).toEqual([['Code search', 'failed'], ['Api', 'ok']])
    expect(healthLamps(null, {}, {}).every((l) => l.state === 'unread')).toBe(true)
  })
  it('names in its title what the lamps show, and what waits as something else', () => {
    const ok = { id: 'a', name: 'rag', state: 'ok' as const }
    const bad = { id: 'b', name: 'mistake clusterer', state: 'failed' as const }
    expect(healthTitle([ok], 0)).toBe('Everything is running')
    expect(healthTitle([ok], 1)).toBe('All jobs run. One thing needs you')
    expect(healthTitle([bad, ok], 1)).toBe('Mistake clusterer has errors')
    expect(healthTitle([bad, { ...bad, id: 'c', state: 'late' }, ok], 0)).toBe('2 of 3 jobs have a problem')
  })
  it('calls nothing running that nobody read', () => {
    const lamp = (state: 'ok' | 'unread' | 'off') => ({ id: state, name: state, state })
    expect(healthTitle([lamp('ok')], 1, true)).toBe('The scheduled jobs could not be read')
    expect(healthTitle([lamp('unread'), lamp('unread')], 1)).toBe('No job has run yet')
    expect(healthTitle([lamp('ok'), lamp('unread'), lamp('off')], 1)).toBe('1 of 2 are working')
    expect(healthTitle([lamp('ok'), lamp('off')], 0)).toBe('Everything is running')
  })
  it('gives a red kind of AI call its row in the list, and a red job none: it has one', () => {
    const lamps = healthLamps(null, undefined, { rag: fn(10, 1), api: fn(100, 0) })
    expect(failedCallLamps(lamps, '24h').map((p) => p.title)).toEqual(['Code search: 1 of 10 AI calls failed'])
    expect(failedCallLamps([{ id: 'j', name: 'job', state: 'failed' }], '24h')).toEqual([])
  })
  it('gives a rare kind that always fails its lamp and its row, however many kinds are busier', () => {
    const busy = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`kind-${i}`, fn(100 - i, 0)]))
    const lamps = healthLamps(null, {}, { ...busy, 'fix-worker': fn(2, 2) })
    expect(lamps[0]).toMatchObject({ id: 'fix-worker', state: 'failed' })
    expect(failedCallLamps(lamps, '24h', 500)).toMatchObject([{ title: 'Auto-fix: 2 of 2 AI calls failed', detail: 'Among the newest 500 calls of the last 24h.', tone: 'danger' }])
    const wide = layLamps(lamps, 1190)
    expect(wide.named).toBe(true)
    expect(wide.rest).toHaveLength(16)
    draw(<HealthGround lamps={lamps} title="Fix worker has errors" />)
    expect(text('health-ground')).toContain(`${lamps.length - 16} more, not drawn`)
  })
  it('shows the failed AI calls of a scheduled job on its own lamp, and one failed call as a warning', () => {
    const lamps = healthLamps(null, { 'judge-batch': { lastRun: new Date().toISOString(), lastStatus: 'success' } } as never, { 'judge-batch': fn(4, 1) })
    expect(lamps[0]).toMatchObject({ id: 'judge-batch', state: 'failed', calls: { errors: 1, of: 4 } })
    expect(failedCallLamps(lamps, '24h')).toMatchObject([{ tone: 'warn' }])
  })
  it('folds a provider outage into four rows', () => {
    const all = healthLamps(null, {}, Object.fromEntries(Array.from({ length: 25 }, (_, i) => [`kind-${i}`, fn(4, 4)])))
    const rows = failedCallLamps(all, '24h')
    expect(rows).toHaveLength(4)
    expect(rows[3]!.title).toBe('AI calls of 22 more kinds failed')
  })
  it('hangs what needs somebody large and apart from the others, and loses none on a wide screen', () => {
    const lamps = Array.from({ length: 88 }, (_, i) => ({ id: `j${i}`, name: `job ${i}`, state: i < 2 ? 'failed' as const : 'ok' as const }))
    const wide = layLamps(lamps, 1190)
    expect(wide.large.map((l) => l.id)).toEqual(['j0', 'j1'])
    expect(wide.large.length + wide.rest.length).toBe(88)
    expect(wide.step).toBeGreaterThanOrEqual(24)
    const phone = layLamps(lamps, 380)
    expect(phone.large).toHaveLength(1)
    expect(phone.rows).toBeLessThanOrEqual(3)
  })
  it('draws one lamp for each, also when they are too many to name', () => {
    draw(<HealthGround lamps={Array.from({ length: 40 }, (_, i) => ({ id: `j${i}`, name: `job ${i}`, state: 'ok' }))} title="Everything is running" />)
    expect(host.querySelectorAll('.ground-land .ground-lamp')).toHaveLength(40)
    expect(host.querySelectorAll('.ground-lamp-name')).toHaveLength(0)
  })
})

describe('Agent skills', () => {
  it('gives every plant its place above the dark soil, on a phone too', () => {
    const skills = Object.entries({ audit: 34, enhance: 25, plan: 23, workflow: 22, cursor: 12, design: 11, test: 8, docs: 6, core: 38 }).flatMap(([category, n]) => Array.from({ length: n }, () => ({ category })))
    for (const w of [320, 390, 768, 1200]) {
      const { beds, size, up } = layBeds(skills, w, 235)
      expect(beds.reduce((n, b) => n + b.skills.length, 0)).toBe(179)
      for (const b of beds) expect(2 + (Math.ceil(b.skills.length / b.cols) - 1) * 21 * size).toBeLessThanOrEqual(up - 14)
    }
  })

  it('makes a bed per kind, the largest first, and puts the smallest together when there is no room', () => {
    const skills = ['a', 'a', 'a', 'b', 'b', 'c', 'd'].map((category) => ({ category }))
    expect(skillBeds(skills, 1200).map((b) => [b.kind, b.skills.length])).toEqual([['a', 3], ['b', 2], ['c', 1], ['d', 1]])
    expect(skillBeds(skills, 170).map((b) => [b.kind, b.skills.length])).toEqual([['a', 3], ['other', 4]])
  })
  it('counts as changed only what the last sync wrote', () => {
    const rows = [{ source_id: 's', updated_at: at(28, 3) }, { source_id: 's', updated_at: at(28, 1) }, { source_id: 'other', updated_at: at(28, 3) }]
    const sync = (synced: number, unchanged: number) => [{ id: 's', last_synced_at: at(28, 3), last_sync_stats: { synced, unchanged } }]
    expect(changedAtSync(rows, sync(1, 1))).toEqual([rows[0]])
    // A second sync a minute later that wrote nothing, a full one that wrote all, and none at all.
    expect(changedAtSync(rows, sync(0, 2))).toEqual([])
    // A retry five minutes after a sync that wrote the rest: only its own one.
    const first = new Date(Date.parse(at(28, 3)) - 5 * 60_000).toISOString()
    const retried = [{ source_id: 's', updated_at: first }, rows[0]!, { source_id: 's', updated_at: first }]
    expect(changedAtSync(retried, sync(1, 2))).toEqual([rows[0]])
    expect(changedAtSync(rows, sync(2, 0))).toEqual([])
    expect(changedAtSync(rows, [])).toEqual([])
  })
})

describe('Thank-you points', () => {
  const steps = (people: number[]) => people.map((n, i) => ({ slug: `t${i}`, name: `Step ${i}`, points: i * 100, people: n }))
  it('stands one figure for each person on their step', () => {
    draw(<PointsGround steps={steps([3, 0, 1])} title="One person has climbed" />)
    expect(host.querySelectorAll('.ground-land .ground-bug')).toHaveLength(4)
    expect(host.textContent).not.toContain('One figure is')
  })
  it('lets one figure stand for several on a full step, and says so', () => {
    draw(<PointsGround steps={steps([311, 6])} title="6 people have climbed" />)
    expect(host.querySelectorAll('.ground-land .ground-bug').length).toBeLessThan(100)
    expect(host.textContent).toMatch(/One figure is up to \d+ people\./)
  })
})
