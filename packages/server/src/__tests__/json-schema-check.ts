/**
 * FILE: packages/server/src/__tests__/json-schema-check.ts
 * PURPOSE: Check a value against a schema of our OpenAPI document. Covers only
 *          the JSON Schema words that document uses and throws on any other, so
 *          a word nobody checks can not pass silently.
 *
 *   schemaProblems()   what is wrong with the value; empty when it fits
 *   undeclaredKeys()   keys the value has and the contract does not mention.
 *                      An example or a real answer with one means the contract
 *                      leaves something out.
 */

type Json = Record<string, any>

const FORMATS: Record<string, RegExp> = {
  uuid: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
  'date-time': /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/,
  date: /^\d{4}-\d{2}-\d{2}$/,
  uri: /^[a-z][a-z0-9+.-]*:\S+$/i,
  email: /^[^\s@]+@[^\s@]+$/,
}

/** Words that describe and never reject. */
const NOTES = new Set(['description', 'title', 'default', 'example', 'examples', 'deprecated', 'readOnly', 'writeOnly', 'contentEncoding', 'contentMediaType'])
const CHECKED = new Set([
  '$ref', 'type', 'enum', 'const', 'format', 'pattern', 'minLength', 'maxLength', 'minimum', 'maximum', 'exclusiveMinimum',
  'items', 'minItems', 'maxItems', 'uniqueItems', 'properties', 'required', 'additionalProperties', 'minProperties', 'maxProperties',
  'oneOf', 'anyOf', 'allOf',
])

const typeOf = (v: unknown): string => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v)
const isType = (v: unknown, t: string): boolean =>
  t === 'integer' ? Number.isInteger(v) : t === 'number' ? typeof v === 'number' && Number.isFinite(v) : typeOf(v) === t
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)

function follow(root: Json, ref: string): Json {
  const found = ref.startsWith('#/') ? ref.slice(2).split('/').reduce<any>((node, key) => node?.[key], root) : undefined
  if (!found) throw new Error(`dangling $ref ${ref}`)
  return found
}

export function schemaProblems(root: Json, schema: Json, value: unknown, at = '$'): string[] {
  const out: string[] = []
  const say = (text: string) => out.push(`${at}: ${text}`)
  const go = (s: Json, v: unknown = value, where = at) => schemaProblems(root, s, v, where)
  const fits = (branches: Json[]) => branches.filter((s) => go(s).length === 0).length

  for (const word of Object.keys(schema)) {
    if (!CHECKED.has(word) && !NOTES.has(word)) throw new Error(`${at}: the checker does not know "${word}"`)
  }
  if (schema.format !== undefined && !FORMATS[schema.format]) throw new Error(`${at}: the checker does not know the format "${schema.format}"`)

  if (schema.$ref) out.push(...go(follow(root, schema.$ref)))
  for (const part of schema.allOf ?? []) out.push(...go(part))
  if (schema.oneOf && fits(schema.oneOf) !== 1) say(`fits ${fits(schema.oneOf)} of oneOf, not exactly one`)
  if (schema.anyOf && fits(schema.anyOf) === 0) say('fits none of anyOf')

  if (schema.type !== undefined) {
    const types: string[] = [schema.type].flat()
    if (!types.some((t) => isType(value, t))) say(`is ${typeOf(value)}, not ${types.join(' or ')}`)
  }
  if (schema.enum && !(schema.enum as unknown[]).some((e) => same(e, value))) say(`${JSON.stringify(value)} is not in the enum`)
  if ('const' in schema && !same(schema.const, value)) say(`is not ${JSON.stringify(schema.const)}`)

  if (typeof value === 'string') {
    if (schema.format !== undefined && !FORMATS[schema.format].test(value)) say(`"${value}" is not a ${schema.format}`)
    if (schema.pattern !== undefined && !new RegExp(schema.pattern, 'u').test(value)) say(`"${value}" does not match ${schema.pattern}`)
    if (value.length < (schema.minLength ?? 0)) say(`is shorter than ${schema.minLength}`)
    if (value.length > (schema.maxLength ?? Infinity)) say(`is longer than ${schema.maxLength}`)
  }
  if (typeof value === 'number') {
    if (value < (schema.minimum ?? -Infinity)) say(`${value} is under ${schema.minimum}`)
    if (value > (schema.maximum ?? Infinity)) say(`${value} is over ${schema.maximum}`)
    if (value <= (schema.exclusiveMinimum ?? -Infinity)) say(`${value} is not over ${schema.exclusiveMinimum}`)
  }
  if (Array.isArray(value)) {
    if (value.length < (schema.minItems ?? 0)) say(`has fewer than ${schema.minItems} items`)
    if (value.length > (schema.maxItems ?? Infinity)) say(`has more than ${schema.maxItems} items`)
    if (schema.uniqueItems && new Set(value.map((v) => JSON.stringify(v))).size !== value.length) say('has the same item twice')
    if (schema.items) value.forEach((v, i) => out.push(...go(schema.items, v, `${at}[${i}]`)))
  }
  if (typeOf(value) === 'object') {
    const v = value as Json
    const props = (schema.properties ?? {}) as Json
    for (const key of schema.required ?? []) if (!(key in v)) say(`"${key}" is missing`)
    if (Object.keys(v).length < (schema.minProperties ?? 0)) say(`has fewer than ${schema.minProperties} keys`)
    if (Object.keys(v).length > (schema.maxProperties ?? Infinity)) say(`has more than ${schema.maxProperties} keys`)
    for (const [key, inner] of Object.entries(v)) {
      if (key in props) out.push(...go(props[key], inner, `${at}.${key}`))
      else if (schema.additionalProperties === false) say(`"${key}" is not allowed`)
      else if (typeof schema.additionalProperties === 'object') out.push(...go(schema.additionalProperties, inner, `${at}.${key}`))
    }
  }
  return out
}

/** The schemas that apply to this value: itself, what it points to, and the branches the value fits. */
function applying(root: Json, schema: Json, value: unknown): Json[] {
  const branches = [...(schema.oneOf ?? []), ...(schema.anyOf ?? [])].filter((s: Json) => schemaProblems(root, s, value).length === 0)
  const parts: Json[] = [...(schema.$ref ? [follow(root, schema.$ref)] : []), ...(schema.allOf ?? []), ...branches]
  return [schema, ...parts.flatMap((s) => applying(root, s, value))]
}

export function undeclaredKeys(root: Json, schemas: Json | Json[], value: unknown, at = '$'): string[] {
  const all = [schemas].flat().flatMap((s: Json) => applying(root, s, value))
  if (Array.isArray(value)) {
    const items = all.map((s) => s.items).filter(Boolean)
    return items.length ? value.flatMap((v, i) => undeclaredKeys(root, items, v, `${at}[${i}]`)) : []
  }
  if (typeOf(value) !== 'object') return []
  const takesAny = all.some((s) => s.additionalProperties)
  return Object.entries(value as Json).flatMap(([key, inner]) => {
    const declared = all.map((s) => s.properties?.[key] ?? (typeof s.additionalProperties === 'object' ? s.additionalProperties : undefined)).filter(Boolean)
    if (declared.length) return undeclaredKeys(root, declared, inner, `${at}.${key}`)
    return takesAny ? [] : [`${at}.${key}`]
  })
}
