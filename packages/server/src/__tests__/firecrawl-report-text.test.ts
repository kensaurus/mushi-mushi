/**
 * FILE: packages/server/src/__tests__/firecrawl-report-text.test.ts
 * PURPOSE: Firecrawl has no data-processing agreement on Mushi's plan, so
 *          the only report-derived text it receives is the error message,
 *          with URLs, IDs, long numbers and email addresses removed
 *          (ADR 0096). A fix dispatch with little code context used to send
 *          the report's summary or the first 200 characters of its
 *          description; now it sends that same stripped error, or nothing.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

vi.mock('../../supabase/functions/_shared/firecrawl.ts', () => ({ firecrawlSearch: vi.fn(), resolveFirecrawl: vi.fn() }))
vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})

const { knownIssueQuery } = await import('../../supabase/functions/_shared/known-issues.ts')

describe('the text Firecrawl may receive from a report', () => {
  it('a report with no error message gives no query, whatever its summary or description says', () => {
    expect(knownIssueQuery({ description: 'Jane Doe at 12 Main St cannot log in to her account', customMetadata: { source: 'widget' }, consoleLogs: [] })).toBeNull()
  })

  it('an error message loses URLs, ids, long numbers and email addresses', () => {
    const q = knownIssueQuery({
      description: 'checkout broke for jane',
      customMetadata: { source: 'widget' },
      consoleLogs: [{ level: 'error', message: 'TypeError: user jane.doe@example.com order 123456 failed at https://shop.example/c?x=1 id 3f2a9c1e-7b4d-4e8a-9c3f-123456789012' }],
    })!
    expect(q).toContain('TypeError: user')
    expect(q).not.toMatch(/jane|example\.com|123456|https?:|3f2a9c1e/)
  })
})

describe('fix-worker web augment', () => {
  const src = readFileSync(resolve(__dirname, '../../supabase/functions/fix-worker/index.ts'), 'utf8')
  const block = src.slice(src.indexOf('3b. Firecrawl auto-augment'), src.indexOf("trace.span('fix.augment.firecrawl')"))

  it('builds its query with knownIssueQuery, never from the summary or description', () => {
    expect(block.length).toBeGreaterThan(0)
    expect(block).toContain('knownIssueQuery(')
    expect(block).not.toMatch(/report\.summary|description as string \| undefined\)\?\.slice/)
  })
})
