import { describe, expect, it } from 'vitest'
import { actionsByPage, expectedLines, isBroken, joinMap, NO_PAGE, statusWord, storiesFor, storyStanding, type StoryNode } from './mapActions'

const parsed = {
  app: { id: 'shop' },
  user_stories: [{ id: 'buy', title: 'Buy without an account' }, { id: 'find', title: 'Find a product' }],
  pages: [
    { id: 'search', path: '/search', user_story: 'find', elements: [{ id: 'box', type: 'input', action: 'Search', status: 'verified', verified_by: [{ file: 'a.spec.ts', name: 'finds it', framework: 'playwright' }] }] },
    {
      id: 'checkout', path: '/checkout', user_story: 'buy', elements: [
        { id: 'pay', type: 'button', action: 'Pay the order', status: 'verified', backend: [{ method: 'POST', path: '/api/orders' }], db_writes: [{ table: 'orders', schema: 'public', operation: 'insert' }], db_reads: [{ table: 'baskets', schema: 'shop' }], verified_by: [{ file: 'pay.spec.ts', name: 'pays' }] },
        { id: 'gift', type: 'select', action: 'Gift wrap', status: 'wired' },
      ],
    },
    { id: 'contact', path: '/contact', elements: [{ id: 'send', type: 'form', action: 'Send a message', status: 'verified' }] },
  ],
}
const tree: StoryNode[] = [
  { id: 's-find', label: 'find', actions: [{ id: 'n-box', label: 'shop/search/box#input', status: 'verified' }] },
  {
    id: 's-buy', label: 'buy', metadata: { title: 'Old title', persona: 'guest', tags: ['money', 3] }, actions: [
      { id: 'n-gift', label: 'shop/checkout/gift#select', status: 'wired' },
      { id: 'n-pay', label: 'shop/checkout/pay#button', status: 'regressed', metadata: { action: 'Pay', claimed_status: 'wired' } },
      { id: 'n-old', label: 'shop/checkout/fax#button', status: 'verified', metadata: { action: 'Order by fax' } },
    ],
  },
]
const { stories, actions } = joinMap(parsed, tree)
const by = (id: string) => actions.find((a) => a.id === id)!

describe('joinMap', () => {
  it('takes the state from the checks and the tests, calls and tables from the map file', () => {
    expect(by('n-pay')).toMatchObject({
      status: 'regressed', claimed: 'verified', title: 'Pay the order', pagePath: '/checkout', storyTitle: 'Buy without an account', left: false,
      calls: [{ method: 'POST', path: '/api/orders' }], writes: [{ table: 'orders', operation: 'insert' }], reads: ['shop.baskets'],
      tests: [{ file: 'pay.spec.ts', name: 'pays', framework: null }],
    })
  })

  it('never calls an action no story leads to working: its state is not known, only what the file claims', () => {
    expect(by('shop/contact/send#form')).toMatchObject({ nodeId: null, status: null, claimed: 'verified', storyId: null })
    expect(statusWord(null).word).toBe('Not checked yet')
  })

  it('keeps an action the map file no longer has, and says so', () => {
    expect(by('n-old')).toMatchObject({ left: true, pagePath: null, title: 'Order by fax' })
    expect(actionsByPage(actions).at(-1)).toMatchObject({ path: NO_PAGE })
  })

  it('puts the worst first: stories, their actions, pages', () => {
    expect(stories.map((s) => s.title)).toEqual(['Buy without an account', 'Find a product'])
    expect(stories[0]!.actions.map((a) => a.id)).toEqual(['n-pay', 'n-gift', 'n-old'])
    expect(actionsByPage(actions).map((p) => p.path)).toEqual(['/checkout', '/contact', '/search', NO_PAGE])
  })

  it('lists every action once, also with no map file and with none in a story', () => {
    expect(actions).toHaveLength(5)
    expect(joinMap(null, tree).actions.every((a) => !a.left)).toBe(true)
    expect(joinMap(parsed, []).actions).toHaveLength(4)
    expect(joinMap(undefined, [])).toEqual({ stories: [], actions: [] })
  })
})

describe('a story', () => {
  it('stands for its worst action', () => {
    expect(storyStanding(stories[0]!)).toEqual({ mark: 'failed', label: '1 stopped working' })
    expect(storyStanding(stories[1]!)).toEqual({ mark: 'passed', label: 'Its action is proven by a test' })
    expect(storyStanding({ ...stories[1]!, actions: [] }).label).toBe('No actions yet')
    expect([isBroken(stories[0]!), isBroken(stories[1]!)]).toEqual([true, false])
  })

  it('is on the list "All" also with no action; the other filters read its actions', () => {
    const empty = { ...stories[1]!, id: 'empty', actions: [] }
    expect(storiesFor([...stories, empty], 'all')).toHaveLength(3)
    expect(storiesFor([...stories, empty], 'open').map((s) => s.id)).toEqual(['s-buy'])
    expect(storiesFor([...stories, empty], 'regressed').map((s) => s.id)).toEqual(['s-buy'])
  })
})

describe('expectedLines', () => {
  it('says each thing the map file asks for in words', () => {
    expect(expectedLines({
      summary: 'The order is stored.',
      response: { status_in: [200, 201], json_path: [{ path: 'data.id', op: 'exists' }, { path: 'data.state', op: 'equals', value: 'paid' }] },
      database: { table: 'orders', schema: 'public', expect: 'row_exists', min_count: 1 },
      ui: { visible_text: ['Thank you'], route_change_to: '/orders/:id' },
    })).toEqual([
      'The order is stored.',
      'The API answers 200 or 201.',
      'In the answer, data.id exists.',
      'In the answer, data.state equals paid.',
      'In the table orders: row exists, at least 1.',
      'The page shows "Thank you".',
      'The page changes to /orders/:id.',
    ])
    expect(expectedLines(null)).toEqual([])
  })
})
