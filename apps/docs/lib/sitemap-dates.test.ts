import { describe, expect, it } from 'vitest'
import { lastModifiedFromFrontMatter, lastModifiedFromGit, newestDatePerFile } from './sitemap-dates'

describe('lastModifiedFromFrontMatter', () => {
  it('omits lastmod for pages that do not date themselves', () => {
    expect(lastModifiedFromFrontMatter(undefined)).toBeUndefined()
    expect(lastModifiedFromFrontMatter({ title: 'Pricing' })).toBeUndefined()
    expect(lastModifiedFromFrontMatter({ date: 'soon' })).toBeUndefined()
  })

  it('reads a YAML date as parsed (Date) or as a string', () => {
    expect(lastModifiedFromFrontMatter({ date: new Date('2026-06-17') })?.toISOString()).toBe('2026-06-17T00:00:00.000Z')
    expect(lastModifiedFromFrontMatter({ date: '2026-09-21' })?.toISOString()).toBe('2026-09-21T00:00:00.000Z')
  })

  it('prefers an explicit update date over the publish date', () => {
    expect(
      lastModifiedFromFrontMatter({ date: '2026-06-17', updated: '2026-09-21' })?.toISOString(),
    ).toBe('2026-09-21T00:00:00.000Z')
  })
})

describe('dates from git', () => {
  const dates = newestDatePerFile(
    '\0' + '2026-12-20T19:20:20+09:00\n\ncontent/quickstart/index.mdx\ncontent/index.mdx\n' + '\0' + '2026-11-01T00:00:00Z\n\ncontent/quickstart/index.mdx\ncontent/pricing.mdx\n',
  )

  it('keeps the newest commit of a file', () => {
    expect(lastModifiedFromGit('/quickstart', dates)?.toISOString()).toBe('2026-12-20T10:20:20.000Z')
    expect(lastModifiedFromGit('/pricing', dates)?.toISOString()).toBe('2026-11-01T00:00:00.000Z')
    expect(lastModifiedFromGit('/', dates)?.toISOString()).toBe('2026-12-20T10:20:20.000Z')
  })

  it('gives no date to a page git does not know, or without history', () => {
    expect(lastModifiedFromGit('/connect', dates)).toBeUndefined()
    expect(newestDatePerFile('').size).toBe(0)
  })
})
