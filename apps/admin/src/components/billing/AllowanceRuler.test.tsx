/**
 * @vitest-environment jsdom
 */

import { createElement, type ComponentProps } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { AllowanceRuler, periodGone } from './AllowanceRuler'

const START = '2026-12-01T00:00:00Z'
const END = '2027-01-01T00:00:00Z'
const NOW = Date.parse('2026-12-16T12:00:00Z')

function draw(over: Partial<ComponentProps<typeof AllowanceRuler>>) {
  const host = document.createElement('div')
  host.innerHTML = renderToStaticMarkup(createElement(AllowanceRuler, { used: 0, limit: 1000, unit: 'diagnoses', tone: 'ok', start: START, end: END, now: NOW, ...over }))
  const style = (sel: string) => host.querySelector(sel)?.getAttribute('style') ?? null
  return { host, text: host.textContent ?? '', name: host.querySelector('[role="img"]')?.getAttribute('aria-label') ?? null, used: style('[data-used]'), today: style('[data-today]'), limit: style('[data-limit]') }
}

it('draws the count up to the limit, and today where the month is', () => {
  const r = draw({ used: 250 })
  expect(r.used).toContain('25%')
  expect(r.today).toContain('50%')
  expect(r.name).toBe('250 of 1,000 diagnoses used, 25%. 50% of the period is over.')
  expect(r.text).toContain('resets in 16 days')
})

it('past the limit the ruler grows and the limit is a place on it', () => {
  const r = draw({ used: 2000, tone: 'danger' })
  expect(r.used).toContain('100%')
  expect(r.limit).toContain('50%')
  expect(r.name).toContain('2,000 of 1,000 diagnoses used, 200%')
})

it('nothing used is an empty ruler, and nothing counted is no ruler', () => {
  expect(draw({ used: 0 }).used).toBe('width:0')
  const unread = draw({ used: null })
  expect(unread.name).toBeNull()
  expect(unread.text).toContain('not counted')
})

it('without a limit there is no ruler, and it says why', () => {
  expect(draw({ used: 40, limit: null })).toMatchObject({ name: null, text: '40 diagnoses this period.This plan has no limit on them.' })
  const own = draw({ used: 1400, ownKey: true })
  expect(own.name).toBeNull()
  expect(own.text).toContain('Your own AI key runs them, so there is no limit.')
})

it('draws no line for today when the period is not known or is over', () => {
  expect(periodGone(null, END, NOW)).toBeNull()
  expect(periodGone(START, END, Date.parse('2027-02-01T00:00:00Z'))).toBeNull()
  expect(draw({ used: 10, start: null }).today).toBeNull()
})
