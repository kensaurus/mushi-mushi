/**
 * /questions holds the five questions that left the landing on 2026-12-25, in
 * English and Japanese. The page is plain text and its structured data comes
 * from the lists, so this test holds the two to the same words.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { LANDING_FAQ, QUESTIONS_PAGE } from './landing-copy'
import { landingCopy, QUESTIONS_PAGE_JA } from './landing-copy-ja'

const page = readFileSync(join(__dirname, '..', 'content', 'questions.mdx'), 'utf8').replaceAll('`<head>`', '<head>')

describe('the questions page', () => {
  it('shows every question and its full answer, as the structured data has them', () => {
    expect(QUESTIONS_PAGE).toHaveLength(5)
    expect(QUESTIONS_PAGE_JA).toHaveLength(QUESTIONS_PAGE.length)
    for (const { q, a } of QUESTIONS_PAGE) expect(page).toContain(`\n## ${q}\n\n${a}\n`)
    for (const { q, a } of QUESTIONS_PAGE_JA) expect(page).toContain(`\n### ${q}\n\n${a}\n`)
    expect(page).toContain('faqPageJsonLd([...QUESTIONS_PAGE, ...QUESTIONS_PAGE_JA])')
  })

  it('is linked from the question list on both landings, and asks nothing twice', () => {
    expect(landingCopy('en').LANDING_FAQ_MORE.href).toBe('/questions')
    expect(landingCopy('ja').LANDING_FAQ_MORE.href).toBe('/questions#ja')
    expect(page).toContain('<div id="ja" lang="ja">')
    const landing = [...LANDING_FAQ, ...landingCopy('ja').LANDING_FAQ].map((i) => i.q)
    for (const { q } of [...QUESTIONS_PAGE, ...QUESTIONS_PAGE_JA]) expect(landing).not.toContain(q)
  })
})
