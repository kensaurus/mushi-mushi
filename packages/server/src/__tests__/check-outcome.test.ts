/**
 * Review 2026-12-14 M3 (North Star G5, T4): passed, failed and did not run are three outcomes. The
 * live-site watch's stored sentence decides which; out of credits or a refused key is never failed.
 */
import { describe, expect, it } from 'vitest'
import { SITE_WATCH_SENTENCE, siteWatchFailedSentence, siteWatchRun } from '../../supabase/functions/_shared/check-outcome.ts'

const AT = '2026-12-12T01:33:29.750Z'

describe('siteWatchRun', () => {
  it('passes with no stored sentence', () => {
    expect(siteWatchRun(null, AT)).toEqual({ state: 'passed', reason: null, ranAt: AT })
    expect(siteWatchRun('  ', AT).state).toBe('passed')
  })

  it('fails only when Firecrawl ran the check and it failed, with the reason it gave', () => {
    expect(siteWatchRun(siteWatchFailedSentence('crawl timed out'), AT)).toEqual({ state: 'failed', reason: 'crawl timed out', ranAt: AT })
    expect(siteWatchRun(siteWatchFailedSentence(null), AT).reason).toBe('no reason given')
  })

  it.each(Object.values(SITE_WATCH_SENTENCE).filter((s) => s !== SITE_WATCH_SENTENCE.skippedNoCredits))('did not run, with the sentence as its reason: %s', (sentence) => {
    expect(siteWatchRun(sentence, AT)).toEqual({ state: 'did_not_run', reason: sentence, ranAt: AT })
  })

  it('says a skipped check\'s reason once: the outcome already says it did not run', () => {
    expect(siteWatchRun(SITE_WATCH_SENTENCE.skippedNoCredits, AT)).toEqual({ state: 'did_not_run', reason: 'The Firecrawl account is out of credits.', ranAt: AT })
  })

  it('reads the live rows written before this file the same way', () => {
    // The exact text all 8 live watches held on 2026-12-14.
    expect(siteWatchRun('The last check was skipped: the Firecrawl account is out of credits.', null).state).toBe('did_not_run')
    expect(siteWatchRun('Mushi could not read the last check; the next hourly read retries.', null).state).toBe('did_not_run')
  })

  it('caps a failed sentence at 300 characters, as the column was written before', () => {
    expect(siteWatchFailedSentence('x'.repeat(500)).length).toBe(300)
  })
})
