import { describe, expect, it } from 'vitest'
import { sameTexts } from '../../supabase/functions/_shared/console-knowledge-same.ts'

const rows = (...h: Array<string | null>) => h.map((content_hash) => ({ content_hash }))

describe('sameTexts', () => {
  it('is true only when the live index holds exactly this release', () => {
    expect(sameTexts([{ content_hash: 'a' }, { content_hash: 'b' }], rows('b', 'a'))).toBe(true)
  })

  it('is false for a changed text, a missing one, a leftover one and an empty index', () => {
    const docs = [{ content_hash: 'a' }, { content_hash: 'b' }]
    expect(sameTexts(docs, rows('a', 'old'))).toBe(false)
    expect(sameTexts(docs, rows('a'))).toBe(false)
    expect(sameTexts(docs, rows('a', 'b', 'gone'))).toBe(false)
    expect(sameTexts(docs, [])).toBe(false)
    expect(sameTexts(docs, rows('a', null))).toBe(false)
  })
})
