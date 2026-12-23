/**
 * The limits parseInventoryYaml checks before the text reaches the YAML parser:
 * length, nesting and the names in one group, each refused in a plain sentence.
 * parseInventory in packages/inventory-schema has a copy of these limits, so a
 * local check says what the server says: every case here runs through both.
 */
import { parse } from 'yaml'
import { describe, expect, it } from 'vitest'
import { parseInventory } from '../../../inventory-schema/src/index.ts'
import { MAX_INVENTORY_YAML_CHARS, parseInventoryYaml } from '../../supabase/functions/_shared/inventory.ts'

const LARGEST_STORED = 13_328
const head = (pages: string) => `schema_version: '2.0'\napp:\n  id: shop\n  name: Shop\n  base_url: https://shop.example\nuser_stories: []\npages:\n${pages}`
const page = (i: number) => `  - id: page-${i}\n    path: /p${i}\n    title: "Page ${i} [draft"\n    elements: []\n`
const issue = (raw: string) => {
  const [server, local] = [parseInventoryYaml(raw).issues[0]!, parseInventory(raw).issues[0]!]
  expect(local).toEqual(server)
  return server
}
/** Fill up to the longest text that is read. */
const full = (unit: string) => unit.repeat(Math.ceil(MAX_INVENTORY_YAML_CHARS / unit.length)).slice(0, MAX_INVENTORY_YAML_CHARS)

describe('what is read', () => {
  it('leaves at least three times the room of the largest stored inventory', () => {
    expect(MAX_INVENTORY_YAML_CHARS).toBeGreaterThanOrEqual(LARGEST_STORED * 3)
  })

  it('an inventory four times as long as the largest one loads', () => {
    const raw = head(Array.from({ length: 700 }, (_, i) => page(i)).join(''))
    expect(raw.length).toBeGreaterThan(LARGEST_STORED * 4)
    const result = parseInventoryYaml(raw)
    expect(result.issues).toEqual([])
    expect(result.inventory!.pages).toHaveLength(700)
    expect(parseInventory(raw).inventory!.pages).toHaveLength(700)
  })

  it('an error names its line and column', () => {
    expect(issue('a: 1\nb: ]\n')).toMatchObject({ path: '$', code: 'YAML_PARSE', message: expect.stringMatching(/ at line 2, column 4$/) })
    expect(() => parse('a: 1\nb: ]\n')).toThrow(/ at line 2, column 4/)
    expect(issue('a: 1\na: 2\n').message).toMatch(/^Map keys must be unique at line \d, column 1$/)
    expect(issue('a: 1\n---\nb: 2\n').message).toContain('multiple documents')
  })
})

describe('what is refused, in a plain sentence', () => {
  it('a text that is too long', () => {
    expect(issue(`${full('#')}#`)).toEqual({ path: '$', code: 'YAML_TOO_LARGE', message: 'This inventory is too long: 100,001 characters. At most 100,000 are read.' })
  })

  it.each([
    ['brackets', full('[')],
    ['braces', '{a: '.repeat(500)],
    ['lists', full('- ')],
    ['question marks', full('? ')],
    ['indented names', Array.from({ length: 200 }, (_, i) => `${' '.repeat(i)}a:`).join('\n')],
    ['brackets closed in a comment', full('[ #]\n')],
  ])('too many levels: %s', (_name, raw) => {
    expect(issue(raw)).toEqual({ path: '$', code: 'YAML_TOO_LARGE', message: 'This inventory is nested too deeply. At most 50 levels are read.' })
  })

  it.each([
    ['one a line', Array.from({ length: 1_100 }, (_, i) => `k${i}: 1`).join('\n')],
    ['in braces', `{${Array.from({ length: 1_100 }, (_, i) => `k${i}: 1`).join(', ')}}`],
  ])('too many names in one group: %s', (_name, raw) => {
    expect(issue(raw)).toEqual({ path: '$', code: 'YAML_TOO_LARGE', message: 'One group of this inventory holds too many names. At most 1,000 are read.' })
  })
})

describe('the limits are the same in both copies', () => {
  const names = (n: number) => Array.from({ length: n }, (_, i) => `k${i}: 1`).join('\n')
  const levels = (n: number) => `${'['.repeat(n)}${']'.repeat(n)}`
  const codes = (raw: string) => [parseInventoryYaml(raw), parseInventory(raw)].map((r) => r.issues[0]!.code === 'YAML_TOO_LARGE')

  it('the last text that is read and the first that is not', () => {
    expect(codes(full('#'))).toEqual([false, false])
    expect(codes(`${full('#')}#`)).toEqual([true, true])
    expect(codes(names(1_000))).toEqual([false, false])
    expect(codes(names(1_001))).toEqual([true, true])
    const first = Array.from({ length: 60 }, (_, i) => i + 1).find((n) => codes(levels(n))[0])!
    expect(first).toBeGreaterThan(40)
    expect(codes(levels(first - 1))).toEqual([false, false])
    expect(codes(levels(first))).toEqual([true, true])
  })
})

describe('the longest text answers in seconds', () => {
  it.each([full(']'), full('&a '), `[${full(',').slice(1)}`, full('[]\n'), full('!!str '), full('"a" '), full(': \n'), full('- \n'), full('%a\n')].map((raw) => [raw.slice(0, 6).trim(), raw]))('%s', (_name, raw) => {
    for (const read of [parseInventoryYaml, parseInventory]) {
      const start = performance.now()
      expect(read(raw).ok).toBe(false)
      expect(performance.now() - start).toBeLessThan(5_000)
    }
  }, 60_000)
})
