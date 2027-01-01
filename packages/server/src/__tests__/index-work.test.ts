/**
 * What the codebase index reads next, what it may drop, when a run ends, and
 * the line Explore shows (_shared/index-work.ts).
 */
import { describe, expect, it } from 'vitest'
import { IndexBudget, indexNote, isCurrent, planIndexRemoval, planIndexSwap, planIndexWork, SWAP_PER_SWEEP, type IndexedFile } from '../../supabase/functions/_shared/index-work.ts'

const held = (over: Partial<IndexedFile> = {}): IndexedFile => ({
  live: true, sha: null, parts: 1, writtenAt: '2026-11-01T00:00:00Z', failedAt: null, uploaded: false, ...over,
})
const file = (path: string, sha = `new-${path}`) => ({ path, sha })
const paths = (files: Array<{ path: string }>) => files.map((f) => f.path)

describe('isCurrent', () => {
  it('the same blob id and live parts', () => {
    expect(isCurrent(file('a.ts', 'x'), held({ sha: 'x' }))).toBe(true)
    expect(isCurrent(file('a.ts', 'y'), held({ sha: 'x' }))).toBe(false)
    expect(isCurrent(file('a.ts', 'x'), undefined)).toBe(false)
    expect(isCurrent({ path: 'a.ts', sha: null }, held({ sha: null }))).toBe(false)
  })

  it('a file whose parts were marked as deleted is read again; one that never had parts is not', () => {
    expect(isCurrent(file('a.ts', 'x'), held({ sha: 'x', live: false, parts: 3 }))).toBe(false)
    expect(isCurrent(file('empty.ts', 'x'), held({ sha: 'x', live: false, parts: 0 }))).toBe(true)
  })
})

describe('planIndexWork', () => {
  it('a file with the same blob id is never read, whatever its age', () => {
    const state = new Map([['src/a.ts', held({ sha: 'x', writtenAt: '2020-01-01T00:00:00Z' })]])
    expect(planIndexWork({ files: [file('src/a.ts', 'x')], state, framePaths: ['src/a.ts'], planCap: 10 })).toEqual([])
  })

  it('frames first, then changed, new, never compared (oldest first), and failed ones last', () => {
    const state = new Map([
      ['src/changed.ts', held({ sha: 'old' })],
      ['src/young.ts', held({ writtenAt: '2026-12-01T00:00:00Z' })],
      ['src/old.ts', held({ writtenAt: '2026-06-01T00:00:00Z' })],
      ['src/frame.ts', held({ sha: 'old' })],
      ['src/fails-now.ts', held({ sha: 'old', failedAt: '2026-12-20T10:00:00Z' })],
      ['src/failed-before.ts', held({ sha: 'old', failedAt: '2026-12-20T08:00:00Z' })],
    ])
    const files = ['src/young.ts', 'src/fails-now.ts', 'src/new.ts', 'src/old.ts', 'src/failed-before.ts', 'src/changed.ts', 'src/frame.ts'].map((p) => file(p))
    expect(paths(planIndexWork({ files, state, framePaths: ['src/frame.ts'], planCap: 100 }))).toEqual([
      'src/frame.ts', 'src/changed.ts', 'src/new.ts', 'src/old.ts', 'src/young.ts', 'src/failed-before.ts', 'src/fails-now.ts',
    ])
  })

  it('new files only fill the plan; changed ones are always read; a frame file goes past the plan', () => {
    const state = new Map([['src/a.ts', held({ sha: 'old' })], ['src/b.ts', held({ sha: 'new-src/b.ts' })]])
    const files = ['src/a.ts', 'src/b.ts', 'src/c.ts', 'src/d.ts', 'src/e.ts'].map((p) => file(p))
    expect(paths(planIndexWork({ files, state, framePaths: [], planCap: 3 }))).toEqual(['src/a.ts', 'src/c.ts'])
    expect(paths(planIndexWork({ files, state, framePaths: [], planCap: 2 }))).toEqual(['src/a.ts'])
    expect(paths(planIndexWork({ files, state, framePaths: ['src/e.ts'], planCap: 2 }))).toEqual(['src/e.ts', 'src/a.ts'])
  })

  it('application source comes before tests among new files', () => {
    const files = ['tests/a.test.ts', 'src/z.ts'].map((p) => file(p))
    expect(paths(planIndexWork({ files, state: new Map(), framePaths: [], planCap: 1 }))).toEqual(['src/z.ts'])
  })
})

