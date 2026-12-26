/**
 * @vitest-environment jsdom
 *
 * FILE: apps/admin/src/components/timeline/Timeline.test.tsx
 * PURPOSE: The Timeline's pure helpers and its two controls (ADR 0072):
 *          the comparison handle moves by keyboard (arrows 2 %, Shift 10 %,
 *          Home/End) and the rail picks a stop with the arrow keys.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { CompareSlider } from './CompareSlider'
import { TimelineRail, stopFixWords } from './TimelineRail'
import { defaultPair, formatCost, betterLine, judgeLine, newestReleaseId, reuseShare, scoreDelta, sliderStep, stopKind, stopPlaces, suggestVersion, type TimelinePoint } from '../../lib/timeline'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function point(over: Partial<TimelinePoint>): TimelinePoint {
  return {
    id: 'p',
    kind: 'release',
    at: '2026-11-20T00:00:00Z',
    label: '1.0.0',
    title: null,
    status: 'published',
    version: '1.0.0',
    runs: [],
    cost_usd: null,
    judged: 0,
    cached: 0,
    score: null,
    improved_screens: 0,
    reports_closed: 0,
    reports: [],
    baselines: 0,
    ...over,
  }
}

describe('timeline helpers', () => {
  it('formats cost honestly: nothing recorded, free, tiny, dollars', () => {
    expect(formatCost(null)).toBe('–')
    expect(formatCost(0)).toBe('$0')
    expect(formatCost(0.004)).toBe('<$0.01')
    expect(formatCost(0.4213)).toBe('$0.42')
    expect(formatCost(31.6)).toBe('$32')
  })

  it('says how many verdicts were model calls and how many were reused', () => {
    expect(judgeLine(0, 0)).toBeNull()
    expect(judgeLine(3, 9)).toBe('3 scored · 9 reused')
    expect(reuseShare(3, 9)).toBe(75)
    expect(reuseShare(0, 0)).toBeNull()
  })

  it('gives each kind of stop its own shape', () => {
    expect(stopKind(point({}))).toBe('out')
    expect(stopKind(point({ status: 'draft' }))).toBe('draft')
    expect(stopKind(point({ kind: 'unreleased' }))).toBe('unreleased')
    expect(stopKind(point({ kind: 'run', status: 'completed' }))).toBe('check')
    expect(stopKind(point({ kind: 'run', status: 'failed' }))).toBe('failed')
  })

  it('stands each stop at its date, a hotfix after the newer version it came after', () => {
    const at = (d: string) => ({ at: `2026-11-${d}T00:00:00Z` })
    // 1.0.1 (28th) was published after 1.3.0 (1st): the server lists it first, the line shows it last.
    const { x, order } = stopPlaces([at('28'), at('01'), at('10')], 1000, 50, 36)
    expect(order).toEqual([1, 2, 0])
    expect(x[1]).toBe(50)
    expect(x[0]).toBe(950)
    expect(x[2]).toBe(350)
  })

  it('keeps stops of one day apart, inside the line, and squeezes them only when there is no room', () => {
    const day = { at: '2026-11-20T00:00:00Z' }
    const last = stopPlaces([{ at: '2026-11-01T00:00:00Z' }, day, day, day], 500, 50, 40)
    expect(last.x).toEqual([50, 370, 410, 450])
    expect(stopPlaces([day, day, day], 160, 50, 40).x).toEqual([50, 80, 110])
    expect(stopPlaces([day], 500, 50, 40).x).toEqual([250])
    // An unreadable date stands at the start instead of nowhere.
    expect(stopPlaces([{ at: 'x' }, day, { at: '2026-11-21T00:00:00Z' }], 500, 50, 40).x.every(Number.isFinite)).toBe(true)
  })

  it('answers "is the app better?" and never from less than a whole point', () => {
    const s = (score: number | null, d: string) => ({ score, at: `2026-${d}T00:00:00Z` })
    expect(betterLine([])).toBe('No check has a score yet, so this page cannot say if the app got better.')
    expect(betterLine([s(null, '11-01'), s(7, '12-10')])).toBe('A typical screen scores 7.0 out of 10. The next check shows if that gets better.')
    expect(betterLine([s(6, '11-21'), s(null, '11-30'), s(8, '12-10')])).toMatch(/^Better than on 21 Nov( 2026)?: a typical screen scores 8\.0 out of 10, up from 6\.0\.$/)
    expect(betterLine([s(8, '11-21'), s(6, '12-10')])).toMatch(/^Worse than on 21 Nov( 2026)?: a typical screen scores 6\.0 out of 10, down from 8\.0\.$/)
    expect(betterLine([s(7.6, '11-21'), s(8, '12-10')])).toMatch(/^About the same as on 21 Nov( 2026)?: a typical screen scores 8\.0 out of 10, and scored 7\.6 then\.$/)
    expect(betterLine([s(8, '11-21'), s(8, '12-10')])).toMatch(/: a typical screen scores 8\.0 out of 10\.$/)
  })

  it('opens the newest release, and none while the app has none', () => {
    expect(newestReleaseId([point({ id: 'release:a' }), point({ id: 'release:b' }), point({ id: 'unreleased', kind: 'unreleased' })])).toBe('b')
    expect(newestReleaseId([point({ id: 'run:a', kind: 'run' })])).toBeNull()
  })

  it('signs a score change and opens the comparison on the oldest and newest shot', () => {
    expect(scoreDelta(4, 8)).toBe('+4')
    expect(scoreDelta(8, 6)).toBe('−2')
    expect(scoreDelta(5, 5)).toBeNull()
    expect(scoreDelta(7, 8.3)).toBe('+1.3')
    const frames = [
      { id: 'a', viewport: 'desktop', url: 'u1' },
      { id: 'm', viewport: 'mobile', url: 'u2' },
      { id: 'b', viewport: 'desktop', url: null },
      { id: 'c', viewport: 'desktop', url: 'u3' },
    ]
    expect(defaultPair(frames, 'desktop')).toEqual({ before: frames[0], after: frames[3] })
    expect(defaultPair(frames, 'mobile')).toEqual({ before: null, after: frames[1] })
  })

  it('suggests the newest release while it has no pinned screens, else nothing; today without releases', () => {
    const today = new Date('2026-11-27T10:00:00Z')
    expect(suggestVersion([point({ version: '1.0.0', baselines: 3 }), point({ version: '1.1.0' })], today)).toBe('1.1.0')
    expect(suggestVersion([point({ version: '1.0.0', baselines: 3 })], today)).toBe('')
    // An older release without shots is already out (glot.it: 1.2.3 under 1.3.0).
    expect(suggestVersion([point({ version: '1.0.1' }), point({ version: '1.2.3' }), point({ version: '1.3.0', baselines: 2 }), point({ id: 'unreleased', kind: 'unreleased', version: null })], today)).toBe('')
    expect(suggestVersion([point({ id: 'run:a', kind: 'run', version: null })], today)).toBe('2026-11-27')
  })

  it('steps the comparison handle within 0 to 100', () => {
    expect(sliderStep('ArrowRight', false, 50)).toBe(52)
    expect(sliderStep('ArrowLeft', true, 5)).toBe(0)
    expect(sliderStep('End', false, 10)).toBe(100)
    expect(sliderStep('PageUp', false, 90)).toBe(100)
    expect(sliderStep('a', false, 10)).toBeNull()
  })
})

describe('timeline controls', () => {
  let host: HTMLDivElement
  let root: Root
  beforeEach(() => {
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })
  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
  })

  it('moves the comparison with the keyboard and reveals the newer shot to the right of the handle', async () => {
    await act(async () => {
      root.render(createElement(CompareSlider, { screen: 'Home', before: { url: 'b.png', label: '1.0.0' }, after: { url: 'a.png', label: '1.1.0' } }))
    })
    const input = host.querySelector('input[type="range"]') as HTMLInputElement
    expect(input.getAttribute('aria-label')).toContain('1.0.0 on the left, 1.1.0 on the right')
    const after = host.querySelectorAll('img')[1] as HTMLImageElement
    // jsdom 31 serialises lengths with units (`inset(0px 0px 0px 50%)`).
    expect(after.style.clipPath.replaceAll('0px', '0')).toBe('inset(0 0 0 50%)')
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', shiftKey: true, bubbles: true }))
    })
    expect(input.value).toBe('40')
    expect(after.style.clipPath.replaceAll('0px', '0')).toBe('inset(0 0 0 40%)')
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }))
    })
    expect(input.getAttribute('aria-valuetext')).toBe('100% shows 1.1.0')
  })

  it('picks a stop with the arrow keys and marks it current', async () => {
    let picked = 1
    const points = [point({ id: 'a', label: '1.0.0' }), point({ id: 'b', label: '1.1.0', reports_closed: 2, cost_usd: 0.31 }), point({ id: 'c', label: 'Unreleased', kind: 'unreleased' })]
    const render = () => root.render(createElement(TimelineRail, { points, selected: picked, onSelect: (i: number) => ((picked = i), render()) }))
    await act(async () => render())
    const current = host.querySelector('[aria-current="step"]') as HTMLButtonElement
    expect(current.textContent).toContain('1.1.0')
    // r8 follow-up (ADR 0139): the month tile's word and rule, never "fixed".
    expect(current.textContent).toContain('2 with a fix in this release')
    expect(current.textContent).not.toContain('fixed')
    expect(current.textContent).toContain('$0.31')
    await act(async () => {
      current.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    })
    expect(picked).toBe(2)
    expect(host.querySelector('[aria-current="step"]')?.textContent).toContain('Unreleased')
    expect(document.activeElement).toBe(host.querySelector('[aria-current="step"]'))
  })
})

it('draws only the scores that exist, and a bar only for bugs with a fix', () => {
  const html = renderToStaticMarkup(createElement(TimelineRail, { selected: 0, onSelect: () => {}, points: [point({ id: 'a', score: 5 }), point({ id: 'b', at: '2026-11-21T00:00:00Z' }), point({ id: 'c', at: '2026-11-22T00:00:00Z', score: 7.5, reports_closed: 4, status: 'draft' })] }))
  expect(html.match(/<circle/g)).toHaveLength(2)
  expect(html.match(/data-bugs="4"/g)).toHaveLength(1)
  expect(html.match(/data-bugs/g)).toHaveLength(1)
  expect(html).toContain('no score')
  // The legend names a shape only when the line has it.
  expect(html).toContain('>Draft<')
  expect(html).not.toContain('Not released yet')
})

describe('stopFixWords (r8 follow-up)', () => {
  it('says the stop\'s bugs with a fix and its span; nothing for none or not read', () => {
    expect(stopFixWords({ reports_closed: 128, kind: 'run' })).toBe('128 with a fix in this run')
    expect(stopFixWords({ reports_closed: 1, kind: 'unreleased' })).toBe('1 with a fix since the last release')
    expect(stopFixWords({ reports_closed: 0, kind: 'release' })).toBeNull()
    expect(stopFixWords({ reports_closed: null, kind: 'release' })).toBeNull()
  })
})
