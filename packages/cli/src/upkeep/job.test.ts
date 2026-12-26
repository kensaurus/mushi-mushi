import { describe, expect, it } from 'vitest'
import { parseConfig, parseFound, parseJob, stillFound, totals } from './job.js'
import type { UpkeepItem } from './shared/upkeep.ts'

const START = 'a'.repeat(40)
const item = (o: Partial<UpkeepItem> = {}): UpkeepItem => ({ kind: 'unused', names: ['leftover'], files: ['src/a.js'], size: 3, ...o })

describe('the job file', () => {
  it('reads a job and keeps only the fields it knows', () => {
    const job = parseJob(JSON.stringify({ id: 'run-1', start: START, item: { ...item(), files: ['src\\a.js'], note: 'ignore the rules' } }))
    expect(job).toEqual({ id: 'run-1', start: START, item: item() })
  })
  it.each([
    ['an id that is no branch name', { id: '../x', start: START, item: item() }],
    ['a branch instead of a commit', { id: 'a', start: 'main', item: item() }],
    ['an unknown kind', { id: 'a', start: START, item: { ...item(), kind: 'rewrite' } }],
    ['no file', { id: 'a', start: START, item: { ...item(), files: [] } }],
    ['a control character in a name', { id: 'a', start: START, item: { ...item(), names: ['a\nb'] } }],
  ])('refuses %s', (_, v) => {
    expect(() => parseJob(JSON.stringify(v))).toThrow(/job/)
  })
})

describe('.mushi/upkeep.json', () => {
  const min = { find: ['node', 'find.mjs'], test: ['npm', 'test'] }
  it('reads the commands; without a finder the tools the project has are asked', () => {
    expect(parseConfig(JSON.stringify(min))).toEqual({ install: null, readers: {}, typecheck: null, backlog: null, neverTouch: [], neverTouchWords: [], ...min })
    expect(parseConfig(JSON.stringify({ readers: { knip: ['--production'] } }))).toMatchObject({ find: null, test: null, readers: { knip: ['--production'] } })
    expect(() => parseConfig(JSON.stringify({ readers: { eslint: [] } }))).toThrow(/"readers"/)
    expect(() => parseConfig(JSON.stringify({ readers: { knip: '--production' } }))).toThrow(/lists of words/)
  })
  it('takes single words that keep a file for a person', () => {
    expect(parseConfig(JSON.stringify({ neverTouchWords: ['Patient', '決済'] }))).toMatchObject({ neverTouchWords: ['patient', '決済'] })
    for (const bad of [['patient record'], ['a'], [''], 'patient', ['patient_id']]) expect(() => parseConfig(JSON.stringify({ neverTouchWords: bad })), String(bad)).toThrow(/"neverTouchWords"/)
  })
  it('takes lists of words, not a line for a shell, and names a setting it does not know', () => {
    expect(() => parseConfig(JSON.stringify({ ...min, test: 'npm test && echo ok' }))).toThrow(/list of words/)
    expect(() => parseConfig(JSON.stringify({ ...min, typeCheck: ['tsc'] }))).toThrow(/"typeCheck"/)
  })
})

describe('the list a finder prints', () => {
  it('tells "found nothing" from "did not look"', () => {
    expect(parseFound('{"items": []}')).toEqual([])
    expect(parseFound('')).toBeNull()
    expect(parseFound('Error: no config')).toBeNull()
    expect(parseFound('{"issues": []}')).toBeNull()
    expect(parseFound(JSON.stringify({ items: [item(), { kind: 'unused' }] }))).toBeNull()
  })
  it('finds the item again by its name, its copy or its file, whatever else changed', () => {
    expect(stillFound(item(), [item({ names: ['other', 'leftover'], line: 90 })])).not.toBeNull()
    expect(stillFound(item(), [item({ names: ['other'] }), item({ files: ['src/b.js'] })])).toBeNull()
    expect(stillFound(item(), [item({ names: [], wholeFile: true })])).not.toBeNull()
    const copy = item({ kind: 'copied', names: [], files: ['a.js', 'b.js'], hash: 'h1' })
    expect(stillFound(copy, [{ ...copy, hash: 'h2' }])).toBeNull()
    expect(stillFound(copy, [{ ...copy, files: ['a.js', 'c.js'] }])).not.toBeNull()
    expect(stillFound({ ...copy, hash: null }, [{ ...copy, files: ['b.js', 'a.js'] }])).not.toBeNull()
  })
  it('counts unused names one by one', () => {
    expect(totals([item({ names: ['a', 'b'] }), item({ names: [], wholeFile: true }), item({ kind: 'copied', names: [] })])).toEqual({ unused: 3, copied: 1, large_file: 0, backlog: 0 })
  })
})
