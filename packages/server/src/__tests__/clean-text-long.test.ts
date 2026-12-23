/**
 * The two cleaners every report passes (sanitizeForLLM, scrubPii / scrubCode)
 * stay quick on long texts, and find what their plain patterns find.
 */
import { describe, expect, it } from 'vitest'
import { sanitizeForLLM, stripHtmlComments } from '../../supabase/functions/_shared/sanitize.ts'
import { scrubCode, scrubParams, scrubPii } from '../../supabase/functions/_shared/pii-scrubber.ts'

const LONG = 32_000
const fill = (unit: string) => unit.repeat(Math.ceil(LONG / unit.length))

/** Generous, for a slow machine. */
const LIMIT_MS = 500

const UNITS = [' ', '\t', '\n', 'a', 'a-', 'a.', '1.', '1 ', '1-', '-', '.', '=', '/', '<', '< ', '<!--', '[ ', '# ', '@', 'a@', 'a@b.', 'eyJ', 'eyJ-', 'eyJ.', 'sk-', 'xoxb-', 'a:', 'a/']
const HEADS = ['', '<', '</', '[', '###', 'you', 'act as', 'a@', 'eyJa.', 'eyJa.b.', 'aws_secret_access_key', '+1 ']

describe('long texts', () => {
  for (const [name, clean] of [
    ['sanitizeForLLM', (t: string) => sanitizeForLLM(t).text],
    ['scrubPii', scrubPii],
    ['scrubCode', scrubCode],
  ] as const) {
    it(`${name} is quick on ${LONG.toLocaleString('en')} characters of any kind`, () => {
      const slow: string[] = []
      for (const head of HEADS) {
        for (const unit of UNITS) {
          const text = `${head}${fill(unit)}!`
          const start = performance.now()
          clean(text)
          const ms = performance.now() - start
          if (ms > LIMIT_MS) slow.push(`${JSON.stringify(head)} + ${JSON.stringify(unit)}: ${Math.round(ms)} ms`)
        }
      }
      expect(slow).toEqual([])
    }, 120_000)
  }
})

/** A repeatable stream of numbers, so a failure can be run again. */
function numbers(seed: number) {
  let s = seed
  return (below: number) => {
    s = (Math.imul(s, 1_103_515_245) + 12_345) & 0x7fffffff
    return (s >>> 8) % below
  }
}

const texts = (pieces: string[], count: number, seed: number) => {
  const next = numbers(seed)
  return Array.from({ length: count }, () => Array.from({ length: 1 + next(12) }, () => pieces[next(pieces.length)]).join(''))
}

it('an address with many parameters is quick', () => {
  const url = new URL(`https://app.example/?${Array.from({ length: 6_000 }, (_, i) => `p${i}=1`).join('&')}`)
  const start = performance.now()
  scrubParams(url)
  expect(performance.now() - start).toBeLessThan(LIMIT_MS)
})

describe('the same finds as the plain patterns', () => {
  it('the parameters of an address', () => {
    for (const q of texts(['a', 'b', 'a=1', 'b=bob@x.com', '&', '&', '=', '%20', '+', "'", '%', 'é', '#', '?', '"', '%C3', '😀'], 20_000, 15)) {
      const url = new URL(`https://app.example/x?${q}`)
      const want = new URL(url)
      want.searchParams.forEach((_v, k) => want.searchParams.set(k, scrubPii(want.searchParams.get(k)!)))
      scrubParams(url)
      expect(url.href, JSON.stringify(q)).toBe(want.href)
    }
  })

  it('email addresses', () => {
    const plain = /\b[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}\b/g
    for (const t of texts(['@', '@', 'a', 'bob', '.', '-', '_', '%', '+', '.com', '.co', '.c', ' ', 'é', '/', '7', '\n'], 20_000, 11)) {
      expect(scrubCode(t), JSON.stringify(t)).toBe(t.replace(plain, '[REDACTED_EMAIL]'))
    }
  })

  it('sign-in tokens', () => {
    const plain = /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g
    for (const t of texts(['eyJ', 'eyJ', 'eyJa', '.', '.', 'a', '-', '_', '--', ' ', 'é', '/', '7', '\n'], 20_000, 12)) {
      expect(scrubCode(t), JSON.stringify(t)).toBe(t.replace(plain, '[REDACTED_JWT]'))
    }
  })

  it('role tags and hidden comments', () => {
    const system = /<\s*\/?\s*system\s*>/gi
    const assistant = /<\s*\/?\s*assistant\s*>/gi
    for (const t of texts(['<', '<', '/', ' ', '\n', 'system', 'SYSTEM', 'assistant', '>', '>', 'a'], 20_000, 13)) {
      const want = t.replace(system, '[BLOCKED_SYSTEM_TAG]').replace(assistant, '[BLOCKED_ASSISTANT_TAG]')
      // Runs of spaces and lines are shortened afterwards.
      expect(sanitizeForLLM(t).text, JSON.stringify(t)).toBe(want.replace(/[ \t]{4,}/g, '   ').replace(/\n{4,}/g, '\n\n\n'))
    }
    for (const t of texts(['<!--', '-->', '<!-', '-', '>', '<', '!', 'a', '\n', ' '], 20_000, 14)) {
      let removed = 0
      let want = t.replace(/<!--[\s\S]*?-->/g, () => (removed++, ' '))
      const open = want.indexOf('<!--')
      if (open !== -1) {
        want = want.slice(0, open)
        removed++
      }
      expect(stripHtmlComments(t), JSON.stringify(t)).toEqual({ text: want, removed })
    }
  })
})
