/**
 * Keys are removed from JSON text as well: in the grader's prompt (log lines,
 * the analysis, the steps) and in fenced text that is JSON itself.
 * All keys here are made up and put together at run time.
 */
import { describe, expect, it } from 'vitest'
import { fenceUntrustedText } from '../../supabase/functions/_shared/untrusted-fence.ts'
import { buildJudgeUserPrompt, type JudgeReportInput } from '../../supabase/functions/_shared/judge-prompt.ts'

const KEYS: Record<string, string> = {
  github: ['gh', 'p_'].join('') + 'A1b2'.repeat(9),
  slack: ['xo', 'xb-'].join('') + '1234567890-abcdef',
  stripe: ['sk', '_test_'].join('') + 'a1B2'.repeat(5),
  model: ['sk', '-ant-'].join('') + 'a1B2'.repeat(6),
  aws: ['AK', 'IA'].join('') + 'ABCD1234EFGH5678',
  assignment: ['API_', 'KEY='].join('') + 'abcdefghijkl123',
}
const secretPart = (name: string, key: string) => (name === 'assignment' ? key.split('=')[1]! : key)

const base: JudgeReportInput = {
  description: 'The pay button does nothing', user_category: 'bug', category: 'bug', severity: 'medium', summary: 'Pay fails',
  component: 'Checkout', confidence: 0.8, stage2_analysis: {}, reproduction_steps: [], console_logs: [],
}

describe('the grader reads no key', () => {
  for (const [name, key] of Object.entries(KEYS)) {
    const text = `Pay fails\n${key}\n\t${key}`
    const cases: Record<string, Partial<JudgeReportInput>> = {
      'a log line': { console_logs: [{ level: 'error', message: text }] },
      'the analysis': { stage2_analysis: { rootCause: text } },
      'the steps': { reproduction_steps: ['Open the page', text] },
    }
    for (const [where, field] of Object.entries(cases)) {
      it(`${name} in ${where}`, () => {
        const prompt = buildJudgeUserPrompt({ ...base, ...field })
        expect(prompt).toContain('Pay fails')
        expect(prompt).not.toContain(secretPart(name, key))
      })
    }
  }

  it('a key at the length limit', () => {
    const key = KEYS.github!
    const prompt = buildJudgeUserPrompt({ ...base, reproduction_steps: [`${'x'.repeat(470)} ${key}`] })
    expect(prompt).not.toContain(key.slice(0, 12))
  })
})

describe('keys in JSON text', () => {
  for (const [name, key] of Object.entries(KEYS)) {
    for (const [i, mark] of ['\\n', '\\r\\n', '\\t', '\\\\n', '\\u000a'].entries()) {
      it(`${name}, ${i + 1}`, () => {
        const out = fenceUntrustedText(`{"message":"Pay fails${mark}${key}"}`, { kind: 'code' })
        expect(out).not.toContain(secretPart(name, key))
        expect(out).toContain(`Pay fails${mark}`)
      })
    }
  }

  it('a word that only contains a prefix stays as it is', () => {
    for (const text of ['task-force-of-the-whole-long-week', `C:\\new\\list`, 'desk-booking-for-the-main-office', `\\d+ matched`]) {
      expect(fenceUntrustedText(text, { kind: 'code' })).toBe(text)
    }
  })
})
