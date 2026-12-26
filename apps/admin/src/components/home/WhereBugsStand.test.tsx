// @vitest-environment jsdom
/**
 * FILE: apps/admin/src/components/home/WhereBugsStand.test.tsx
 * PURPOSE: The numbers under Home's picture count what the pages they open count, and a mark stands for
 *          one bug or says for how many.
 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { HomeRelease } from '../../lib/projectHome'
import type { PromiseHealthData } from '../../lib/promiseHealth'
import { WhereBugsStand } from './WhereBugsStand'

const station = (id: HomeRelease['stations'][number]['id'], count: number, stuck = 0) => ({ id, label: id, count, stuck, failed: 0, reverts: 0 })
const release = (over: Partial<HomeRelease> = {}): HomeRelease => ({
  stations: [station('waiting', 57), station('fix', 5, 1), station('ci', 2), station('train', 2), station('merged', 4), station('deployed', 9)],
  train: null, lastDeploy: null, waitingError: null, fixing: 5,
  waiting: { counts: { critical: 8, high: 16, medium: 22, low: 11, unrated: 0 }, total: 57 },
  ...over,
})
const PROMISES = {
  promises: [{ promise: 'N4', state: 'ok', measured: 1, total: 1, metrics: [{ id: 'confirmed_after_ship', windowDays: 30, detail: { confirmed: 9, not_seen: 5, no_chance: 6, came_back: 0 } }] }],
} as unknown as PromiseHealthData

let root: Root
let host: HTMLDivElement
const show = (r: HomeRelease) => act(() => root.render(
  <MemoryRouter><WhereBugsStand section={{ status: 'ok', data: r, connect: null, error: null }} promises={PROMISES} projectId="p1" /></MemoryRouter>,
))
const text = () => host.textContent ?? ''
/** The place whose number and label read so, and what it opens. */
const place = (words: string) => [...host.querySelectorAll<HTMLAnchorElement>('[data-testid=home-way-numbers] a')].find((a) => a.textContent === words)?.getAttribute('href')
const marks = () => ({ lying: host.querySelectorAll('svg[role=img] path[transform]').length, rising: host.querySelectorAll('svg[role=img] circle.fill-fg').length })

describe('WhereBugsStand', () => {
  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    host = document.body.appendChild(document.createElement('div'))
    root = createRoot(host)
  })
  afterEach(() => {
    act(() => root.unmount())
    host.remove()
  })

  it('counts bugs like the tabs of the Bugs page, and names the fixes apart', () => {
    show(release())
    expect(place('57open bugs')).toBe('/reports?status=open')
    // Before 2026-12-25 this read "13 being fixed": the fixes, beside "Fixing 5" on Bugs.
    expect(place('5being fixed')).toBe('/reports?status=fixing')
    // The merged ones are not on the climb: their bugs stand under Live.
    expect(host.querySelector('[data-testid=home-way-fixes]')?.textContent).toBe('9 fixes on the way: 5 being written or reviewed, 2 in CI, 2 waiting to merge1 stuck')
    expect(marks()).toEqual({ lying: 57, rising: 5 })
    expect(text()).not.toContain('One mark is')
  })

  it.each([undefined, null])('draws no dot for bugs nobody counted (an older server, or a failed count: %s)', (fixing) => {
    show(release({ fixing }))
    expect(marks().rising).toBe(0)
    expect(text()).toContain('Not counted.')
    // The fixes keep their own line, in words.
    expect(host.querySelector('[data-testid=home-way-fixes]')?.textContent).toContain('9 fixes on the way')
  })

  it('groups the marks when there is no room for one each, and says so', () => {
    show(release({ waiting: { counts: { critical: 1, high: 99, medium: 180, low: 120, unrated: 0 }, total: 400 } }))
    const unit = Number(/One mark is up to (\d+) bugs\./.exec(text())?.[1])
    expect(unit).toBeGreaterThan(1)
    expect(marks().lying).toBe([1, 99, 180, 120].reduce((n, c) => n + Math.ceil(c / unit), 0))
  })

  it('draws a level line when no bug is open or being fixed', () => {
    show(release({ fixing: 0, waiting: { counts: { critical: 0, high: 0, medium: 0, low: 0, unrated: 0 }, total: 0 }, stations: [] }))
    expect(text()).toContain('No bug is open. Your app runs level.')
    expect(host.querySelector('path.fill-danger-muted')).toBeNull()
  })
})
