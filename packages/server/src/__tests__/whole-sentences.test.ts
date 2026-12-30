import { describe, expect, it } from 'vitest'
import { wholeSentences } from '../../supabase/functions/_shared/whole-sentences.ts'

describe('wholeSentences', () => {
  it('leaves a finished text that fits as it is, full stop or not', () => {
    expect(wholeSentences(' Use typed errors ', 50)).toBe('Use typed errors')
  })

  it.each([
    ['Never skip Save. Clear the name when', 'Never skip Save.'],
    ['Use a formatter (e.g. toLocaleString) for dates. Never pass raw', 'Use a formatter (e.g. toLocaleString) for dates.'],
    ['Never read cart.total before v1.2 loads. Check it', 'Never read cart.total before v1.2 loads.'],
    ['Say "Saved." Then close the', 'Say "Saved."'],
    ['Do not trust the cache\nRead the row again bef', 'Do not trust the cache'],
    ['保存に失敗したら知らせる。次に画面を', '保存に失敗したら知らせる。'],
    ['Check it, i.e. read', ''],
    ['Announce the change to every scr', ''],
  ])('keeps the whole sentences of %j', (text, kept) => {
    expect(wholeSentences(text, Infinity, false)).toBe(kept)
  })

  it('never goes over the limit, and takes a sentence that ends exactly there', () => {
    expect(wholeSentences('One two. Three four.', 8)).toBe('One two.')
    expect(wholeSentences('One two. Three four.', 7)).toBe('')
  })
})
