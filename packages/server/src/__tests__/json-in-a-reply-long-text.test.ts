/**
 * The JSON block of a model's reply is found in one read, also when the block
 * is never closed or starts with many blank lines.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { extractJsonObject } from '../../supabase/functions/_shared/cursor-review.ts'
import { parseVerifyResult } from '../../supabase/functions/_shared/fix-verify.ts'
import { verdictsOf } from '../../supabase/functions/_shared/report-provenance.ts'
import { auditFindingCount } from '../../supabase/functions/_shared/skill-audit-steps.ts'

vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ withSentry: (_name: string, fn: unknown) => fn, reportError: vi.fn(), reportMessage: vi.fn(), tagLangfuseTrace: vi.fn(), ensureSentry: vi.fn() }))

const READERS = { extractJsonObject, parseVerifyResult, verdictsOf, auditFindingCount }

describe('a long reply', () => {
  it.each(Object.entries(READERS))('%s stays quick', (_name, read) => {
    const slow = ['\n', '\n ', ' ', '```\n', '``` ', '```a'].filter((piece) => {
      const start = performance.now()
      read('```json' + piece.repeat(Math.ceil(200_000 / piece.length)))
      return performance.now() - start > 500
    })
    expect(slow).toEqual([])
  }, 60_000)
})

describe('the block is read as before', () => {
  it.each(['```json\n{X}\n```', '```\n\n  {X}```', 'Text\n```JSON \r\n{X}\r\n```\nmore'])('%j', (shape) => {
    expect(extractJsonObject(shape.replace('{X}', '{"a":1}'))).toBe('{"a":1}')
    expect(auditFindingCount(shape.replace('{X}', '{"findings":[1,2]}'))).toBe(2)
    expect(verdictsOf(shape.replace('{X}', '{"verdicts":[{"finding":1,"verdict":"confirmed"}]}'))).toEqual([{ finding: '1', verdict: 'confirmed' }])
  })
})

describe.each(['story-mapper', 'inventory-propose'])('%s', (name) => {
  let read: (text: string) => unknown
  beforeAll(async () => {
    ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined }, serve: () => {} }
    read = ((await import(`../../supabase/functions/${name}/index.ts`)) as { extractFencedJson: typeof read }).extractFencedJson
  }, 60_000)

  it('reads the block of a normal reply', () => {
    expect(read('Here is the inventory:\n```json\n{"pages":[{"id":"home"}]}\n```\nAnything else?')).toEqual({ pages: [{ id: 'home' }] })
    expect(read('```\n\n  {"a":1}\n```')).toEqual({ a: 1 })
  })

  it('reads a reply without a block', () => {
    expect(read('\n {"pages":[]} \n')).toEqual({ pages: [] })
    expect(() => read('Sorry, I cannot do that.')).toThrow()
  })

  it('a long run of blank lines stays quick, with and without the end of the block', () => {
    const blank = '\n'.repeat(200_000)
    const start = performance.now()
    expect(read(`\`\`\`json${blank}{"a":1}\n\`\`\``)).toEqual({ a: 1 })
    expect(() => read(`\`\`\`json${blank}`)).toThrow()
    expect(performance.now() - start).toBeLessThan(2_000)
  }, 120_000)
})
