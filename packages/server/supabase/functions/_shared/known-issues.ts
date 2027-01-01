/**
 * FILE: known-issues.ts
 * PURPOSE: "Has anyone hit this?" — when a report carries a real error
 *          message, search for it once and attach the top results to the
 *          report, so the diagnosis can say "this is a known issue in X,
 *          fixed in Y" instead of starting from zero.
 *
 * Opt-in per project, default off (project_settings.known_issues_search_enabled,
 * Settings → Web tools): the scrubbed error message goes to Firecrawl, a
 * third-party processor, so nothing is searched until a project turns it on.
 *
 * Firecrawl's developer index (GitHub issues, merged PRs, READMEs, docs)
 * goes first: for the solo-boss "Request was aborted" report it found the
 * merged PR that fixed that exact error, where a GitHub/Stack Overflow web
 * search found generic Lambda timeout pages (2026-10-10). The web search
 * only fills the remaining slots.
 *
 * Runs for a project with a Firecrawl key (BYOK, shared or env): once per
 * report after classification, and again when someone presses "Search
 * again" on the report (force). Results land in the existing research
 * tables: an automatic session (created_by null for the pipeline) whose
 * snippets are attached to the report, so the Research page lists them too.
 * About 2–5 Firecrawl credits per lookup.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';
import { log as rootLog } from './logger.ts';
import { errorForLog } from './log-error.ts';
import { firecrawlSearch, resolveFirecrawl } from './firecrawl.ts';

const log = rootLog.child('known-issues');

/** Where people post "I hit this error too", with answers. */
const KNOWN_ISSUE_DOMAINS: readonly string[] = ['github.com', 'stackoverflow.com'];
const MAX_RESULTS = 3;
/** "Search again" twice on the same error within this window runs once. */
const REPEAT_WINDOW_MS = 10 * 60_000;
/**
 * "Error:", "TypeError", "FunctionsHttpError", "CppException",
 * "APIUserAbortError"…, and crash names such as Sentry's
 * "WatchdogTermination" (an iOS out-of-memory kill), which end in neither.
 */
const EXCEPTION_NAME = /\b(?:[A-Za-z_$][\w$]*)?(?:Error|Exception)\b|\b[A-Z][A-Za-z]+(?:Termination|Crash|Panic)\b/;
const MAX_QUERY_CHARS = 150;

interface KnownIssueSource {
  description: string | null;
  customMetadata: Record<string, unknown> | null;
  consoleLogs: unknown;
}

