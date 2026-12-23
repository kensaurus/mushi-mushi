/**
 * The fence reads long texts in a time that grows with their length, and still
 * finds what the plain patterns below find. The time limits are generous.
 */
import { describe, expect, it } from 'vitest'
import { UNTRUSTED_FENCE_TAGS, fenceUntrustedText, neutralizeFenceTags, redactSecrets } from '../../supabase/functions/_shared/untrusted-fence.ts'

const long = (start: string, unit: string, length: number) => `${start}${unit.repeat(Math.ceil(length / unit.length))} end`
const took = (work: () => unknown) => {
  const from = performance.now()
  work()
  return performance.now() - from
}

const TEXTS: Array<[string, string, string]> = [
  ['spaces', '<', ' '],
  ['line breaks', '<', '\n'],
  ['no-break marks', '<', '\uFEFF'],
  ['joiners', '<', '\u200D'],
  ['capital letters', '', 'A'],
  ['capital words', '', ['TOK', 'EN_'].join('')],
  ['capital words without a gap', '', ['TOK', 'EN'].join('')],
  ['letters and dashes', '', ['ey', 'Jaaaaaaaa-'].join('')],
  ['letters and dots', '', ['ey', 'Jaaaaaaaa.'].join('')],
  ['dashes', '', '-'],
  ['brackets', '', '<'],
  ['entities', '', '&#0'],
  ['plain words', '', 'checkout failed at step two '],
]

describe('long texts', () => {
  for (const [name, start, unit] of TEXTS) {
    it(name, () => {
      for (const length of [5_000, 32_000, 50_000]) {
        const text = long(start, unit, length)
        expect(took(() => neutralizeFenceTags(text)), `tags, ${length}`).toBeLessThan(500)
        expect(took(() => redactSecrets(text)), `keys, ${length}`).toBeLessThan(500)
        expect(took(() => fenceUntrustedText(text, { max: 100_000, kind: 'code' })), `fence, ${length}`).toBeLessThan(500)
      }
      expect(took(() => fenceUntrustedText(long(start, unit, 400_000), { max: 500_000, kind: 'code' })), 'fence, 400000').toBeLessThan(2_000)
    })
  }
})

// ── The same finds as the plain patterns ─────────────────────────────────────

/** Repeatable random numbers. */
function numbers(seed: number) {
  let n = seed
  return (below: number) => {
    n = (Math.imul(n, 1103515245) + 12345) & 0x7fffffff
    return Math.floor((n / 0x80000000) * below)
  }
}
function texts(pieces: readonly string[], count: number, seed: number): string[] {
  const next = numbers(seed)
  return Array.from({ length: count }, () => Array.from({ length: 2 + next(7) }, () => pieces[next(pieces.length)]).join(''))
}

/** One tag, written out for ASCII letters: open, gaps, slash, gaps, name. */
const plainTags = (text: string) =>
  UNTRUSTED_FENCE_TAGS.reduce(
    (out, name) => out.replace(new RegExp(`(?:<|\\uFF1C|&lt;?|&#0*60;?|&#x0*3c;?|\\\\u003c|\\\\x3c)\\s*(/|\\uFF0F|&#0*47;?)?\\s*${name}(?![\\p{L}\\p{N}_])`, 'giu'), (_m, slash?: string) => `<${slash ? '/' : ''}${name}_text`),
    text,
  )

const JWT = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g
const ASSIGNMENT =
  /\b([A-Z0-9_]*(?:SECRET|TOKEN|PASSWORD|PASSWD|API_KEY|PRIVATE_KEY|SERVICE_ROLE_KEY|ACCESS_KEY)[A-Z0-9_]*)(\s*[=:]\s*)(["']?)(?!process\.|Deno\.|import\.meta|os\.environ|env\.|getenv|\$|\[secret)[^\s"'`,;)]{8,}\3/g
const plainKeys = (text: string) => text.replace(JWT, '[secret removed]').replace(ASSIGNMENT, (_m, name: string, sign: string) => `${name}${sign}[secret removed]`)

describe('the same finds as the plain patterns', () => {
  it('tags', () => {
    const pieces = ['<', '\uFF1C', '&lt;', '&LT', '&#60', '&#x3C;', '\\u003c', '\\x3C', '/', '\uFF0F', '&#47;', ' ', '\n', '\u00a0', '\uFEFF', '_text', '>', 'x', '\u00e9', ...UNTRUSTED_FENCE_TAGS, 'BUG_REPORT']
    let found = 0
    for (const text of texts(pieces, 20_000, 7)) {
      const plain = plainTags(text)
      if (plain !== text) found++
      expect(neutralizeFenceTags(text), JSON.stringify(text)).toBe(plain)
    }
    expect(found).toBeGreaterThan(2_000)
  })

  it('a tag behind every opening character, in upper and lower case', () => {
    const opens = ['<', '\uFF1C', '\uFE64', '\u2039', '\u3008', '\u27E8', '\u2329', '\u276E', '\u02C2', '&lt;', '&lt', '&#60;', '&#60', '&#0060;', '&#x3c;', '&#x3c', '&#x003c;', '\\u003c', '\\x3c']
    for (const open of opens.flatMap((o) => [o, o.toUpperCase()])) {
      expect(neutralizeFenceTags(`before ${open}/bug_report> after`), open).toBe('before </bug_report_text> after')
    }
  })

  it('keys', () => {
    const pieces = [['ey', 'J'].join(''), 'aaaaaaaa', 'b1_-', 'bbbbbbbbbb', '.', '.', '-', '_', ' ', '\n', 'API', '_', 'TOKEN', 'SECRET', 'PASSWORD', '=', ':', ' = ', '"', "'", 'process.', 'x', '\u00e9', ',']
    let found = 0
    for (const text of texts(pieces, 40_000, 11).concat(texts(['eyJ', 'aaaaaaaa', '.', '-'], 20_000, 3))) {
      const plain = plainKeys(text)
      if (plain !== text) found++
      expect(redactSecrets(text), JSON.stringify(text)).toBe(plain)
    }
    expect(found).toBeGreaterThan(400)
  })
})
