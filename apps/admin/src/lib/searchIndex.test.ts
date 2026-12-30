/**
 * FILE: apps/admin/src/lib/searchIndex.test.ts
 * PURPOSE: How search ranks: exact names first, then words in any order, then one wrong letter. A word that is
 *          spelled right is never read as another one.
 */

import { describe, expect, it } from 'vitest'
import { closestItems, markRanges, rankSearch, type SearchItem } from './searchIndex'

const item = (label: string, keywords: string[] = [], kind: SearchItem['kind'] = 'page', description = ''): SearchItem => ({ label, keywords, kind, description })
const labels = (q: string, items: SearchItem[]) => rankSearch(q, items).map((r) => r.item.label)

describe('rankSearch', () => {
  it('puts a page above a tab that has the same name', () => {
    const items = [item('Security', [], 'tab'), item('Is it safe to ship?', ['security'])]
    expect(labels('security', items)).toEqual(['Is it safe to ship?', 'Security'])
  })

  it('puts a word written for a tab above the same word on a page', () => {
    const items = [item('Settings', ['api key']), item('AI keys', ['api key'], 'tab')]
    expect(labels('api key', items)[0]).toBe('AI keys')
    expect(labels('settings', items)[0]).toBe('Settings')
  })

  it.each(['api keys', 'keys api', 'my api key', 'API-Key'])('reads "%s" as "api key"', (q) => {
    expect(labels(q, [item('Home'), item('AI keys', ['api key'], 'tab')])).toEqual(['AI keys'])
  })

  it('finds a word while it is still being typed', () => {
    for (const q of ['s', 'stor', 'storie', 'stories', 'story']) expect(labels(q, [item('Stories')]), q).toEqual(['Stories'])
  })

  it.each([['setings', 'Settings'], ['settigns', 'Settings'], ['billling', 'Billing'], ['bilung', undefined], ['bugz', undefined]])('forgives one letter: "%s"', (q, found) => {
    expect(labels(q, [item('Settings'), item('Billing')])[0]).toBe(found)
  })

  it('forgives two swapped letters in a word of three, and nothing else', () => {
    const items = [item('AI keys', ['api key'], 'tab'), item('Team')]
    expect(labels('kye', items)).toEqual(['AI keys'])
    expect(labels('kay', items)).toEqual([])
  })

  it('never changes a word that is spelled right, or a short one', () => {
    const items = [item('App weight', ['speed']), item('AI spend', ['spend']), item('Texts'), item('Bugs')]
    expect(labels('speed', items)).toEqual(['App weight'])
    expect(labels('tests', [item('Texts'), item('Robot tests')])).toEqual(['Robot tests'])
    expect(labels('buzz', items)).toEqual([])
  })

  it('scores a corrected word below the same word spelled right', () => {
    const items = [item('Settings')]
    expect(rankSearch('setings', items)[0]!.score).toBeLessThan(rankSearch('settings', items)[0]!.score)
  })

  it('keeps small words when there is nothing else', () => {
    expect(labels('to do', [item('Fixes', ['to-do'])])).toEqual(['Fixes'])
    expect(labels('the', [item('Fixes')])).toEqual([])
  })

  it('reads a question as what it asks for, and leaves other questions alone', () => {
    const items = [item('Connect Slack', [], 'action'), item('Home')]
    expect(labels('how do I connect slack?', items)).toEqual(['Connect Slack'])
    expect(labels('why is everything purple?', items)).toEqual([])
    expect(labels('how', items)).toEqual([])
  })

  it('finds nothing for words nobody uses here', () => {
    expect(labels('checkout crash', [item('Settings'), item('Bugs', ['reports'])])).toEqual([])
    expect(labels('  ', [item('Settings')])).toEqual([])
  })

  it('reads words that are not English letters', () => {
    expect(labels('設定', [item('設定'), item('Bugs')])).toEqual(['設定'])
  })
})

describe('closestItems', () => {
  it('takes what shares a word, the most words first', () => {
    const items = [item('Team members', ['invite']), item('Bug alerts in Slack', ['slack alert']), item('Home')]
    expect(closestItems('slack alert frobnicate', items, 4).map((i) => i.label)).toEqual(['Bug alerts in Slack'])
    expect(closestItems('frobnicate', items, 4)).toEqual([])
  })
})

describe('markRanges', () => {
  const marked = (label: string, words: string[]) => markRanges(label, words).filter((p) => p.hit).map((p) => p.text)
  it('marks the matched words only, at the start of a word', () => {
    expect(marked('App stores', ['app', 'store'])).toEqual(['App', 'store'])
    expect(marked('Happy apps', ['app'])).toEqual(['app'])
    expect(markRanges('App stores', []).map((p) => p.text).join('')).toBe('App stores')
  })
  it('never loses a character', () => {
    expect(markRanges('“Bug reports by Mushi Mushi” line', ['bug', 'line']).map((p) => p.text).join('')).toBe('“Bug reports by Mushi Mushi” line')
  })
})
