/**
 * "Answer and try again" (person-answer.ts): the person's answer to the coding
 * agent's question rides on the retry's dispatch_metadata and reaches the
 * prompt of every fix path. Live 2026-12-05: Solo Boss's AI findings stopped
 * at "Your decision" (an approved version, a test path) and the row had no
 * place to answer. The worker wiring is checked in its source, like the
 * version-to-pin note (ai-scan-fix-context.test.ts).
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { PERSON_ANSWER_MAX, parsePersonAnswer, personAnswerBlock, personAnswerOf } from '../../supabase/functions/_shared/person-answer.ts'

describe('parsePersonAnswer', () => {
  it('absent or blank is no answer; text is trimmed and keeps its line breaks', () => {
    expect(parsePersonAnswer(undefined)).toEqual({ ok: true, text: null })
    expect(parsePersonAnswer(null)).toEqual({ ok: true, text: null })
    expect(parsePersonAnswer('   \n ')).toEqual({ ok: true, text: null })
    expect(parsePersonAnswer('  Pin @playwright/mcp@0.0.86.\nKeep Playwright.  ')).toEqual({ ok: true, text: 'Pin @playwright/mcp@0.0.86.\nKeep Playwright.' })
  })

  it('drops control characters, refuses a non-string and an answer over the limit (never cut)', () => {
    expect(parsePersonAnswer('a\u0000b\u0007c')).toEqual({ ok: true, text: 'abc' })
    expect(parsePersonAnswer(42)).toEqual({ ok: false, message: 'The answer must be text.' })
    const long = parsePersonAnswer('x'.repeat(PERSON_ANSWER_MAX + 1))
    expect(long.ok).toBe(false)
    expect(parsePersonAnswer('x'.repeat(PERSON_ANSWER_MAX)).ok).toBe(true)
  })
})

describe('personAnswerBlock', () => {
  const meta = { trigger: 'manual', person_answer: { text: 'Use ?project_ref=abc&read_only=true.\nKeep Playwright.', at: '2026-12-05T08:40:00.000Z', by: 'u1' } }

  it('quotes every line, dates it, and says it does not widen what the agent may touch', () => {
    const block = personAnswerBlock(meta)
    expect(block).toMatch(/^## The person's answer to your last question \(2026-12-05\)/)
    expect(block).toContain('> Use ?project_ref=abc&read_only=true.\n> Keep Playwright.')
    expect(block).toContain('It does not widen what you may touch')
    expect(personAnswerOf(meta)).toEqual(meta.person_answer)
  })

  it('is empty without an answer', () => {
    expect(personAnswerBlock({ trigger: 'manual' })).toBe('')
    expect(personAnswerBlock(null)).toBe('')
    expect(personAnswerBlock({ person_answer: { text: '  ' } })).toBe('')
  })
})

describe('fix-worker wiring', () => {
  const src = readFileSync(resolve(__dirname, '../../supabase/functions/fix-worker/index.ts'), 'utf8')

  it('the edge fix model gets the answer in the report it reads', () => {
    expect(src).toMatch(/const answerBlock = personAnswerBlock\(dispatch\.dispatch_metadata\);\s*const promptReport = answerBlock\s*\? \{ \.\.\.pinnedReport, description: `[^`]*\$\{answerBlock\}`/)
    expect(src).toMatch(/buildUserPrompt\(\s*promptReport,/)
  })

  it('a cloud agent gets it after the earlier tries, inside the prompt it is sent', () => {
    expect(src).toMatch(/const withEarlier = answerBlock \? `\$\{withPrior\.trimEnd\(\)\}\\n\\n\$\{answerBlock\}` : withPrior;/)
    expect(src).toMatch(/buildCloudAgentPrompt\(togetherNote \? `\$\{withEarlier\.trimEnd\(\)\}/)
  })
})