describe('planIndexSwap', () => {
  /** Sweeps until nothing is left to do, `perRun` files at a time. */
  function sweep(files: ReturnType<typeof file>[], state: Map<string, IndexedFile>, planCap: number, framePaths: string[] = [], perRun = 2) {
    const removed: string[] = []
    for (let run = 0; run < 50; run++) {
      const out = planIndexSwap({ files, state, framePaths, planCap })
      for (const p of out) state.delete(p)
      removed.push(...out)
      const work = planIndexWork({ files, state, framePaths, planCap })
      if (out.length + work.length === 0) return { removed, live: [...state].filter(([, f]) => f.live).map(([p]) => p).sort() }
      for (const f of work.slice(0, perRun)) state.set(f.path, held({ sha: f.sha }))
    }
    throw new Error('the sweep never ends')
  }
  const at = (paths: string[], over: Partial<IndexedFile> = {}) => new Map(paths.map((p) => [p, held({ sha: `new-${p}`, ...over })] as const))

  it('a full index lets new code in and tests out, once, and stays at the limit', () => {
    const inside = ['src/a.ts', 'scripts/x.mjs', 'src/a.test.ts', 'src/b.test.ts', 'tests/c.ts']
    const files = [...inside, 'src/new1.ts', 'src/new2.ts', 'src/new3.ts', 'src/new.test.ts'].map((p) => file(p))
    const { removed, live } = sweep(files, at(inside), 5)
    expect(removed.sort()).toEqual(['src/a.test.ts', 'src/b.test.ts', 'tests/c.ts'])
    expect(live).toEqual(['scripts/x.mjs', 'src/a.ts', 'src/new1.ts', 'src/new2.ts', 'src/new3.ts'])
  })

  it('takes only the places that are missing, and none while there is room or no new code', () => {
    const files = ['src/a.test.ts', 'src/b.test.ts', 'src/new1.ts', 'src/new2.ts'].map((p) => file(p))
    const state = at(['src/a.test.ts', 'src/b.test.ts'])
    expect(planIndexSwap({ files, state, framePaths: [], planCap: 3 })).toEqual(['src/a.test.ts'])
    expect(planIndexSwap({ files, state, framePaths: [], planCap: 4 })).toEqual([])
    expect(planIndexSwap({ files: files.slice(0, 2), state, framePaths: [], planCap: 2 })).toEqual([])
  })

  it('tests and docs go before scripts, a bounded number per sweep, and none of them ever comes back', () => {
    const scripts = Array.from({ length: 60 }, (_, i) => `scripts/s${i}.mjs`)
    const tests = Array.from({ length: 200 }, (_, i) => `src/t${i}.test.ts`)
    const code = Array.from({ length: 230 }, (_, i) => `src/new${i}.ts`)
    const files = [...scripts, ...tests, ...code].map((p) => file(p))
    const state = at([...scripts, ...tests])
    const gone = new Set<string>()
    const perSweep: number[] = []
    for (let run = 0; run < 6; run++) {
      const out = planIndexSwap({ files, state, framePaths: [], planCap: 260 })
      for (const p of out) { state.delete(p); gone.add(p) }
      perSweep.push(out.length)
      if (run < 2) expect(out.every((p) => p.endsWith('.test.ts'))).toBe(true)
      const work = planIndexWork({ files, state, framePaths: [], planCap: 260 })
      expect(work.filter((f) => gone.has(f.path))).toEqual([])
      for (const f of work) state.set(f.path, held({ sha: f.sha }))
      expect(state.size).toBe(260)
    }
    expect(perSweep).toEqual([SWAP_PER_SWEEP, SWAP_PER_SWEEP, 30, 0, 0, 0])
    expect(code.every((p) => state.has(p))).toBe(true)
    expect(scripts.filter((p) => state.has(p))).toHaveLength(30)
  })

  it('code never makes room for code; a file of an open error and an uploaded one stay', () => {
    const inside = ['src/a.ts', 'src/frame.test.ts', 'src/sent.test.ts']
    const state = at(inside)
    state.set('src/sent.test.ts', held({ uploaded: true }))
    const files = [...inside, 'src/new.ts'].map((p) => file(p))
    expect(planIndexSwap({ files, state, framePaths: ['src/frame.test.ts'], planCap: 3 })).toEqual([])
  })

  it('a file that always fails keeps one place empty and pushes nothing more out', () => {
    const files = ['src/a.test.ts', 'src/b.test.ts', 'src/broken.ts'].map((p) => file(p))
    const state = at(['src/a.test.ts', 'src/b.test.ts'])
    expect(planIndexSwap({ files, state, framePaths: [], planCap: 2 })).toEqual(['src/a.test.ts'])
    state.delete('src/a.test.ts')
    state.set('src/broken.ts', held({ live: false, parts: null, failedAt: '2026-12-20T08:00:00Z' }))
    expect(planIndexSwap({ files, state, framePaths: [], planCap: 2 })).toEqual([])
    expect(paths(planIndexWork({ files, state, framePaths: [], planCap: 2 }))).toEqual(['src/broken.ts'])
  })

  it('a file that cannot be read pushes nothing out', () => {
    const files = ['src/a.test.ts', 'src/broken.ts'].map((p) => file(p))
    const state = at(['src/a.test.ts'])
    state.set('src/broken.ts', held({ live: false, parts: null, failedAt: '2026-12-20T08:00:00Z' }))
    expect(planIndexSwap({ files, state, framePaths: [], planCap: 1 })).toEqual([])
  })

  it('a plan that got smaller empties nothing', () => {
    const inside = ['src/a.ts', 'src/b.ts', 'src/c.ts', 'src/a.test.ts']
    expect(planIndexSwap({ files: [...inside, 'src/new.ts'].map((p) => file(p)), state: at(inside), framePaths: [], planCap: 2 })).toEqual([])
  })
})

