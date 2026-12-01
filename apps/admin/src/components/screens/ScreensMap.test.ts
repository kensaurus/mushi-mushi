import { describe, expect, it } from 'vitest'
import { mapShape } from './ScreensMap'

// ADR 0078: a desktop capture forced into a 9:16 box showed a thin slice of the page.
describe("the screen grid takes the pictures' own shape", () => {
  it('starts with the shape the check suggests, before any picture has loaded', () => {
    expect(mapShape([], 'landscape')).toBe('landscape')
    expect(mapShape([], 'portrait')).toBe('portrait')
  })

  it('is landscape when most pictures are wider than tall, portrait otherwise', () => {
    expect(mapShape([1.6, 1.6, 0.46], 'portrait')).toBe('landscape')
    expect(mapShape([0.46, 0.46, 1.6], 'landscape')).toBe('portrait')
    // A square picture is not wide.
    expect(mapShape([1, 1], 'landscape')).toBe('portrait')
  })
})
