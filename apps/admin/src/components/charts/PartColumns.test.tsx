/**
 * @vitest-environment jsdom
 *
 * Height is the amount and fill is the share, never more than the whole.
 */
import { renderToStaticMarkup } from 'react-dom/server'
import type { ReactElement } from 'react'
import { describe, expect, it } from 'vitest'
import { PartColumns } from './PartColumns'

const doc = (el: ReactElement) => new DOMParser().parseFromString(renderToStaticMarkup(el), 'text/html')

describe('PartColumns', () => {
  const columns = [
    { id: 'a', label: 'Dec 14', whole: 10, part: 5 },
    { id: 'b', label: 'Dec 21', whole: 20, part: 30 },
    { id: 'c', label: 'Dec 28', whole: 0, part: 0 },
  ]

  it('draws the amount as height and the part as fill, never more than the whole', () => {
    const d = doc(<PartColumns label="Agreement" partWord="agreed" wholeWord="graded" columns={columns} />)
    const px = (id: string) => [...d.querySelectorAll(`[data-testid="${id}"]`)].map((e) => (e as HTMLElement).style.height)
    expect(px('part-column')).toEqual(['37.5%', '75%', '0%'])
    expect(px('part-column-fill')).toEqual(['50%', '100%', '0%'])
    expect(d.body.textContent).toContain('Dec 14: 5 agreed of 10 graded')
    // The two counts stand on their own column.
    expect(d.querySelector('li')?.textContent).toContain('5/10')
  })

  it('draws nothing when nothing was graded', () => {
    expect(renderToStaticMarkup(<PartColumns label="Agreement" partWord="agreed" wholeWord="graded" columns={[columns[2]!]} />)).toBe('')
  })
})
