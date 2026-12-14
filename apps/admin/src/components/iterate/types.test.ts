import { describe, expect, it } from 'vitest'
import { MODEL_OPTIONS, PDCA_DEFAULT_MODEL } from './types'
import { CLAUDE_MODELS } from '../../lib/claudeModels'

describe('PDCA model options', () => {
  it('defaults to Sonnet 5.5 and offers the current Claude models only', () => {
    expect(PDCA_DEFAULT_MODEL).toBe('claude-sonnet-5-5')
    const values = MODEL_OPTIONS.map((m) => m.value)
    expect(values[0]).toBe(PDCA_DEFAULT_MODEL)
    expect(values).toEqual(['claude-sonnet-5-5', 'claude-opus-5-5', 'claude-fable-5-1', 'claude-haiku-5-5'])
    for (const v of values) expect(v.startsWith('claude-')).toBe(true)
  })

  it('offers only current models from the console catalog, under their catalog names', () => {
    const current = new Map(CLAUDE_MODELS.filter((m) => m.current).map((m) => [m.id, m.label]))
    for (const { value, label } of MODEL_OPTIONS) {
      expect(current.has(value)).toBe(true)
      expect(label.startsWith(current.get(value)!)).toBe(true)
    }
    expect(MODEL_OPTIONS.map((m) => m.label)).toEqual([
      'Claude Sonnet 5.5 (default)',
      'Claude Opus 5.5',
      'Claude Fable 5.1 (most capable)',
      'Claude Haiku 5.5 (fastest, cheapest)',
    ])
  })
})
