// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Kenji Sakuramoto

/** Report eac8064d: the shade under a line ran straight from the first day to the last, so a flat month looked like steady growth. */
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { LineSparkline } from '../charts'

const pts = (html: string, tag: string) =>
  (html.match(new RegExp(`<${tag}[^>]*? points="([^"]+)"`))?.[1] ?? '').split(' ').map((p) => p.split(',').map(Number) as [number, number])

describe('the shade under a line', () => {
  it.each([
    ['a flat month that ends high', [0, 1, 0, 0, 2, 0, 4]],
    ['a series that never touches zero', [3, 5, 4]],
    ['a series that goes below zero', [2, -1, 3]],
  ])('follows the line and ends on the zero line: %s', (_name, values) => {
    const html = renderToStaticMarkup(<LineSparkline values={values} height={64} showAxes />)
    const line = pts(html, 'polyline')
    const area = pts(html, 'polygon')
    expect(area.slice(1, -1)).toEqual(line)
    const [first, last] = [area[0]!, area.at(-1)!]
    expect([first[0], last[0]]).toEqual([line[0]![0], line.at(-1)![0]])
    expect(first[1]).toBe(last[1])
    // Zero sits at or below every value of 0 or more, and above every value under 0.
    values.forEach((v, i) => (v >= 0 ? expect(line[i]![1]).toBeLessThanOrEqual(first[1]) : expect(line[i]![1]).toBeGreaterThan(first[1])))
    const zero = values.indexOf(0)
    if (zero >= 0) expect(line[zero]![1]).toBe(first[1])
  })
})
