/**
 * FILE: apps/admin/src/components/ui/relativeTime.test.tsx
 * PURPOSE: A time the server left out, or one nobody can read, is one missing word. It used to stop the whole
 *          page (Home and the full-stack audit of an account with no data, 2026-12-24).
 */

import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { formatRelative, RelativeTime } from './metrics'

describe('a time that is missing', () => {
  for (const bad of [null, undefined, '', 'soon', new Date(Number.NaN)] as unknown as string[]) {
    it(`${String(bad) || 'an empty text'} reads as unknown and does not throw`, () => {
      expect(formatRelative(bad)).toBe('unknown time')
      expect(renderToStaticMarkup(<RelativeTime value={bad} />)).toBe('<span class="">unknown time</span>')
    })
  }

  it('a real time still reads as one', () => {
    expect(formatRelative(new Date(Date.now() - 3 * 3600_000).toISOString())).toBe('3 hours ago')
  })
})