/** The error message without the parts that differ per occurrence. */
function normalizeErrorText(text: string): string {
  // Mark each volatile token, then drop it with the separators glued to it
  // ("captures-camera-<uuid>" → "captures-camera"), leaving real punctuation
  // such as "TypeError:" alone.
  const GONE = '\u0000';
  return text
    .replace(/https?:\/\/\S+/g, GONE)
    // An IPv4 address and port reads "[address]": not for Firecrawl or Research (walk r8 #40, r9).
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}(?::\d{1,5})?\b/g, '[address]')
    .replace(/[^\s@"'<>()]+(@[^\s@"'<>()]+\.[A-Za-z]{2,})?/g, (word, domain?: string) => (domain ? GONE : word))
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, GONE)
    .replace(/\b[0-9a-f]{12,}\b/gi, GONE)
    .replace(/\b\d{4,}\b/g, GONE)
    .replace(new RegExp(`(?<![-_:./])[-_:./]*${GONE}`, 'g'), ' ')
    // A bracket the removals emptied ("for ( ):") goes too; a call's own "subscribe()" stays.
    .replace(/\(\s+\)|\[\s+\]/g, ' ')
    .replace(/[`"'“”‘’]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** The first error-level console line, if the SDK captured one. */
function firstConsoleError(consoleLogs: unknown): string | null {
  if (!Array.isArray(consoleLogs)) return null;
  for (const entry of consoleLogs) {
    if (!entry || typeof entry !== 'object') continue;
    const e = entry as { level?: unknown; message?: unknown };
    if (e.level === 'error' && typeof e.message === 'string' && e.message.trim()) return e.message;
  }
  return null;
}

/**
 * The search for a report, or null when it has no error message worth
 * searching (feature requests, UX feedback, a one-word error). This is the
 * only report-derived text that goes to Firecrawl: the error message with
 * URLs, IDs and long numbers removed, never the summary or description
 * (ADR 0096; Firecrawl has no data-processing agreement on Mushi's plan).
 */
export function knownIssueQuery(source: KnownIssueSource): string | null {
  return knownIssueSearch(source)?.query ?? null;
}

/**
 * The query and the error text it was built from. The relevance phrase comes
 * from `message`, never from the query: the runtime word appended to a short
 * error ("TypeError: Load failed javascript") is not something a matching
 * result has to contain (review 2026-10-10).
 */
function knownIssueSearch(source: KnownIssueSource): { query: string; message: string } | null {
  const query = knownIssueQueryText(source);
  if (!query) return null;
  return { query: query.text, message: query.message };
}

function knownIssueQueryText(source: KnownIssueSource): { text: string; message: string } | null {
  let raw: string | null = null;
  const meta = source.customMetadata ?? {};
  if (meta.source === 'sentry_webhook' && source.description) {
    // "<Error>: <message> in <culprit> (captured by Sentry …)": keep the error.
    let line = source.description.split('\n')[0] ?? '';
    const whole = line.trimEnd();
    // The note is the last pair of brackets, so it starts after any earlier ")".
    const note = whole.endsWith(')') ? line.indexOf('(captured by Sentry', whole.lastIndexOf(')', whole.length - 2) + 1) : -1;
    if (note !== -1) line = line.slice(0, note).trimEnd();
    const culprit = typeof meta.culprit === 'string' ? meta.culprit : null;
    if (culprit && line.endsWith(` in ${culprit}`)) line = line.slice(0, -(culprit.length + 4));
    raw = line;
  } else {
    raw = firstConsoleError(source.consoleLogs);
  }
  if (!raw) return null;
  // Only an exception is worth a web search. Apps also send Sentry messages
  // and console errors for their own telemetry ("Poor TTFB: 2467.2 on
  // /account", "Rage click: 3x on …", "sync_timeout"); searching those spends
  // credits on results about nothing.
  if (!EXCEPTION_NAME.test(raw)) return null;
  const text = normalizeErrorText(raw);
  if (text.length < 12 || text.split(' ').length < 3) return null;

  // A short message ("Error: Request was aborted.") says nothing about the
  // runtime, and the search returns pages about the same words in other
  // stacks (Shopify, Aurelia, .NET). Add the runtime the event came from.
  const runtime = typeof meta.platform === 'string' ? PLATFORM_TERMS[meta.platform] : undefined;
  if (runtime && errorMessage(text).split(' ').length <= 6) return { text: `${text} ${runtime}`, message: text };

  if (text.length <= MAX_QUERY_CHARS) return { text, message: text };
  const cut = text.slice(0, MAX_QUERY_CHARS);
  const clipped = cut.slice(0, cut.lastIndexOf(' ') > 40 ? cut.lastIndexOf(' ') : MAX_QUERY_CHARS);
  return { text: clipped, message: clipped };
}

/** Sentry event platforms, as words a page about that stack would use. */
const PLATFORM_TERMS: Record<string, string> = {
  node: 'node',
  javascript: 'javascript',
  cocoa: 'ios',
  java: 'android',
  python: 'python',
  dart: 'flutter',
};

/**
 * "TypeError: x is not a function" → "x is not a function"; also drops a
 * runtime prefix such as "Uncaught" or "Unhandled Promise Rejection:"
 * before the exception name.
 */
function errorMessage(text: string): string {
  return text
    .replace(/^(?:uncaught(?:\s*\(in promise\))?|unhandled(?:\s+promise)?\s+rejection\s*:?)\s+/i, '')
    .replace(/^[\w$.]*(?:Error|Exception|Termination|Crash|Panic)\s*:\s*/, '')
    .trim();
}

/** Lowercase words only, so punctuation and case never decide a match. */
function wordsOf(text: string): string {
  return ` ${text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()} `;
}

/**
 * The first three words of the error message, or null when it has fewer.
 * Numbers are left out ("Loading chunk 123 failed": the chunk number differs
 * per build). A result whose title and excerpt do not contain the phrase is
 * about something else that shares a word or two. Non-Latin messages give no
 * phrase, so nothing is filtered for them.
 */
function relevancePhrase(message: string): string | null {
  const words = wordsOf(errorMessage(message))
    .trim()
    .split(' ')
    .filter((w) => w && !/^\d+$/.test(w));
  return words.length >= 3 ? ` ${words.slice(0, 3).join(' ')} ` : null;
}

function isAboutTheError(result: { title: string; snippet: string }, phrase: string | null): boolean {
  if (phrase === null) return true;
  // Match against the same number-free words the phrase was built from.
  const text = wordsOf(`${result.title} ${result.snippet}`)
    .trim()
    .split(' ')
    .filter((w) => w && !/^\d+$/.test(w))
    .join(' ');
  return ` ${text} `.includes(phrase);
}

/**
 * The project's opt-in, also checked by fix-worker before its web search. A missing row, a missing column (migration not yet
 * applied) or a failed read all count as off: fail closed, since "on" sends
 * report text to a third party.
 */
export async function knownIssuesSearchEnabled(db: SupabaseClient, projectId: string): Promise<boolean> {
  const { data, error } = await db
    .from('project_settings')
    .select('known_issues_search_enabled')
    .eq('project_id', projectId)
    .maybeSingle();
  if (error) {
    log.warn('known-issue opt-in unreadable; treating as off', { projectId, err: errorForLog(error) });
    return false;
  }
  return (data as { known_issues_search_enabled?: unknown } | null)?.known_issues_search_enabled === true;
}

/**
 * Search once and attach the results to the report. Never throws: the
 * lookup is best effort and must not fail classification.
 */
export type KnownIssueSkip = 'no_query' | 'disabled' | 'no_key' | 'already_attached' | 'recent' | 'error';

export async function lookupKnownIssues(
  db: SupabaseClient,
  input: {
    projectId: string;
    reportId: string;
    /** "Search again": run even when results are attached; add only new ones. */
    force?: boolean;
    /** The person who pressed "Search again"; null for the pipeline. */
    requestedBy?: string | null;
  } & KnownIssueSource,
): Promise<{ attached: number; query?: string; skipped?: KnownIssueSkip }> {
  const search = knownIssueSearch(input);
  if (!search) return { attached: 0, skipped: 'no_query' };
  const { query, message } = search;
  try {
    // Nothing leaves Mushi unless the project turned the search on.
    if (!(await knownIssuesSearchEnabled(db, input.projectId))) return { attached: 0, query, skipped: 'disabled' };
    if (!(await resolveFirecrawl(db, input.projectId))) return { attached: 0, query, skipped: 'no_key' };

    const { data: attachedRows } = await db
      .from('research_snippets')
      .select('url')
      .eq('attached_to_report_id', input.reportId);
    const alreadyAttached = new Set(((attachedRows ?? []) as Array<{ url: string }>).map((r) => r.url));
    if (!input.force && alreadyAttached.size > 0) return { attached: 0, query, skipped: 'already_attached' };

    if (input.force) {
      const since = new Date(Date.now() - REPEAT_WINDOW_MS).toISOString();
      const { count: recent } = await db
        .from('research_sessions')
        .select('id', { count: 'exact', head: true })
        .eq('project_id', input.projectId)
        .eq('query', query)
        .gte('created_at', since);
      if ((recent ?? 0) > 0) return { attached: 0, query, skipped: 'recent' };
    }

    // Record the search before spending: a search that fails half way still
    // counts against the repeat window instead of being retried for free.
    const { data: session, error: sErr } = await db
      .from('research_sessions')
      .insert({
        project_id: input.projectId,
        query,
        mode: 'search',
        domains: ['developer', ...KNOWN_ISSUE_DOMAINS],
        result_count: 0,
        created_by: input.requestedBy ?? null,
      })
      .select('id')
      .single();
    if (sErr || !session) throw new Error(sErr?.message ?? 'research session insert failed');

    // Developer index first, then the web search for whatever slots are
    // left. Neither fetches the pages: only the title and excerpt are shown,
    // and each page fetch costs another credit.
    const developer = await firecrawlSearch(db, input.projectId, query, {
      limit: MAX_RESULTS,
      category: 'developer',
      scrape: false,
      bypassCache: input.force,
    }).catch((err) => {
      log.warn('developer-index search failed; using web results only', { err: errorForLog(err) });
      return [];
    });
    let results = developer;
    if (results.length < MAX_RESULTS) {
      const web = await firecrawlSearch(db, input.projectId, query, {
        limit: MAX_RESULTS,
        domains: [...KNOWN_ISSUE_DOMAINS],
        scrape: false,
        bypassCache: input.force,
      });
      results = [...results, ...web];
    }
    const seen = new Set(alreadyAttached);
    const phrase = relevancePhrase(message);
    results = results
      .filter((r) => isAboutTheError(r, phrase))
      .filter((r) => {
        if (seen.has(r.url)) return false;
        seen.add(r.url);
        return true;
      })
      .slice(0, MAX_RESULTS);

    await db.from('research_sessions').update({ result_count: results.length }).eq('id', session.id);
    if (results.length === 0) return { attached: 0, query };

    const now = new Date().toISOString();
    const { error: snErr } = await db.from('research_snippets').insert(
      results.map((r) => ({
        session_id: session.id,
        project_id: input.projectId,
        url: r.url,
        title: r.title,
        snippet: r.snippet,
        markdown: r.markdown ?? null,
        attached_to_report_id: input.reportId,
        attached_at: now,
        attached_by: null,
      })),
    );
    if (snErr) throw new Error(snErr.message);
    return { attached: results.length, query };
  } catch (err) {
    log.warn('known-issue lookup failed (non-fatal)', {
      projectId: input.projectId,
      reportId: input.reportId,
      err: errorForLog(err),
    });
    return { attached: 0, query, skipped: 'error' };
  }
}
