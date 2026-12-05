/**
 * "Not a code bug" (_shared/content-claim.ts): a report that says real-world
 * content is wrong goes to a person, never to a coding agent on its own.
 */
import { describe, expect, it } from 'vitest'
import {
  CONTENT_CLAIM_KINDS,
  contentClaimFromWords,
  contentClaimOf,
  contentClaimReason,
} from '../../supabase/functions/_shared/content-claim.ts'
import { stage2Schema } from '../../supabase/functions/_shared/classify-stage2-schema.ts'

describe('contentClaimFromWords', () => {
  it.each([
    ['The price of the Plus plan is wrong, it should be 980 yen.', 'price'],
    ['Opening hours are incorrect: the shop is closed on Mondays.', 'hours'],
    ['The tax rate shown at checkout is outdated, VAT is 10% now.', 'legal'],
    ['The translation of "แพ้" is wrong.', 'translation'],
    ['The tone mark on this word is not correct.', 'translation'],
    ['The tone of this word is wrong, it should be falling.', 'translation'],
    ['The Plus plan should include unlimited lessons.', 'entitlement'],
    ['The information about the museum is outdated.', 'fact'],
    ['料金が間違っています。', 'price'],
    ['営業時間が違います', 'hours'],
    ['คำแปลนี้ผิด', 'translation'],
    ['ราคาไม่ถูกต้อง', 'price'],
  ])('%s -> %s', (text, kind) => {
    expect(contentClaimFromWords(text)).toBe(kind)
  })

  it.each([
    'The checkout button does nothing when I tap it.',
    'The app crashes when I open the lesson.',
    'The price label is cut off on small screens and the layout is wrong.',
    'A translation key is missing and shows lesson.title.',
    'Wrong page opens after sign-in.',
    'The date picker shows the wrong month.',
    'Loading spinner never stops on the price page, which is wrong.',
    // Seen in 14 days of live reports (2026-12-05): "mistake" as a verb, not a claim.
    'A learner may mistake the preloaded figures for results of their own input.',
    '',
  ])('a code bug is not a claim: %s', (text) => {
    expect(contentClaimFromWords(text)).toBeNull()
  })

  it('reads one sentence at a time: a content noun and "wrong" in different sentences is not a claim', () => {
    expect(contentClaimFromWords('I opened the price page. Then the wrong screen showed up.')).toBeNull()
  })
})

describe('contentClaimOf', () => {
  it("takes Stage 2's label first, and reads the words when there is none", () => {
    expect(contentClaimOf({ summary: 'Lesson text', stage2_analysis: { contentClaim: 'translation' } })).toEqual({ kind: 'translation', from: 'diagnosis' })
    expect(contentClaimOf({ title: 'Wrong price', description: 'The price is wrong.' })).toEqual({ kind: 'price', from: 'words' })
    expect(contentClaimOf({ summary: 'Button does nothing', stage2_analysis: { contentClaim: 'none' } })).toBeNull()
    expect(contentClaimOf({ summary: 'x', stage2_analysis: { contentClaim: 'bogus' } })).toBeNull()
    expect(contentClaimOf(null)).toBeNull()
  })

  it('says why in plain words for every kind', () => {
    for (const kind of CONTENT_CLAIM_KINDS) {
      expect(contentClaimReason({ kind, from: 'words' })).toMatch(/^Needs you: this report says .+ is wrong\./)
    }
  })
})

describe('Stage 2 contentClaim field', () => {
  const valid = { category: 'bug', severity: 'low', summary: 's', title: 't', confidence: 0.9 }
  it('keeps a known label and drops an unknown one without failing the classification', () => {
    expect(stage2Schema.parse({ ...valid, contentClaim: 'price' }).contentClaim).toBe('price')
    expect(stage2Schema.parse({ ...valid, contentClaim: 'pricing-ish' }).contentClaim).toBeUndefined()
    expect(stage2Schema.parse(valid).contentClaim).toBeUndefined()
  })
})