describe('planIndexRemoval', () => {
  const many = (n: number, over: Partial<IndexedFile> = {}) =>
    new Map(Array.from({ length: n }, (_, i) => [`src/f${i}.ts`, held(over)] as const))
  const treeOf = (...p: string[]) => new Set(p)
  const all = () => true

  it('only files that no repo of the app has, and that a sweep would index', () => {
    const state = new Map([['src/a.ts', held()], ['src/gone.ts', held()], ['api/b.ts', held()], ['vendor/x.ts', held()], ['src/dead.ts', held({ live: false })]])
    const plan = planIndexRemoval({ state, trees: [treeOf('src/a.ts'), treeOf('api/b.ts')], eligible: (p) => !p.startsWith('vendor/'), outsideFilter: [] })
    expect(plan).toEqual({ remove: ['src/gone.ts'], held: null })
  })

  it('a file sent with `mushi index` is in no tree and stays', () => {
    const state = new Map([['src/a.ts', held()], ['src/sent.ts', held({ uploaded: true })]])
    expect(planIndexRemoval({ state, trees: [treeOf('src/a.ts')], eligible: all, outsideFilter: [] }).remove).toEqual([])
  })

  it('more than 30 % and more than 50 files: none go, and it says how many', () => {
    const state = many(200)
    const keep = (n: number) => treeOf(...[...state.keys()].slice(0, n))
    expect(planIndexRemoval({ state, trees: [keep(139)], eligible: all, outsideFilter: [] })).toEqual({ remove: [], held: { files: 61, of: 200 } })
    // Exactly 30 % is still a cleanup.
    expect(planIndexRemoval({ state, trees: [keep(140)], eligible: all, outsideFilter: [] }).remove).toHaveLength(60)
  })

  it('a small app may lose up to 50 files whatever the share', () => {
    const state = many(60)
    expect(planIndexRemoval({ state, trees: [treeOf('src/f0.ts', 'src/f1.ts', 'src/f2.ts', 'src/f3.ts', 'src/f4.ts', 'src/f5.ts', 'src/f6.ts', 'src/f7.ts', 'src/f8.ts', 'src/f9.ts')], eligible: all, outsideFilter: [] }).remove).toHaveLength(50)
  })

  it('files a changed scope leaves out count too', () => {
    const state = many(200)
    const everything = treeOf(...state.keys())
    const outside = [...state.keys()].slice(0, 100)
    expect(planIndexRemoval({ state, trees: [everything], eligible: all, outsideFilter: outside })).toEqual({ remove: [], held: { files: 100, of: 200 } })
    expect(planIndexRemoval({ state, trees: [everything], eligible: all, outsideFilter: outside.slice(0, 40) }).remove).toHaveLength(40)
  })
})

describe('IndexBudget', () => {
  it('ends by files, by work and by time', () => {
    let now = 0
    const b = () => new IndexBudget({ files: 10, work: 100, ms: 1000 }, () => now)
    const files = b()
    files.spend({ files: 4, checked: 1, embedded: 0 })
    expect(files.room()).toBe(6)
    const work = b()
    work.spend({ files: 1, checked: 50, embedded: 49 })
    expect(work.room()).toBe(9)
    work.spendOnLists('r1', 100)
    expect(work.room()).toBe(9)
    work.spendOnLists('r2', 100)
    expect(work.room()).toBe(0)
    const time = b()
    now = 1000
    expect(time.room()).toBe(0)
  })
})

describe('a very long file list', () => {
  it('leaves the first repo room for one group, and the next repos none', () => {
    const b = new IndexBudget({ files: 10, work: 100, ms: 1000 }, () => 0)
    b.spendOnLists('r1', 60_000)
    b.spendOnLists('r1', 60_000)
    expect(b.room()).toBe(10)
    b.spendOnLists('r2', 200)
    expect(b.room()).toBe(0)
  })
})

describe('indexNote', () => {
  it('nothing to say when the index is up to date or was never counted', () => {
    expect(indexNote([{ index_files_behind: 0, index_gone_held: null }, { index_files_behind: null }])).toBeNull()
  })

  it('adds up the repos of the app', () => {
    expect(indexNote([{ index_files_behind: 1200 }, { index_files_behind: 14 }]))
      .toBe('1,214 files still to be indexed. Until then, answers can miss their latest changes.')
    expect(indexNote([{ index_files_behind: 1 }])).toBe('1 file still to be indexed. Until then, answers can miss its latest changes.')
  })

  it('says when too many files are missing, once per app', () => {
    const h = { files: 412, of: 1648 }
    expect(indexNote([{ index_files_behind: 0, index_gone_held: h }, { index_gone_held: h }])).toBe(
      '412 of 1,648 indexed files are not in the repository any more. That is more than Mushi Mushi removes on its own, so nothing was removed. Check the branch and the path filter.',
    )
  })
})
