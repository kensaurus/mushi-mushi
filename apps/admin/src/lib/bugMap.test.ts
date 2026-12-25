import { describe, expect, it } from 'vitest'
import { bugMapData, MOST_SHARED, planMap } from './bugMap'
import { readGroups } from './bugGroups'

/** Each group is two reports that name the given pages. */
const groups = (named: Record<string, string[]>) =>
  readGroups({ groups: Object.entries(named).map(([id, pages]) => ({ id, project_id: 'app', reports: [0, 1].map((i) => ({ id: `${id}${i}`, status: 'fixed', summary: `Group ${id}`, page: pages[i] ?? null })) })) })

describe('bugMapData', () => {
  it('at first draws only the places groups meet at, with those groups', () => {
    const data = bugMapData(groups({ a: ['/home'], b: ['/home', '/cart'], c: ['/help'], d: [] }), true)
    expect(data.items.map((i) => i.id).sort()).toEqual(['a', 'b', 'page:app:/home'])
    expect(data.items.find((i) => i.kind === 'page')?.groups).toBe(2)
    expect(data).toMatchObject({ unplaced: 1, shared: 1 })
  })

  it('then every place, and only counts a group that names none', () => {
    const data = bugMapData(groups({ a: ['/home'], b: ['/home', '/cart'], c: ['/help'], d: [] }), false)
    expect(data.items.filter((i) => i.kind === 'page')).toHaveLength(3)
    expect(data.items.some((i) => i.id === 'd')).toBe(false)
    expect(data.links).toHaveLength(4)
  })

  it('puts a place with something open before one more groups name', () => {
    const data = bugMapData(readGroups({ groups: [['a', '/closed', 'fixed'], ['b', '/closed', 'fixed'], ['c', '/closed', 'fixed'], ['d', '/open', 'fixed'], ['e', '/open', 'classified']].map(([id, page, status]) => ({ id: id!, project_id: 'app', reports: [0, 1].map((i) => ({ id: `${id}${i}`, status: status!, summary: `Group ${id}`, page: page! })) })) }), true)
    expect(data.items.filter((i) => i.kind === 'page').map((i) => i.name)).toEqual(['/open', '/closed'])
    const at = planMap(data.items, data.links, { width: 300, chip: 100, between: 50 })
    expect(at.get('page:app:/open')!.y).toBeLessThan(at.get('page:app:/closed')!.y)
  })

  it('keeps the same page of two apps apart, and says whose it is only then', () => {
    const two = readGroups({ groups: [['a', 'shop'], ['b', 'shop'], ['c', 'blog']].map(([id, app]) => ({ id: id!, project_id: app!, reports: [0, 1].map((i) => ({ id: `${id}${i}`, status: 'fixed', summary: `Group ${id}`, page: '/home' })) })) })
    const data = bugMapData(two, false)
    expect(data.items.filter((i) => i.kind === 'page').map((i) => [i.name, i.app, i.groups])).toEqual([['/home', 'shop', 2], ['/home', 'blog', 1]])
    expect(data.shared).toBe(1)
    expect(data.links.find((l) => l.from === 'c')?.to).toBe('page:blog:/home')
    expect(data.items.find((i) => i.id === 'c')?.app).toBe('blog')
    expect(bugMapData(two.filter((g) => g.project_id === 'shop'), false).items.every((i) => i.app === undefined)).toBe(true)
  })

  it('never draws more shared places than a person can follow', () => {
    const many = Object.fromEntries(Array.from({ length: MOST_SHARED + 3 }, (_, i) => [[`x${i}`, [`/p${i}`]], [`y${i}`, [`/p${i}`]]]).flat() as Array<[string, string[]]>)
    expect(bugMapData(groups(many), true).items.filter((i) => i.kind === 'page')).toHaveLength(MOST_SHARED)
  })
})

it('planMap gives every item its own spot, groups left of what they name', () => {
  const { items, links } = bugMapData(groups({ a: ['/home'], b: ['/home', '/cart'], c: ['/help'] }), false)
  const at = planMap(items, links, { width: 700, chip: 200, between: 90 })
  expect(at.size).toBe(items.length)
  expect(new Set([...at.values()].map((p) => `${p.x}:${p.y}`)).size).toBe(items.length)
  for (const l of links) expect(at.get(l.from)!.x).toBeLessThan(at.get(l.to)!.x)
})
