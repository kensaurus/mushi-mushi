/**
 * One freshness rule (owner's console audit, 2026-12-16): "Last test 2 months ago" read green.
 */
import { describe, expect, it } from 'vitest'
import { isStaleAt } from './freshness'
import { healthDisplayTone, healthLightWord } from './homeView'

const NOW = Date.parse('2026-12-16T12:00:00Z')
const ago = (d: number) => new Date(NOW - d * 86_400_000).toISOString()

describe('isStaleAt', () => {
  it('is stale past its age; no time or no limit is not stale; an unreadable time is', () => {
    expect(isStaleAt(ago(3), 2 * 86_400_000, NOW)).toBe(true)
    expect(isStaleAt(ago(1), 2 * 86_400_000, NOW)).toBe(false)
    expect(isStaleAt(null, 2 * 86_400_000, NOW)).toBe(false)
    expect(isStaleAt(ago(90), null, NOW)).toBe(false)
    expect(isStaleAt('not a time', 1, NOW)).toBe(true)
  })
})

describe('Home health lights', () => {
  it("a good light past its age is not green: \"Last test 2 months ago\" reads Not current", () => {
    const setup = { id: 'setup' as const, light: 'good' as const, headline: 'Passed', status: 'ok' as const, at: ago(60) }
    expect(healthDisplayTone(setup, NOW)).toBe('off')
    expect(healthLightWord(setup, NOW)).toBe('Not current')
    const fresh = { ...setup, at: ago(2) }
    expect(healthDisplayTone(fresh, NOW)).toBe('ok')
    // A light with no age limit (bugs today) keeps its own rule.
    expect(healthDisplayTone({ id: 'errors' as const, light: 'good' as const, headline: 'None new', status: 'ok' as const, at: ago(60) }, NOW)).toBe('ok')
  })
})
