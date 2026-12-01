import { describe, expect, it } from 'vitest'
import { newKeyLabel } from './keyLabel'

// Re-check 2026-12-01 (R16): "Make a key" named every key "default".
describe('newKeyLabel', () => {
  it('names a key after Set up and the day, in the console date format', () => {
    expect(newKeyLabel(new Date(2026, 11, 1, 22, 7))).toBe('set-up, 1 Dec')
  })
})
