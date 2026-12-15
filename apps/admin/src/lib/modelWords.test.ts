import { describe, expect, it } from 'vitest'
import { modelWords } from './modelWords'

describe('modelWords (review r4 P2-10c)', () => {
  it('says a model id in words, never its query string', () => {
    expect(modelWords('grok-4.7?reasoning_effort=xhigh&context=500k')).toBe('Grok 4.7, xhigh effort')
    expect(modelWords('claude-opus-5-5?effort=medium&context=1m')).toBe('Claude Opus 5.5, medium effort')
    expect(modelWords('gpt-6.1-sol')).toBe('GPT 6.1 Sol')
    expect(modelWords(null)).toBeNull()
  })
})
