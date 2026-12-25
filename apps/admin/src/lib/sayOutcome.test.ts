/** One honest answer for an action on several items: all is a success, a part a warning, none an error. */
import { describe, expect, it, vi } from 'vitest'
import { copyOutcome, namedReasons, sayOutcome } from './sayOutcome'

const toast = () => ({ success: vi.fn(), warn: vi.fn(), error: vi.fn() })
const words = { done: 'All', part: 'Part', none: 'None', why: 'Because.', retry: () => {} }

describe('sayOutcome', () => {
  it.each([
    [3, 0, 'success'],
    [3, 1, 'warn'],
    [3, 3, 'error'],
    // Nothing to do is not a success either.
    [0, 0, 'error'],
  ] as const)('%i items with %i left is a %s', (total, left, tone) => {
    const t = toast()
    sayOutcome(t, { total, left, ...words })
    for (const k of ['success', 'warn', 'error'] as const) expect(t[k]).toHaveBeenCalledTimes(k === tone ? 1 : 0)
    if (total === 0) expect(t.error.mock.calls[0]![2]).toBeUndefined()
  })

  it('says one reason once, and different ones beside their name', () => {
    expect(namedReasons('Still on', [{ name: 'A', why: 'Not saved.' }, { name: 'B', why: 'Not saved.' }])).toBe('Still on: A, B. Not saved.')
    expect(namedReasons('Still on', [{ name: 'A', why: 'Not saved.' }, { name: 'B', why: 'Too old.' }])).toBe('Still on: A (Not saved), B (Too old).')
  })
})

describe('copying an integration to all projects', () => {
  const said = (data: Parameters<typeof copyOutcome>[1]) => {
    const t = toast()
    sayOutcome(t, copyOutcome('GitHub', data))
    return [...t.success.mock.calls.map((c) => ['success', ...c]), ...t.warn.mock.calls.map((c) => ['warn', ...c]), ...t.error.mock.calls.map((c) => ['error', ...c])][0]!
  }

  it('is a success only when every project got it', () => {
    expect(said({ applied: 2, skipped: 0, failed: 0, projectNames: ['Shop', 'Blog'] }).slice(0, 3)).toEqual(['success', 'Copied to 2 projects', 'Copied to: Shop, Blog.'])
  })

  it('is a warning when some did not', () => {
    expect(said({ applied: 1, skipped: 0, failed: 2, projectNames: ['Shop'] }).slice(0, 3)).toEqual(['warn', 'Copied to 1 of 3 projects', '2 could not be saved. Try again in a moment. Copied to: Shop.'])
  })

  it('is an error when none did, and says why', () => {
    expect(said({ applied: 0, skipped: 2, failed: 0 }).slice(0, 3)).toEqual(['error', 'GitHub was not copied to any project', '2 skipped: this project has nothing saved for GitHub to copy.'])
    expect(said({ applied: 0, skipped: 0, failed: 0 })[2]).toBe('This team has no other project.')
    expect(said(null)[0]).toBe('error')
  })
})
