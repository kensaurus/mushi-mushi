/**
 * FILE: sec1214-postgrest-or-input.test.ts
 * PURPOSE: Request input inside a PostgREST `.or()` string cannot add
 *          conditions. Before 2026-12-14 the plugin routes put the :slug path
 *          segment and the codebase name search put `query` / `scope_prefix`
 *          into `.or()` raw, where a `,` starts a new condition and `(` `)`
 *          open a group. Values now go through _shared/postgrest-filter.ts.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { orFilterTerm, orQuote } from '../../supabase/functions/_shared/postgrest-filter.ts'

const ROUTES = resolve(__dirname, '../../supabase/functions/api/routes')

describe('orQuote', () => {
  it('keeps a value with filter syntax as one quoted literal', () => {
    expect(orQuote('slack')).toBe('"slack"')
    expect(orQuote('x,id.neq.0')).toBe('"x,id.neq.0"')
    expect(orQuote('a"),or(b')).toBe('"a\\"),or(b"')
    expect(orQuote('c:\\dir')).toBe('"c:\\\\dir"')
  })

  it('leaves no unescaped quote that could end the literal early', () => {
    const inner = orQuote('evil",plugin_slug.neq."x').slice(1, -1)
    expect(inner.replace(/\\./g, '')).not.toContain('"')
  })
})

describe('orFilterTerm', () => {
  it('turns grouping and separators into spaces and escapes wildcards', () => {
    expect(orFilterTerm('src/a,project_id.neq.x)')).toBe('src/a project\\_id.neq.x ')
    expect(orFilterTerm('50%')).toBe('50\\%')
  })
})

/** The `${...}` expressions inside `.or(` template literals of a route file. */
function orInterpolations(file: string): string[] {
  const src = readFileSync(resolve(ROUTES, file), 'utf8')
  const out: string[] = []
  let at = src.indexOf('.or(`')
  while (at !== -1) {
    // Walk the template literal; collect each top-level ${...} with brace depth.
    let i = at + 5
    while (i < src.length && src[i] !== '`') {
      if (src[i] === '\\') i += 2
      else if (src[i] === '$' && src[i + 1] === '{') {
        let depth = 1
        const start = i + 2
        i = start
        while (depth > 0) {
          if (src[i] === '{') depth++
          else if (src[i] === '}') depth--
          i++
        }
        out.push(src.slice(start, i - 1).trim())
      } else i++
    }
    at = src.indexOf('.or(`', i)
  }
  return out
}

describe('the .or() strings that carry request input', () => {
  it('plugins: the :slug path segment never reaches .or() raw', () => {
    const src = readFileSync(resolve(ROUTES, 'plugins-marketplace.ts'), 'utf8')
    expect(src).not.toMatch(/\.or\(`[^`]*\$\{slug\}/)
    expect(orInterpolations('plugins-marketplace.ts')).toEqual([])
  })

  it('codebase name search: query and scope prefix are escaped or quoted', () => {
    const exprs = orInterpolations('project-codebase.ts')
    expect(exprs.length).toBeGreaterThan(0)
    for (const e of exprs) expect(e === 'needle' || e.startsWith('orQuote(')).toBe(true)
    const src = readFileSync(resolve(ROUTES, 'project-codebase.ts'), 'utf8')
    expect(src).toMatch(/const needle = orFilterTerm\(/)
  })

  it('Ask Mushi mention search: the ?q= term is escaped before it reaches .or()', () => {
    const src = readFileSync(resolve(ROUTES, 'ask-mushi.ts'), 'utf8')
    expect(src).toMatch(/const term = orFilterTerm\(q\)/)
    // `id` in mention resolution is bounded by MENTION_RE: no `,` `(` `)` possible.
    expect(src).toMatch(/const MENTION_RE = \/@\(report\|fix\|branch\|page\|project\):\(\[a-zA-Z0-9_\\-\/\.\]\+\)\/g/)
    for (const e of orInterpolations('ask-mushi.ts')) expect(['term', 'id']).toContain(e)
  })
})
