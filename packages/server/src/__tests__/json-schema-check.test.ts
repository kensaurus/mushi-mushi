/**
 * FILE: packages/server/src/__tests__/json-schema-check.test.ts
 * PURPOSE: The checker behind the OpenAPI example test rejects what it should,
 *          one case per word, and refuses a word it does not know.
 */
import { describe, expect, it } from 'vitest'
import { schemaProblems, undeclaredKeys } from './json-schema-check.ts'

const ROOT = { components: { schemas: { Pet: { type: 'object', required: ['name'], properties: { name: { type: 'string' } } } } } }
const PET = { $ref: '#/components/schemas/Pet' }

describe('schemaProblems', () => {
  it.each<[string, Record<string, unknown>, unknown, unknown]>([
    ['$ref', PET, { name: 'a' }, {}],
    ['type', { type: 'integer' }, 1, 1.5],
    ['type list', { type: ['string', 'null'] }, null, 1],
    ['enum', { enum: ['a', null] }, null, 'b'],
    ['const', { const: true }, true, false],
    ['format uuid', { type: 'string', format: 'uuid' }, '00000000-0000-4000-8000-000000000001', 'nope'],
    ['format date-time', { type: 'string', format: 'date-time' }, '2026-01-15T09:30:00.000Z', '2026-01-15'],
    ['format uri', { type: 'string', format: 'uri' }, 'https://example.com/a', 'example'],
    ['pattern', { type: 'string', pattern: '^a+$' }, 'aa', 'ab'],
    ['minLength', { type: 'string', minLength: 2 }, 'ab', 'a'],
    ['maxLength', { type: 'string', maxLength: 1 }, 'a', 'ab'],
    ['minimum', { type: 'number', minimum: 1 }, 1, 0],
    ['maximum', { type: 'number', maximum: 1 }, 1, 2],
    ['exclusiveMinimum', { type: 'number', exclusiveMinimum: 0 }, 1, 0],
    ['items', { type: 'array', items: { type: 'string' } }, ['a'], [1]],
    ['minItems', { type: 'array', minItems: 1 }, [1], []],
    ['maxItems', { type: 'array', maxItems: 1 }, [1], [1, 2]],
    ['uniqueItems', { type: 'array', uniqueItems: true }, [1, 2], [1, 1]],
    ['required', { type: 'object', required: ['a'] }, { a: 1 }, {}],
    ['properties', { type: 'object', properties: { a: { type: 'string' } } }, { a: 'x' }, { a: 1 }],
    ['additionalProperties false', { type: 'object', additionalProperties: false }, {}, { a: 1 }],
    ['additionalProperties schema', { type: 'object', additionalProperties: { type: 'string' } }, { a: 'x' }, { a: 1 }],
    ['minProperties', { type: 'object', minProperties: 1 }, { a: 1 }, {}],
    ['maxProperties', { type: 'object', maxProperties: 1 }, { a: 1 }, { a: 1, b: 2 }],
    ['oneOf', { oneOf: [{ type: 'number' }, { type: 'integer' }] }, 1.5, 1],
    ['anyOf', { anyOf: [{ type: 'string' }, { type: 'integer' }] }, 1, null],
    ['allOf', { allOf: [PET, { type: 'object', required: ['age'] }] }, { name: 'a', age: 1 }, { name: 'a' }],
  ])('%s', (_word, schema, good, bad) => {
    expect(schemaProblems(ROOT, schema, good)).toEqual([])
    expect(schemaProblems(ROOT, schema, bad)).not.toEqual([])
  })

  it('refuses a word, a format or a pointer it does not know', () => {
    expect(() => schemaProblems(ROOT, { not: { type: 'string' } }, 1)).toThrow('does not know "not"')
    expect(() => schemaProblems(ROOT, { type: 'string', format: 'ipv4' }, 'x')).toThrow('format "ipv4"')
    expect(() => schemaProblems(ROOT, { $ref: '#/components/schemas/Cat' }, {})).toThrow('dangling')
  })
})

describe('undeclaredKeys', () => {
  it('names a key the contract leaves out, however deep', () => {
    expect(undeclaredKeys(ROOT, PET, { name: 'a', age: 1 })).toEqual(['$.age'])
    expect(undeclaredKeys(ROOT, { type: 'array', items: PET }, [{ name: 'a' }, { name: 'b', age: 1 }])).toEqual(['$[1].age'])
    expect(undeclaredKeys(ROOT, { oneOf: [PET, { type: 'null' }] }, { name: 'a', age: 1 })).toEqual(['$.age'])
  })

  it('accepts a key another part of allOf declares, and any key of an open object', () => {
    const both = { allOf: [PET, { type: 'object', properties: { age: { type: 'integer' } } }] }
    expect(undeclaredKeys(ROOT, both, { name: 'a', age: 1 })).toEqual([])
    expect(undeclaredKeys(ROOT, { type: 'object', additionalProperties: true }, { a: { b: 1 } })).toEqual([])
  })
})
