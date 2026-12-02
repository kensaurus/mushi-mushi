/**
 * @vitest-environment jsdom
 *
 * FILE: apps/admin/src/components/fixes/ProposedFix.test.tsx
 * PURPOSE: The Fixes queue row opens the proposed fix with no box of its own
 *          (ADR 0081: no card inside a card); the bug page keeps its labelled
 *          block. The row's toggle names what it opens.
 */
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { ProposedFix, proposedFixContent } from './ProposedFix'

const withSummary = { summary: 'fix(pay): stop the double charge when the button is pressed twice.', rationale: 'Agent notes' }
const logOnly = { summary: null, rationale: null, error: 'The agent could not reach the repo.' }

const parse = (html: string) => {
  const host = document.createElement('div')
  host.innerHTML = html
  return host
}

describe('ProposedFix', () => {
  it('keeps the labelled block on the bug page', () => {
    const host = parse(renderToStaticMarkup(<ProposedFix attempt={withSummary} />))
    expect(host.textContent).toContain('Proposed fix')
    expect(host.querySelector('[data-testid="proposed-fix-sentences"]')).not.toBeNull()
  })

  it('draws bare in a queue row: no label, no box, the agent log still behind its toggle', () => {
    const host = parse(renderToStaticMarkup(<ProposedFix attempt={withSummary} bare />))
    expect(host.firstElementChild?.getAttribute('data-testid')).toBe('proposed-fix')
    expect(host.textContent).not.toContain('Proposed fix')
    const log = host.querySelector<HTMLDetailsElement>('[data-testid="proposed-fix-log"]')!
    expect(log.open).toBe(false)
  })

  it('opens the agent log at once when the row asked for the log only', () => {
    const host = parse(renderToStaticMarkup(<ProposedFix attempt={logOnly} bare />))
    expect(host.querySelector<HTMLDetailsElement>('[data-testid="proposed-fix-log"]')!.open).toBe(true)
  })
})

describe('proposedFixContent', () => {
  it('names what the row toggle opens', () => {
    expect(proposedFixContent(withSummary)).toBe('fix')
    expect(proposedFixContent(logOnly)).toBe('log')
    expect(proposedFixContent({ summary: '  ', rationale: null })).toBeNull()
    expect(proposedFixContent(null)).toBeNull()
  })
})
