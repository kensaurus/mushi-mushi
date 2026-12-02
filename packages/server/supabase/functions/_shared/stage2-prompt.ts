/**
 * FILE: packages/server/supabase/functions/_shared/stage2-prompt.ts
 * PURPOSE: Stage 2's user prompt (classify-report). Moved out of
 * classify-report/index.ts so it can be tested without booting the edge
 * function.
 */

import { reporterCategoryHint } from './report-category.ts';

/** The report's Sentry ids and filtered breadcrumbs, as a prompt section ('' when none). */
// deno-lint-ignore no-explicit-any
export function stage2SentryContext(report: any): string {
  return report.sentry_event_id
    ? `\n## Sentry Context\n- Event ID: ${report.sentry_event_id}\n- Replay ID: ${report.sentry_replay_id ?? 'none'}${
        (() => {
          // Stage-2 Sentry breadcrumb injection (P1):
          // `reports.breadcrumbs` is populated by the @mushi-mushi/web SDK
          // forwarder, which proxies `Sentry.addBreadcrumb` and stamps the
          // last ~50 events onto every classified report. We feed the most
          // recent 10 *relevant* crumbs to the Stage-2 LLM so the
          // classifier can correlate "user clicked X then saw error Y"
          // without re-fetching from the Sentry API.
          const crumbs = (report as { breadcrumbs?: unknown }).breadcrumbs
          if (!Array.isArray(crumbs) || crumbs.length === 0) return ''
          const relevant = (crumbs as Array<Record<string, unknown>>)
            .filter((b) => {
              const lvl = String(b.level ?? '').toLowerCase()
              const cat = String(b.category ?? '').toLowerCase()
              return (
                lvl === 'error' ||
                lvl === 'warning' ||
                cat === 'navigation' ||
                cat === 'ui.click' ||
                cat === 'ui.tap' ||
                cat === 'fetch' ||
                cat === 'network'
              )
            })
            .slice(-10)
            .map((b) => {
              // Sentry stamps `timestamp` as seconds-since-epoch (number);
              // tolerate both the number form and the ISO-string form some
              // SDK transports re-serialize to.
              const tsRaw = b.timestamp
              const ts = typeof tsRaw === 'number'
                ? new Date(tsRaw * 1000).toISOString()
                : typeof tsRaw === 'string'
                  ? tsRaw
                  : ''
              const msg = b.message ? String(b.message).slice(0, 120) : ''
              return `  [${b.level ?? '?'}][${b.category ?? '?'}] ${ts} ${msg}`
            })
            .join('\n')
          return relevant
            ? `\n- Recent breadcrumbs (filtered — last 10 errors/navigation/clicks/fetch):\n${relevant}`
            : ''
        })()
      }`
    : '';
}

export interface Stage2PromptInput {
  // deno-lint-ignore no-explicit-any
  extraction: any;
  // deno-lint-ignore no-explicit-any
  scrubbedReport: any;
  // deno-lint-ignore no-explicit-any
  env: any;
  // deno-lint-ignore no-explicit-any
  evidence: any;
  sentryContext: string;
  nativePlaybook: string;
  codeContext: string;
  ragResult: { reason: string; detail?: string | null };
  ontologyContext: string;
  inventoryContext: string;
  mcpContextSection: string;
}

export function buildStage2UserPrompt(input: Stage2PromptInput): string {
  const { extraction, scrubbedReport, env, evidence, sentryContext, nativePlaybook, codeContext, ragResult, ontologyContext, inventoryContext, mcpContextSection } = input;
  const evidenceSection = evidence
    ? `\n## Sanitized Evidence (Stage 1 air-gap output)
- Console errors: ${evidence.console?.errorCount ?? 0}
- Console warnings: ${evidence.console?.warnCount ?? 0}
- Top error types: ${(evidence.console?.topErrorTypes ?? []).join(', ') || 'none'}
- Network failures: ${evidence.network?.failureCount ?? 0}
- Status buckets: ${JSON.stringify(evidence.network?.statusBuckets ?? {})}
- Failed methods: ${(evidence.network?.topMethods ?? []).join(', ') || 'none'}
- Performance: LCP ${evidence.perf?.lcp ?? '?'}ms · FCP ${evidence.perf?.fcp ?? '?'}ms · CLS ${evidence.perf?.cls ?? '?'} · INP ${evidence.perf?.inp ?? '?'}ms · TTFB ${evidence.perf?.ttfb ?? '?'}ms · LongTasks ${evidence.perf?.longTasks ?? 0}
- Replay: ${evidence.replay ? `${evidence.replay.eventCount} events · ${evidence.replay.clickCount} clicks · ${evidence.replay.rageClickClusters} rage-click clusters · ${evidence.replay.deadTapCount} dead taps` : 'none'}
- App diagnostics: ${evidence.appDiagnostics ? `${evidence.appDiagnostics.lineCount} lines · ${evidence.appDiagnostics.slowCount} at 1.5 s or more · slowest ${evidence.appDiagnostics.maxMs ?? '?'}ms` : 'none'}`
    : '\n## Sanitized Evidence: not yet computed';

  return `## Stage 1 Extraction (structured, trusted)
- Symptom: ${extraction?.symptom ?? 'unknown'}
- Action: ${extraction?.action ?? 'unknown'}
- Expected: ${extraction?.expected ?? 'unknown'}
- Actual: ${extraction?.actual ?? 'unknown'}
- Emotion: ${extraction?.emotion || 'not captured'}
- Stage 1 Category: ${extraction?.category ?? scrubbedReport.user_category}
${reporterCategoryHint(scrubbedReport, { trusted: true })}
- Stage 1 Severity: ${extraction?.severity ?? 'unknown'}
- Stage 1 Confidence: ${extraction?.confidence ?? 'unknown'}

## Trusted Environment Metadata
- Page URL: ${env.url || 'unknown'}
- Viewport: ${env.viewport?.width ?? '?'}x${env.viewport?.height ?? '?'}
- Platform: ${env.platform || 'unknown'}
${evidenceSection}
${sentryContext}${nativePlaybook}
${codeContext ? `\n## Relevant Code Files\n${codeContext}` : `\n## Relevant Code Files\nCode context unavailable (${ragResult.reason}${ragResult.detail ? `: ${ragResult.detail}` : ''}). Do not speculate about specific file names or code you cannot see.`}
${ontologyContext}${inventoryContext}${mcpContextSection}`;
}
