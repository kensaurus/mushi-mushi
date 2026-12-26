/**
 * @vitest-environment jsdom
 *
 * The two known days are dots; something seen once is one dot.
 */
import { renderToStaticMarkup } from 'react-dom/server'
import type { ReactElement } from 'react'
import { describe, expect, it } from 'vitest'
import { SpanBar } from './SpanBar'

const doc = (el: ReactElement) => new DOMParser().parseFromString(renderToStaticMarkup(el), 'text/html')

describe('SpanBar', () => {
  const now = Date.parse('2026-12-25T00:00:00Z')
  const scale = { from: now - 100, to: now }
  const at = (n: number) => new Date(now - 100 + n).toISOString()

  it('has a dot at both ends, and one dot for something seen once', () => {
    const two = doc(<SpanBar label="x" scale={scale} span={{ first: at(20), last: at(70) }} />)
    expect([...two.querySelectorAll('[data-end]')].map((e) => (e as HTMLElement).style.left)).toEqual(['20%', '70%'])
    const once = doc(<SpanBar label="x" scale={scale} span={{ first: at(50), last: at(50) }} />)
    expect([...once.querySelectorAll('[data-end]')].map((e) => e.getAttribute('data-end'))).toEqual(['last'])
  })
})
