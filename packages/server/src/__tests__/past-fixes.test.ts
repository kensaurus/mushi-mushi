/** The merged fixes a later fix learns from: cleaned when they are kept, and when a prompt lists them. */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, it } from 'vitest'
import { expectNoPerson, withPerson } from './__stubs__/person-in-text.ts'
import { mergedFixTexts, pastFixesText } from '../../supabase/functions/_shared/past-fixes.ts'

const read = (rel: string) => readFileSync(resolve(__dirname, '../../supabase/functions', rel), 'utf8')
const attempt = { summary: 'Bind the button', rationale: 'The listener was lost.', files_changed: ['src/pay.ts'] }

it('keeps a merged fix without the contact details its report repeats', () => {
  const kept = mergedFixTexts({ summary: withPerson('Pay does nothing.') }, { ...attempt, rationale: withPerson('The listener was lost.') })
  expectNoPerson(kept.bugSummary, 'Pay does nothing.')
  expectNoPerson(kept.rationale!, 'The listener was lost.')
  expectNoPerson(kept.embeddingInput, 'Pay does nothing.', 'The listener was lost.')
  expectNoPerson(mergedFixTexts({ summary: ' ', description: withPerson('I tap it.') }, attempt).bugSummary, 'I tap it.')
})

it('says the same as before about a report without any', () => {
  expect(mergedFixTexts({ summary: ' Pay does nothing ' }, attempt)).toEqual({
    bugSummary: 'Pay does nothing', fixSummary: 'Bind the button', rationale: 'The listener was lost.',
    embeddingInput: 'Bug: Pay does nothing\nFix: Bind the button\nRationale: The listener was lost.\nFiles: src/pay.ts',
  })
  expect(mergedFixTexts(null, { summary: null, rationale: null, files_changed: null })).toEqual({
    bugSummary: '(no report summary)', fixSummary: '(no fix summary)', rationale: null, embeddingInput: 'Bug: (no report summary)\nFix: (no fix summary)',
  })
})

it('lists a fix that was kept earlier without them too', () => {
  const past = { bug_summary: 'Pay does nothing', fix_summary: 'Bind the button', rationale: null, files_changed: ['src/pay.ts'], similarity: 0.8 }
  expect(pastFixesText([past])).toBe('### Past fix 1 (similarity 0.80)\n- Bug: Pay does nothing\n- Fix: Bind the button\n\n- Files touched: src/pay.ts')
  expectNoPerson(pastFixesText([{ ...past, bug_summary: withPerson('Pay does nothing.'), rationale: withPerson('It was lost.') }]), 'Pay does nothing.', 'It was lost.')
})

it('is what the merge webhook keeps and the fix worker lists', () => {
  expect(read('webhooks-github-indexer/index.ts')).toContain('mergedFixTexts(report, attempt)')
  expect(read('fix-worker/index.ts')).toContain('pastFixesContext = pastFixesText(relevant)')
  expect(read('fix-worker/index.ts')).not.toContain('${m.bug_summary}')
})
