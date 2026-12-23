import { describe, expect, it } from 'vitest'
import { askMushiShikiThemes, formatAssistantMarkdown, formatThreadTitle } from './askMushiTerminalTheme'

describe('askMushiShikiThemes', () => {
  it('uses Monokai on light app theme', () => {
    expect(askMushiShikiThemes('light')).toEqual(['monokai', 'monokai'])
  })

  it('uses light Shiki theme on dark app theme (reverse terminal)', () => {
    expect(askMushiShikiThemes('dark')).toEqual(['one-light', 'one-light'])
  })
})

describe('formatAssistantMarkdown', () => {
  it('unwraps navigate-mode JSON answer payloads', () => {
    const raw = JSON.stringify({ kind: 'answer', text: '## Dashboard\n\nHello' })
    expect(formatAssistantMarkdown(raw)).toBe('## Dashboard\n\nHello')
  })

  it('unwraps fenced JSON blocks', () => {
    const raw = '```json\n{"kind":"answer","text":"Done"}\n```'
    expect(formatAssistantMarkdown(raw)).toBe('Done')
  })

  it('passes through normal markdown', () => {
    expect(formatAssistantMarkdown('## Hello')).toBe('## Hello')
  })

  it('leaves a code block that is not our reply object alone', () => {
    const code = '```json\n{"retries": 2}\n```'
    expect(formatAssistantMarkdown(code)).toBe(code)
  })

  const ANSWER = 'He said "wait", then:\n\n- **one**\t\u4ed6 \u{1f41b}\n- C:\\u12\\new'
  it.each([
    ['plain', JSON.stringify({ kind: 'answer', text: ANSWER, steps: [] }), ANSWER],
    ['fenced', '```json\n' + JSON.stringify({ kind: 'answer', text: ANSWER }, null, 2) + '\n```', ANSWER],
    ['with \\u escapes', '{"kind":"answer","text":"\\u4ed6 ok"}', '\u4ed6 ok'],
    ['with line breaks JSON does not allow', '{"kind": "answer", "text": "One.\n\nTwo."}', 'One.\n\nTwo.'],
    ['a question with choices', JSON.stringify({ kind: 'clarify', question: 'Which app?', options: ['Shop', 'Blog'] }), 'Which app?\n\n- Shop\n- Blog'],
    ['normal text', 'Because of X.', 'Because of X.'],
    ['a normal code block', '```ts\nconst a = 1\n```', '```ts\nconst a = 1\n```'],
  ])('shows only the text while it arrives in pieces: %s', (_name, raw, whole) => {
    expect(formatAssistantMarkdown(raw)).toBe(whole)
    for (let end = 1; end <= raw.length; end++) {
      const shown = formatAssistantMarkdown(raw.slice(0, end), { partial: true })
      expect(shown).not.toMatch(/"kind"|"text"|"question"|^\{/)
    }
    expect(formatAssistantMarkdown(raw, { partial: true })).toBe(whole)
  })
})

describe('formatThreadTitle', () => {
  it('hides legacy resume-thread composer leak titles', () => {
    expect(formatThreadTitle('(resume thread 55cda26e-72c9-4a9b-8ba4-0a59c119a3a7)')).toBe(
      'Previous conversation',
    )
  })

  it('truncates long titles', () => {
    const long = 'a'.repeat(80)
    expect(formatThreadTitle(long).length).toBeLessThanOrEqual(72)
  })
})
