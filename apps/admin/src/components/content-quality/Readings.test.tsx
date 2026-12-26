/**
 * @vitest-environment jsdom
 *
 * Each reading stands on its own ruler, the one behind the reason is marked, and no limit is drawn or coloured.
 */

import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { contentReading } from '../../lib/contentIssues'
import { Reading, Readings } from './Readings'

function draw(el: React.ReactElement) {
  const host = document.createElement('div')
  host.innerHTML = renderToStaticMarkup(<Readings>{el}</Readings>)
  return host
}
const mark = (host: HTMLElement) => host.querySelector<HTMLElement>('[data-reading-mark]')!.style.left

it('puts a share and a star rating at their place, with a tick for each star', () => {
  const share = draw(<Reading label="Source score" value={0.23} why />)
  expect(mark(share)).toBe('23%')
  expect(share.textContent).toBe('Source score23%')
  expect(share.querySelector('[data-why]')).not.toBeNull()
  const stars = draw(<Reading label="User stars" value={2.5} max={5} words="2.5 of 5" />)
  expect(mark(stars)).toBe('50%')
  expect(stars.querySelectorAll('.border-l')).toHaveLength(6)
  expect(stars.querySelector('[data-why]')).toBeNull()
  expect(share.innerHTML + stars.innerHTML).not.toMatch(/bg-(ok|warn|danger)/)
})

it('keeps a value the app sent out of range on the ruler', () => {
  expect(mark(draw(<Reading label="Source score" value={3} />))).toBe('100%')
})

it('reads the number behind the reason, and none for a flag', () => {
  const issue = { judge_score: 0.4, avg_star: 2, downvote_ratio: 0.75 }
  expect(['low_judge_score', 'low_star_rating', 'high_downvote_ratio', 'user_flag'].map((reason) => contentReading({ ...issue, reason }))).toEqual([0.4, 0.4, 0.25, null])
})
