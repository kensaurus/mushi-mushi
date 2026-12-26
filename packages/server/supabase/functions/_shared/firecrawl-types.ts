/** What the Firecrawl client (firecrawl.ts) is asked for and answers: option and result types, screenshot waits and scrape actions. */

import { MUSHI_CAPTURE_CHECK_SCRIPT, MUSHI_CAPTURE_PREP_SCRIPT, type CaptureGuard } from './mushi-capture-guard.ts';

export interface FirecrawlSearchResult {
  url: string;
  title: string;
  snippet: string;
  markdown?: string;
}

export interface FirecrawlScrapeResult {
  url: string;
  title?: string;
  markdown: string;
  html?: string;
  metadata?: Record<string, unknown>;
  /** Every link on the page (absolute URLs), only when asked for with `links: true`. */
  links?: string[];
  /** A screenshot's address (expires in 24 hours: copy it at once), only when asked for with `screenshot`. */
  screenshot?: string;
  /** Whether Mushi's own report sheet was open, and would have been in the picture (Screens captures only). */
  captureGuard?: CaptureGuard | null;
  /**
   * Where the page ended up, without Mushi's monitor marker: the guard's
   * location.href (after a client-side redirect), else Firecrawl's
   * metadata.url (whether that is the post-redirect address is unverified).
   * Screens captures only.
   */
  finalUrl?: string;
}

export interface FirecrawlSearchOptions {
  /** Hard upper bound on returned snippets. Capped by the project's max_pages_per_call. */
  limit?: number;
  /** Restrict to a subset of domains (intersected with the project allow-list). */
  domains?: string[];
  /** Bypass the 24h cache when true. */
  bypassCache?: boolean;
  /**
   * `developer`: Firecrawl's index of GitHub issues, merged pull requests,
   * READMEs and docs. For an error message it finds the PR that fixed it,
   * where a web search finds generic how-to pages. It cannot be combined
   * with `domains` (v2 rule), so results are not domain-filtered.
   */
  category?: 'developer';
  /** Also fetch each result page as markdown: 1 more credit per result. Default true. */
  scrape?: boolean;
}

export interface FirecrawlScrapeOptions {
  bypassCache?: boolean;
  /**
   * Also return the page's links, from the whole page (menu and footer
   * included), so the markdown is the whole page too. Same credit cost.
   */
  links?: boolean;
}

/** How long a check's capture waits for a page to load: the first try, and the one retry of a page that had not loaded. */
export const SCREENSHOT_WAITS = {
  /** waitFor (after Firecrawl's own smart wait), then a second short wait action. */
  normal: { waitFor: 2_500, then: 1_500 },
  /** A page still loading after the normal wait gets one more try with these. */
  long: { waitFor: 6_000, then: 4_000 },
} as const;
export type ScreenshotWait = keyof typeof SCREENSHOT_WAITS;

/**
 * Pure: the scrape's actions, run in order before the screenshot format is
 * taken. A guarded capture hides Mushi's own report sheet first, then waits,
 * then checks the sheet right before the picture. @internal Exported for tests.
 */
export function scrapeActions(opts: { waitAfter?: number; guard?: boolean }): Array<Record<string, unknown>> {
  const wait = opts.waitAfter ? [{ type: 'wait', milliseconds: opts.waitAfter }] : [];
  if (!opts.guard) return wait;
  return [{ type: 'executeJavascript', script: MUSHI_CAPTURE_PREP_SCRIPT }, ...wait, { type: 'executeJavascript', script: MUSHI_CAPTURE_CHECK_SCRIPT }];
}

/** One page of a finished batch scrape of the project's own app. */
export interface FirecrawlBatchPage {
  /** The page as requested, without the mushi_monitor marker. */
  url: string;
  title: string | null;
  markdown: string;
  /** Every link on the page, unmarked. */
  links: string[];
  statusCode: number | null;
}

export type FirecrawlBatchState =
  | { status: 'scraping'; completed: number; total: number }
  | { status: 'completed'; pages: FirecrawlBatchPage[] }
  | { status: 'failed'; error: string };

export interface FirecrawlMapOptions {
  /** Most links to return. Default 50, at most 500. */
  limit?: number;
}
