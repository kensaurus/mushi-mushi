import { describe, expect, it } from 'vitest'
import { findKey, lookResult } from './ciUpkeep'

const find = (job: string) => ({ rule: 'often_red' as const, repo: 'a/b', workflow: 'CI', job })

describe('how a look that a person started ended', () => {
  it('says that nothing changed, not only that it is done', () => {
    expect(lookResult([findKey(find('one'))], [find('one')])).toBe('Checked just now. Nothing changed since the last look.')
  })
  it('says what is new and what is gone', () => {
    expect(lookResult([findKey(find('one'))], [find('two'), find('three')])).toBe('Checked just now. 2 new, 1 solved or no longer seen.')
  })
  it('a first look has nothing to compare with', () => {
    expect(lookResult(null, [find('one')])).toBe('Checked just now. 1 check below wastes time.')
    expect(lookResult(null, [])).toBe('Checked just now. Nothing wastes time here.')
  })
  it('the last one is gone', () => {
    expect(lookResult([findKey(find('one'))], [])).toBe('Checked just now. Nothing wastes time any more.')
  })
})
