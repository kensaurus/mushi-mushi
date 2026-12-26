/**
 * @vitest-environment jsdom
 */

import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router-dom'
import { expect, it } from 'vitest'
import { ComplianceStatusBanner } from './ComplianceStatusBanner'
import { ControlMarks } from './ControlMarks'
import { EMPTY_COMPLIANCE_STATS } from './types'

const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => {
  const host = document.createElement('div')
  host.innerHTML = renderToStaticMarkup(createElement(MemoryRouter, null, el))
  return host
}
const control = (id: string, status: 'pass' | 'warn' | 'fail') => ({ id, status, name: `Control ${id}` })

it('draws one mark for each control, the failed ones first', () => {
  const host = html(createElement(ControlMarks, { controls: [control('a', 'pass'), control('b', 'fail'), control('c', 'pass'), control('d', 'warn')] }))
  expect([...host.querySelectorAll('[data-control]')].map((m) => m.getAttribute('data-control'))).toEqual(['fail', 'warn', 'pass', 'pass'])
  expect(host.textContent).toBe('1 failed1 to look at2 passed4 controls checked.')
})

it('draws nothing before the first check', () => {
  expect(html(createElement(ControlMarks, { controls: [] })).innerHTML).toBe('')
})

it('asks for the late data request before a failed control, and never says certified', () => {
  const stats = { ...EMPTY_COMPLIANCE_STATS, projectId: 'p', soc2Entitlement: true, evidenceNeverGenerated: false, controlsTotal: 3, controlsPass: 2, controlsFail: 1 }
  const banner = (over: object) => html(createElement(ComplianceStatusBanner, { stats: { ...stats, ...over }, onTab: () => {}, onFilter: () => {} })).textContent ?? ''
  expect(banner({ overdueDsars: 1 })).toContain('Open data requests')
  expect(banner({})).toContain('View failing')
  const fine = banner({ controlsFail: 0, controlsPass: 3 })
  expect(fine).toContain('3 controls passed the last check')
  expect(fine).not.toMatch(/certified|compliant|green/i)
})
