/**
 * What needs you in your other apps, as one row on Home on a phone.
 */
import { describe, expect, it, vi } from 'vitest'

vi.mock('./usePageData', () => ({ usePageData: () => ({ data: null }) }))
import { needsYouEverywhere, otherAppsRow } from './otherAppsNeedYou'

const APPS = [
  { project_id: 'a', project_name: 'Shop' },
  { project_id: 'b', project_name: 'Blog' },
  { project_id: 'c', project_name: 'Game' },
]

describe('otherAppsRow', () => {
  it('one other app: its name, and its own list', () => {
    expect(otherAppsRow({ counts: { a: 4, b: 1, c: 0 } }, 'a', APPS)).toMatchObject({ text: '1 bug needs your decision in Blog.', action: { label: 'Open Fixes', to: '/fixes?project=b' } })
  })

  it('several: how many, and the list of all apps', () => {
    expect(otherAppsRow({ counts: { a: 4, b: 1, c: 2 } }, 'a', APPS)).toMatchObject({ text: '3 bugs need your decision in 2 other apps.', action: { label: 'Open Fixes', to: '/fixes?apps=all' } })
  })

  it('an app whose name is not known here is still counted', () => {
    expect(otherAppsRow({ counts: { z: 2 } }, 'a', APPS)?.text).toBe('2 bugs need your decision in 1 other app.')
  })

  it('nothing elsewhere, or no answer: no row', () => {
    expect(otherAppsRow({ counts: { a: 4, b: 0 } }, 'a', APPS)).toBeNull()
    expect(otherAppsRow(null, 'a', APPS)).toBeNull()
  })

  it('leaves out an app this person can only read, and so does the number for the icon', () => {
    const answer = { counts: { a: 4, b: 1, c: 2 }, read_only: ['c'] }
    expect(otherAppsRow(answer, 'a', APPS)?.text).toBe('1 bug needs your decision in Blog.')
    expect(needsYouEverywhere(answer)).toBe(5)
  })
})
