/**
 * The soft AI-tells counter (Q8, 2026-12-02): `_shared/prose-tells.ts`, its
 * shared lexicon, and `_shared/prose-guard.ts`, which logs the count and asks
 * for at most one rewrite. It measures; it never fails a fix, a review or a
 * lesson.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import lexicon from '../../supabase/functions/_shared/prose-lexicon.json'
import {
  acceptRewrite,
  countProseTells,
  factTokens,
  PROSE_TELL_CLUSTER,
  stripChatResidue,
} from '../../supabase/functions/_shared/prose-tells.ts'
import { guardProse } from '../../supabase/functions/_shared/prose-guard.ts'
import { PLAIN_WRITING_RULES } from '../../supabase/functions/_shared/plain-writing.ts'

const ROOT = resolve(__dirname, '../../../..')
const FN = resolve(__dirname, '../../supabase/functions')

const SLOP =
  'Certainly! This PR not only fixes the crash but also enhances the robust handling of lessons. ' +
  'It serves as a testament to a comprehensive approach, and it showcases how the change fits the wider landscape. ' +
  'Additionally, the fix is crucial. I hope this helps! Let me know if you want more.'

const PLAIN =
  'The crash came from `level` being undefined in src/lesson.tsx line 40. The fix reads the level from the profile, ' +
  'and a new test in src/lesson.test.tsx fails without it and passes with it. Risk is low: one file, 12 lines.'

describe('one lexicon for the CI voice checks and the runtime counter', () => {
  it('both voice scripts read prose-lexicon.json instead of their own word lists', () => {
    for (const script of ['scripts/check-public-voice.mjs', 'scripts/check-console-voice.mjs']) {
      const s = readFileSync(resolve(ROOT, script), 'utf8')
      expect(s).toContain("'packages/server/supabase/functions/_shared/prose-lexicon.json'")
      expect(s).toMatch(/\.marketing\b/)
      // The old inline marketing lists are gone (they had drifted: console missed unlock, elevate, disrupt).
      expect(s).not.toMatch(/^\s*'seamless',$/m)
      expect(s).not.toMatch(/\/\\bseamless\(ly\)\?\\b\/i/)
    }
  })

  it('every phrase the two scripts banned before still matches (the merge weakens neither)', () => {
    const publicBefore = ['empower', 'unlock', 'seamless', 'elevate', 'leverage', 'revolutionize', 'best-in-class', 'next generation', 'game changer', 'game-changer', 'disrupt', 'synergy', 'delightful user experience', "we're excited to announce", 'we are excited to announce', 'book a demo', 'institutional memory', 'operator-grade']
    const consoleBefore = ['empowered', 'seamlessly', 'revolutionized', 'world-class', 'world class', 'cutting-edge', 'game changer', "we're excited to announce", 'book a demo', 'operator-grade', 'next-generation', 'synergistic', 'leverage this', 'unleash']
    const all = lexicon.marketing.map((e) => new RegExp(e.pattern, 'i'))
    const forConsole = lexicon.marketing.filter((e) => (e as { console?: boolean }).console !== false).map((e) => new RegExp(e.pattern, 'i'))
    for (const p of publicBefore) expect(all.some((re) => re.test(`Text with ${p} in it`)), p).toBe(true)
    for (const p of consoleBefore) expect(forConsole.some((re) => re.test(`Text with ${p} in it`)), p).toBe(true)
    // The console now also bans what only the public list had.
    for (const p of ['elevate', 'disrupt', 'leverage', 'best-in-class', 'institutional memory']) {
      expect(forConsole.some((re) => re.test(`Text with ${p} in it`)), p).toBe(true)
    }
  })

  it('the only console exception says why', () => {
    const off = lexicon.marketing.filter((e) => (e as { console?: boolean }).console === false) as Array<{ id: string; why?: string }>
    expect(off.map((e) => e.id)).toEqual(['unlock'])
    expect(off[0]!.why).toMatch(/plan/i)
    expect(off[0]!.why).toMatch(/Locked or Unlocked state/)
  })

  it('only "elevate" is checked as prose-only in the console; every other word still fails a one-word label', () => {
    const proseOnly = lexicon.marketing.filter((e) => (e as { consoleProseOnly?: boolean }).consoleProseOnly === true) as Array<{ id: string; why?: string }>
    expect(proseOnly.map((e) => e.id)).toEqual(['elevate'])
    expect(proseOnly[0]!.why).toMatch(/variant/)
    const script = readFileSync(resolve(ROOT, 'scripts/check-console-voice.mjs'), 'utf8')
    // The prose filter applies per entry, never to the whole list.
    expect(script).toContain('(prose || !e.proseOnly) && e.re.test(text)')
    for (const label of ['Seamless', 'Unleash', 'Empowered', 'Synergy']) {
      const hit = lexicon.marketing.find((e) => !(e as { consoleProseOnly?: boolean }).consoleProseOnly && (e as { console?: boolean }).console !== false && new RegExp(e.pattern, 'i').test(label))
      expect(hit, label).toBeDefined()
    }
  })

  it('every pattern compiles, and AI words stay runtime-only (not in the CI bans)', () => {
    for (const list of [lexicon.marketing, lexicon.aiWords, lexicon.staging]) for (const e of list) expect(() => new RegExp(e.pattern, 'gi')).not.toThrow()
    const ids = new Set(lexicon.marketing.map((e) => e.id))
    for (const w of ['crucial', 'robust', 'delve', 'comprehensive']) expect(ids.has(w)).toBe(false)
  })
})

describe('countProseTells', () => {
  it('one word is never a cluster', () => {
    const r = countProseTells('The new retry makes the upload robust when the network drops for a second.')
    expect(r.distinct).toBe(1)
    expect(r.clustered).toBe(false)
  })

  it('several different tells in a short text cluster', () => {
    const r = countProseTells(stripChatResidue(SLOP).text)
    expect(r.distinct).toBeGreaterThanOrEqual(PROSE_TELL_CLUSTER.minDistinct)
    expect(r.clustered).toBe(true)
    const ids = r.tells.map((t) => t.id)
    expect(ids).toEqual(expect.arrayContaining(['not-just-but', 'enhance', 'robust', 'copula-dodge', 'testament', 'comprehensive', 'showcase', 'additionally', 'crucial']))
  })

  it('plain, specific text has no tells', () => {
    expect(countProseTells(PLAIN).total).toBe(0)
  })

  it('quoted page text, inline code, code blocks and blockquotes are evidence, not prose', () => {
    const r = countProseTells('The banner says "Unlock seamless synergy today" and `robustRetry()` is called.\n> Elevate your crucial workflow\n```\nconst delve = leverage()\n```')
    expect(r.total).toBe(0)
  })

  it('the same three sightings in a long text do not cluster', () => {
    const filler = 'The upload worker retries three times and then marks the job failed in the queue table. '.repeat(25)
    const r = countProseTells(`${filler} It is crucial. The change is comprehensive. Additionally, we log it.`)
    expect(r.distinct).toBe(3)
    expect(r.clustered).toBe(false)
  })

  it('a dash or two is a person\'s habit; three is a tell', () => {
    const d = String.fromCharCode(0x2014)
    expect(countProseTells(`One ${d} two ${d} three.`).tells.find((t) => t.id === 'dashes')).toBeUndefined()
    expect(countProseTells(`One ${d} two ${d} three ${d} four.`).tells.find((t) => t.id === 'dashes')?.count).toBe(3)
  })

  it('a bold label on every list item and emoji in headings count as format tells', () => {
    const r = countProseTells('## Summary \u{1F680}\n- **Speed:** faster\n- **Safety:** safer\n- **Scope:** smaller')
    expect(r.tells.map((t) => t.id)).toEqual(expect.arrayContaining(['bold-labels', 'heading-emoji']))
  })
})

describe('stripChatResidue', () => {
  it('removes the wrapper at the start and the end, keeps the content', () => {
    const { text, stripped } = stripChatResidue(SLOP)
    expect(text.startsWith('This PR not only fixes')).toBe(true)
    expect(text.endsWith('the fix is crucial.')).toBe(true)
    expect(stripped).toHaveLength(2)
  })

  it('removes a "Here is a summary:" line', () => {
    expect(stripChatResidue('Here is a summary of the run:\nTwo checks failed in lint.').text).toBe('Two checks failed in lint.')
  })

  it('leaves text with no wrapper alone, and never strips a text to nothing', () => {
    expect(stripChatResidue(PLAIN).text).toBe(PLAIN)
    expect(stripChatResidue('I hope this helps!').text).toBe('I hope this helps!')
  })
})

describe('acceptRewrite: code decides whether a rewrite replaces the original', () => {
  const before = countProseTells(stripChatResidue(SLOP).text)
  const original = stripChatResidue(SLOP).text
  it('accepts a shorter text with fewer tells that keeps every fact', () => {
    expect(acceptRewrite(original, 'This PR fixes the lesson crash and handles a missing level. The change is small.', before)).toBe(true)
  })
  it('rejects an empty rewrite, one with as many tells, and one that drops a number or path', () => {
    expect(acceptRewrite(original, '', before)).toBe(false)
    expect(acceptRewrite(original, original, before)).toBe(false)
    const withFacts = 'The fix in src/lesson.tsx changes 12 lines.'
    const b = countProseTells(`${withFacts} It is crucial, comprehensive and robust.`)
    expect(acceptRewrite(`${withFacts} It is crucial, comprehensive and robust.`, 'The fix changes the lesson file.', b)).toBe(false)
    expect(factTokens(withFacts)).toEqual(expect.arrayContaining(['src/lesson.tsx', '12']))
  })
})

describe('guardProse never fails the caller and rewrites at most once', () => {
  it('strips the wrapper and measures, with no rewrite when none is passed', async () => {
    const out = await guardProse(SLOP, { surface: 'review_summary', model: 'm' })
    expect(out.text.startsWith('This PR')).toBe(true)
    expect(out.report?.clustered).toBe(true)
    expect(out.rewritten).toBe(false)
  })

  it('asks once, only when tells cluster, and keeps an accepted rewrite', async () => {
    const rewrite = vi.fn(async (prompt: string) => {
      expect(prompt).toContain(PLAIN_WRITING_RULES)
      expect(prompt).toContain('<text>')
      return 'This PR fixes the lesson crash and handles a missing level. The change is small.'
    })
    const out = await guardProse(SLOP, { surface: 'lesson_paragraph', rewrite })
    expect(rewrite).toHaveBeenCalledTimes(1)
    expect(out.rewritten).toBe(true)
    expect(out.text).toBe('This PR fixes the lesson crash and handles a missing level. The change is small.')

    const calm = vi.fn(async () => 'x')
    await guardProse(PLAIN, { surface: 'lesson_paragraph', rewrite: calm })
    expect(calm).not.toHaveBeenCalled()
  })

  it('keeps the original when the rewrite throws or drops a fact', async () => {
    const thrown = await guardProse(SLOP, { surface: 'lesson_essay', rewrite: async () => { throw new Error('rate limited') } })
    expect(thrown.rewritten).toBe(false)
    expect(thrown.text).toBe(stripChatResidue(SLOP).text)
    const text = 'Certainly! The fix in src/a.ts is crucial, comprehensive and robust; it also showcases 3 retries.'
    const dropped = await guardProse(text, { surface: 'lesson_essay', rewrite: async () => 'The fix adds retries.' })
    expect(dropped.rewritten).toBe(false)
    expect(dropped.text).toContain('src/a.ts')
  })

  it('scores the trace, and a failing trace does not fail the caller', async () => {
    const score = vi.fn(async () => { throw new Error('langfuse down') })
    const out = await guardProse(SLOP, { surface: 'digest', trace: { score } })
    expect(score).toHaveBeenCalledWith('prose_tells', expect.any(Number), expect.stringContaining('digest'))
    expect(out.text.length).toBeGreaterThan(0)
  })

  it('an empty text passes through', async () => {
    expect((await guardProse('', { surface: 'fix_rationale' })).text).toBe('')
  })
})

describe('the guard runs on the review summary, the digest and the lessons', () => {
  const src = (rel: string) => readFileSync(resolve(FN, rel), 'utf8')
  it('agent-pr-review measures the summary it stores', () => {
    expect(src('agent-pr-review/index.ts')).toMatch(/summary: \(await guardProse\(normalized\.summary, \{ surface: 'review_summary', model \}\)\)\.text/)
  })
  it('intelligence-report measures the digest, with its prompt version and trace', () => {
    expect(src('intelligence-report/index.ts')).toMatch(/digest = \(await guardProse\(generation\.result\.text, \{\s*surface: 'digest',\s*model: usedModel,\s*promptVersion: intelSelection\.promptVersion \?\? null,\s*trace,/)
  })
  it('mistake-summarizer measures every view and allows one fast rewrite for the paragraph and the essay', () => {
    const s = src('mistake-summarizer/index.ts')
    expect(s).toMatch(/guardProse\(ruleText, \{ surface: 'lesson_rule' \}\)/)
    expect(s).toMatch(/guardProse\(paragraph, \{ surface: 'lesson_paragraph', rewrite: cheapRewrite\(\d+\) \}\)/)
    expect(s).toMatch(/guardProse\(essay, \{ surface: 'lesson_essay', rewrite: cheapRewrite\(\d+\) \}\)/)
    expect(s).toMatch(/callLlm\('fast', prompt, \{ stage: 'lesson-rewrite', maxTokens \}\)/)
  })
})
