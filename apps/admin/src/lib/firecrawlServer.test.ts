import { describe, expect, it } from 'vitest'
import { firecrawlServerLine } from './firecrawlServer'

// Owner 2026-12-09: "let the user change or host it". The row says where pages are read and what that server cannot do.
describe('where Firecrawl reads pages', () => {
  it('names the cloud, or the person’s own server with what it cannot do', () => {
    expect(firecrawlServerLine(null)).toMatchObject({ where: 'Firecrawl cloud', cannot: null })
    expect(firecrawlServerLine('https://api.firecrawl.dev/')).toMatchObject({ where: 'Firecrawl cloud' })
    const own = firecrawlServerLine('https://firecrawl.example.org/')
    expect(own.where).toBe('Your server at firecrawl.example.org')
    expect(own.cannot).toMatch(/cannot take screenshots/)
    expect(own.cannot).toMatch(/your own computer/)
  })
})
