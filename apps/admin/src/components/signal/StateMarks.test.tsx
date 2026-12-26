/**
 * @vitest-environment jsdom
 *
 * A check nobody ran is an empty ring, never a tick; the counts stand in words.
 */
import { renderToStaticMarkup } from 'react-dom/server'
import type { ReactElement } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { countStates, StateMarks } from './StateMarks'

const doc = (el: ReactElement) => new DOMParser().parseFromString(renderToStaticMarkup(el), 'text/html')

describe('StateMarks', () => {
  const marks = [
    { id: '1', label: 'Database', tone: 'ok' as const, word: 'OK' },
    { id: '2', label: 'Agents', tone: 'off' as const, word: 'Not checked' },
    { id: '3', label: 'Endpoints', tone: 'danger' as const, word: 'Needs you' },
    { id: '4', label: 'Sign-in', tone: 'ok' as const, word: 'OK' },
  ]

  it('counts each state, worst first, and OK last', () => {
    expect(countStates(marks).map((c) => `${c.count} ${c.word}`)).toEqual(['1 Needs you', '1 Not checked', '2 OK'])
  })

  it('keeps the order of the checks, and a check that did not run is not drawn as done', () => {
    const d = doc(<StateMarks label="Checks" marks={marks} />)
    expect([...d.querySelectorAll('[role="img"] svg')].map((s) => s.getAttribute('data-tone'))).toEqual(['ok', 'off', 'danger', 'ok'])
    expect(d.querySelector('[role="img"]')?.getAttribute('aria-label')).toBe('Checks: 1 Needs you, 1 Not checked, 2 OK')
    expect(d.querySelectorAll('button')).toHaveLength(0)
  })

  it('shows each shape beside its word and count', () => {
    const d = doc(<StateMarks label="Checks" marks={marks} />)
    expect([...d.querySelectorAll('figcaption > span')].map((s) => `${s.querySelector('svg')?.getAttribute('data-tone')} ${s.textContent}`)).toEqual(['danger 1 Needs you', 'off 1 Not checked', 'ok 2 OK'])
  })

  it('names the marks that open nothing when others do', () => {
    const d = doc(<StateMarks label="Checks" marks={marks.map((m, i) => (i === 0 ? { ...m, onOpen: vi.fn() } : m))} />)
    expect([...d.querySelectorAll('[role="group"] > *')].map((m) => m.getAttribute('aria-label'))).toEqual(['Database: OK', 'Agents: Not checked', 'Endpoints: Needs you', 'Sign-in: OK'])
  })

  it('draws a check by the page\'s own state signs, and leaves the counts to the list below when asked', () => {
    const d = doc(<StateMarks label="Checks" counts={false} marks={[{ id: '1', label: 'Database', status: 'passed', word: 'OK' }, { id: '2', label: 'Agents', status: 'idle', word: 'Not checked' }]} />)
    expect([...d.querySelectorAll('[data-tone]')].map((m) => m.getAttribute('data-tone'))).toEqual(['passed', 'idle'])
    expect(d.querySelector('[role="img"]')?.getAttribute('aria-label')).toBe('Checks: 1 Not checked, 1 OK')
    expect(d.querySelector('figcaption')).toBeNull()
  })

  it('is a group of named buttons when a mark opens its check', () => {
    const d = doc(<StateMarks label="Checks" marks={marks.map((m) => ({ ...m, onOpen: vi.fn() }))} />)
    expect(d.querySelector('[role="group"]')).not.toBeNull()
    expect([...d.querySelectorAll('button')].map((b) => b.getAttribute('aria-label'))).toContain('Agents: Not checked')
  })
})
