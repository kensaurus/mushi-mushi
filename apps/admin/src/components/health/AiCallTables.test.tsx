/**
 * @vitest-environment jsdom
 *
 * FILE: apps/admin/src/components/health/AiCallTables.test.tsx
 * PURPOSE: At 1024 px the table of AI calls was wider than its frame and cut its only button. The table may
 *          scroll; "See calls" stays in view.
 */
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { FunctionCallsTable } from './AiCallTables'

const byFunction = { 'classify-report': { calls: 9, errors: 0, fallbacks: 0, avgLatencyMs: 900, p95LatencyMs: 2600, costUsd: 3.1 } } as unknown as Parameters<typeof FunctionCallsTable>[0]['byFunction']
const cells = (onFilter?: () => void) => {
  const at = document.createElement('div')
  at.innerHTML = renderToStaticMarkup(createElement(FunctionCallsTable, { byFunction, onFilter }))
  return [...at.querySelectorAll('tr')].map((tr) => tr.lastElementChild as HTMLElement)
}

it('keeps the button of a row, and its heading, at the right edge while the table scrolls', () => {
  const [head, cell] = cells(() => {})
  expect(cell!.textContent).toContain('See calls')
  for (const c of [head!, cell!]) expect([...c.classList]).toEqual(expect.arrayContaining(['sticky', 'right-0']))
})

it('pins nothing in the short table, which has no button', () => {
  for (const c of cells()) expect([...c.classList]).not.toContain('sticky')
})
