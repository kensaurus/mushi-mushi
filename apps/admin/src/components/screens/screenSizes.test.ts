/**
 * Walk r8 #25: on the Screens add drawer the two "Screen size" dropdowns listed their choices in
 * opposite orders (signed-out: phone first; signed-in: computer first). Both now read one list.
 */
import { describe, expect, it } from 'vitest'
import { SCREEN_SIZE_OPTIONS } from '../../lib/screens'
import siteSource from './ScreensSiteCheck.tsx?raw'
import signedInSource from './ScreensSignedInCheck.tsx?raw'

describe('Screen size choices on the add drawer', () => {
  it('are one list, phone first', () => {
    expect(SCREEN_SIZE_OPTIONS.map((o) => o.label)).toEqual(['Phone size', 'Computer size'])
  })

  it('come from that one list in both checks, never a local copy', () => {
    for (const src of [siteSource, signedInSource]) {
      expect(src).toContain('SCREEN_SIZE_OPTIONS')
      expect(src).not.toMatch(/label: '(Phone|Computer) size'/)
    }
  })
})
