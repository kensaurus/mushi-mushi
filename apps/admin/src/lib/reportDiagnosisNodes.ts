/**
 * FILE: apps/admin/src/lib/reportDiagnosisNodes.ts
 * PURPOSE: One builder per lane of the diagnosis graph. Every field is read
 *          defensively: the report row is model output and may be partial.
 */

import { reportDiagnosisView } from './reportDiagnosis'
import { humanizeFixError } from './humanizeFixError'
import { CLOSE_REASONS } from './closeReasons'
import { verdictFromError } from './pdcaAct'
import { DIAGNOSIS_ANCHORS, STAGE1_ONLY_DETAIL, causeNeedsLook, headline, symptomNeedsLook, type DiagnosisNode } from './reportDiagnosisModel'
import { gradedHappenedEvidence } from './assessment'
import { reportedBy } from './reporterLabel'
import type { ReportDetail, ReportFixAttempt } from '../components/report-detail/types'

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

function num(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value != null && typeof value === 'object' && !Array.isArray(value)
}

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`
}

function pathOf(url: string | null | undefined): string | null {
  if (!url) return null
  try {
    return new URL(url).pathname || '/'
  } catch {
    return null
  }
}

/** `grok-4.7?reasoning_effort=xhigh` → `grok-4.7`. */
function modelName(model: string | null | undefined): string | null {
  const m = text(model)
  return m ? m.split('?')[0] : null
}

/**
 * Every `reports.source` the database allows. Anything not listed fell
 * through to "Reported by a user · bug widget", so a site-audit finding read as
 * a user's widget report (2026-10-31). 'widget' and an unset source keep that.
 */
const SOURCE_LABEL: Record<string, { title: string; detail: string }> = {
  site_watch: { title: 'Found by the live-site watch', detail: 'no user reported it' },
  site_audit: { title: 'Found by the site audit', detail: 'no user reported it' },
  sentry: { title: 'Imported from Sentry', detail: 'production error' },
  cloudwatch: { title: 'From an AWS CloudWatch alarm', detail: 'no user reported it' },
  store_review: { title: 'From an app store review', detail: 'low-star review' },
  voice: { title: 'Filed by voice', detail: 'transcribed request' },
  ux_loop: { title: 'Found by a screen repair run', detail: 'screen check' },
  ux_scorecard: { title: 'Found by the UX scorecard', detail: 'root cause across pages' },
  code_audit: { title: 'Found by a code audit', detail: 'no user reported it' },
  security_advisory: { title: 'From a security advisory', detail: 'a dependency is vulnerable' },
  security_scan: { title: 'Found by your CI security scan', detail: 'no user reported it' },
  native_config: { title: 'Found by the native config check', detail: 'a setting your plugin never reads' },
  security_check: { title: 'Found by the security check', detail: 'your Supabase data is open' },
  ai_scan: { title: 'Found by the AI and agents scan', detail: 'agent setup or model call' },
  library_modernizer: { title: 'Found by the library check', detail: 'outdated dependency' },
  skill_run: { title: 'Found by a skill run', detail: 'improvement round' },
  fresh_eyes: { title: 'Found by a first-user test', detail: 'new-user journey' },
  sdk_health: { title: 'Found by the SDK health check', detail: 'setup problem' },
  linear: { title: 'Imported from Linear', detail: 'linked issue' },
  slack: { title: 'Filed from Slack', detail: 'team message' },
  api: { title: 'Sent through the API', detail: 'CLI, MCP or a server' },
  sdk: { title: 'Sent by the app', detail: 'SDK call' },
}

function reportSource(report: ReportDetail): { title: string; detail: string } {
  const src = text((report as { source?: unknown }).source)
  if (src && SOURCE_LABEL[src]) return SOURCE_LABEL[src]
  if (text(report.environment?.userAgent) === 'site-watch') return SOURCE_LABEL.site_watch
  if (report.sentry_event_id) return SOURCE_LABEL.sentry
  const who = text(report.reporter_display_name)
  // Who, by the same words as the Reporter row and the Felt strip (reporterLabel.ts, review 2026-12-14 M4).
  return { title: reportedBy(who, report.reporter_kind), detail: 'bug widget' }
}

export function evidenceNodes(report: ReportDetail): DiagnosisNode[] {
  const nodes: DiagnosisNode[] = []
  const src = reportSource(report)
  const page = pathOf(report.environment?.url)
  const description = text(report.description) ?? 'No description.'
  nodes.push({
    id: 'report',
    lane: 'evidence',
    title: src.title,
    detail: [page, src.detail, report.created_at?.slice(0, 10)].filter(Boolean).join(' · '),
    state: 'observed',
    confidence: null,
    needsLook: false,
    why: description.length > 400 ? `${description.slice(0, 400)}…` : description,
    source: 'reports.description',
    anchor: DIAGNOSIS_ANCHORS.userReport,
  })

  const consoleLogs = Array.isArray(report.console_logs) ? report.console_logs : null
  const network = Array.isArray(report.network_logs) ? report.network_logs : null
  const perf = isObject(report.performance_metrics) ? report.performance_metrics : null
  const perfKeys = perf ? ['lcp', 'inp', 'cls', 'fcp', 'ttfb'].filter((k) => num(perf[k]) != null || num(perf[k.toUpperCase()]) != null) : []

  if (!consoleLogs && !network && perfKeys.length === 0) {
    nodes.push({
      id: 'browser',
      lane: 'evidence',
      title: 'No browser evidence captured',
      detail: 'no console, network or web vitals',
      state: 'observed',
      confidence: null,
      needsLook: false,
      why: 'The report arrived without console logs, network requests or web vitals, so the diagnosis rests on the description and the code. A report from the bug widget in your app carries this evidence.',
      source: 'console_logs · network_logs · performance_metrics',
    })
  } else {
    if (consoleLogs) {
      const errors = consoleLogs.filter((l) => l.level === 'error').length
      const warns = consoleLogs.filter((l) => l.level === 'warn' || l.level === 'warning').length
      const firstError = consoleLogs.find((l) => l.level === 'error')
      nodes.push({
        id: 'console',
        lane: 'evidence',
        title: errors > 0 ? plural(errors, 'console error', 'console errors') : 'No console errors',
        detail: `${plural(consoleLogs.length, 'log line', 'log lines')}${warns ? ` · ${plural(warns, 'warning', 'warnings')}` : ''}`,
        state: 'observed',
        confidence: null,
        needsLook: false,
        why: firstError ? `First error: ${headline(firstError.message, 240)}` : 'The browser logged no errors around the report.',
        source: 'console_logs',
        anchor: DIAGNOSIS_ANCHORS.console,
      })
    }
    if (network) {
      const failed = network.filter((r) => r.status >= 400 || r.status === 0 || Boolean(r.error))
      nodes.push({
        id: 'network',
        lane: 'evidence',
        title: failed.length > 0 ? plural(failed.length, 'failed request', 'failed requests') : 'No failed requests',
        detail: plural(network.length, 'request', 'requests'),
        state: 'observed',
        confidence: null,
        needsLook: false,
        why: failed[0] ? `First failure: ${failed[0].method} ${pathOf(failed[0].url) ?? failed[0].url} → ${failed[0].status || failed[0].error}` : 'Every captured request succeeded.',
        source: 'network_logs',
        anchor: DIAGNOSIS_ANCHORS.network,
      })
    }
    if (perf && perfKeys.length > 0) {
      const parts = perfKeys.slice(0, 3).map((k) => {
        const v = num(perf[k]) ?? num(perf[k.toUpperCase()]) ?? 0
        return `${k.toUpperCase()} ${k === 'cls' ? v.toFixed(2) : `${Math.round(v)} ms`}`
      })
      nodes.push({
        id: 'perf',
        lane: 'evidence',
        title: 'Web vitals captured',
        detail: parts.join(' · '),
        state: 'observed',
        confidence: null,
        needsLook: false,
        why: `Measured on the page when the report was sent: ${parts.join(', ')}.`,
        source: 'performance_metrics',
        anchor: DIAGNOSIS_ANCHORS.performance,
      })
    }
  }
  if (report.screenshot_url) {
    nodes.push({
      id: 'screenshot',
      lane: 'evidence',
      title: 'Screenshot attached',
      detail: 'what the user saw',
      state: 'observed',
      confidence: null,
      needsLook: false,
      why: 'The reporter sent a screenshot; the vision pass reads it alongside the description.',
      source: 'screenshot_url',
    })
  }
  const sentryLinks = Array.isArray(report.sentry_links) ? report.sentry_links.length : 0
  if (report.sentry_issue_url || sentryLinks > 0) {
    nodes.push({
      id: 'sentry',
      lane: 'evidence',
      title: sentryLinks > 1 ? plural(sentryLinks, 'linked Sentry issue', 'linked Sentry issues') : 'Linked Sentry issue',
      detail: text(report.sentry_release) ?? 'production error',
      state: 'observed',
      confidence: null,
      needsLook: false,
      why: 'Sentry captured this error in production; its stack and breadcrumbs feed the diagnosis.',
      source: 'sentry_links · sentry_issue_url',
      href: report.sentry_issue_url ?? undefined,
    })
  }
  return nodes
}

export function signalNodes(report: ReportDetail): DiagnosisNode[] {
  const nodes: DiagnosisNode[] = []
  const s1 = isObject(report.stage1_classification) ? report.stage1_classification : null
  if (s1) {
    const stated = text(s1.symptom) ?? text(s1.actual)
    const symptom = stated ?? text(report.summary) ?? 'Symptom not stated'
    const confidence = num(s1.confidence)
    const expected = text(s1.expected)
    const actual = text(s1.actual)
    nodes.push({
      id: 'symptom',
      lane: 'signal',
      // With no symptom of its own the node would print the report summary,
      // which the page already shows at the top (sweep 2026-11-18). Its full
      // text stays in the panel's "why".
      title: stated || !text(report.summary) ? `Symptom: ${headline(symptom, 90)}` : 'Symptom: as in the summary',
      // Category, severity and model are in the classification card; the node
      // repeated them (round-3 sweep 2026-11-19). Say only who read it.
      detail: 'first check',
      state: symptomNeedsLook(report.stage1_model) ? 'weak' : 'ok',
      confidence,
      needsLook: symptomNeedsLook(report.stage1_model),
      why: [expected && `Expected: ${expected}.`, actual && `Actual: ${actual}.`].filter(Boolean).join(' ') || symptom,
      source: 'stage1_classification',
      anchor: DIAGNOSIS_ANCHORS.classification,
    })
  }

  const s2 = isObject(report.stage2_analysis) ? report.stage2_analysis : null
  const calls = s2 && Array.isArray(s2.mcp_tool_calls) ? (s2.mcp_tool_calls as Array<Record<string, unknown>>) : []
  const similar = calls.find((c) => c.toolName === 'get_similar_bugs')
  if (similar) {
    const n = num(similar.resultCount) ?? 0
    nodes.push({
      id: 'similar',
      lane: 'signal',
      title: n === 0 ? 'No similar bug on file' : `${plural(n, 'similar bug', 'similar bugs')} found`,
      detail: 'searched past reports',
      state: 'observed',
      confidence: null,
      needsLook: false,
      why: n === 0
        ? 'Mushi Mushi looked for look-alike reports and found none, so the diagnosis rests on this report alone.'
        : `Mushi Mushi found ${plural(n, 'earlier report', 'earlier reports')} with the same shape and used them as context.`,
      source: 'stage2_analysis.mcp_tool_calls',
    })
  }
  const ctx = s2 && isObject(s2.code_context) ? s2.code_context : null
  if (ctx) {
    const files = num(ctx.fileCount) ?? 0
    const grounded = ctx.status === 'ok' && files > 0
    nodes.push({
      id: 'code',
      lane: 'signal',
      title: grounded ? `Read ${plural(files, 'file', 'files')} of your code` : 'Code not searched',
      detail: grounded ? 'indexed repository' : String(ctx.status ?? 'no index').replace(/_/g, ' '),
      state: grounded ? 'ok' : 'weak',
      confidence: null,
      needsLook: !grounded,
      why: grounded
        ? 'The diagnosis was grounded in the files your repository index returned for this symptom.'
        : ctx.status === 'switched_off'
          ? 'Code indexing is switched off for the repo, so the diagnosis was written without its code. Turn it on under Integrations and the next one can name a file.'
          : ctx.status === 'not_checked'
            ? 'Mushi Mushi could not check whether your code may be read, so it read none. Run the diagnosis again.'
            : 'The diagnosis was written without reading your code. Index the repository (Connect › GitHub) so the next diagnosis can name a file.',
      source: 'stage2_analysis.code_context',
    })
  }
  return nodes
}

/**
 * A report sorted without a model, in its source's own words. Every other
 * source (or a report a person sorted) gets the generic line. Report
 * f6df5143 (2026-11-22): a vuln-watch advisory, written from a template with
 * no model call, read "Diagnosis in progress · usually under a minute" four
 * days later while the Pipeline strip said the AI stages were not needed.
 */
const NO_MODEL_WORDS: Record<string, { title: string; detail: string; why: string }> = {
  security_advisory: {
    title: 'Written from a template: no AI needed',
    detail: 'security advisory',
    why: 'Mushi Mushi filed this from the advisory record (the vulnerable version, the fixed version and how serious it is) with a plain-English template. No AI model reads it, so there is no diagnosis to wait for: the fix is the upgrade the report names.',
  },
  security_scan: {
    title: 'Written from a template: no AI needed',
    detail: 'CI security scan',
    why: 'Your own CI ran the scanner (mushi-security.yml) and Mushi Mushi filed what it found with a plain-English template: the rule, where it is and how to fix it. No AI model reads it, so there is no diagnosis to wait for.',
  },
  native_config: {
    title: 'Written from a template: no AI needed',
    detail: 'native config check',
    why: 'Mushi Mushi read your Capacitor config and the published source of the plugin version your lockfile installs, and found a setting that plugin never reads. The report names the lines on both sides and the fix. No AI model was needed to find it.',
  },
  security_check: {
    title: 'Written from a template: no AI needed',
    detail: 'security check',
    why: "Mushi Mushi read your Supabase project's settings and, where it could, tested them live with your public key. The report names the rule, what the test showed and a proposed migration. No AI model decided it; it closes only when the re-test proves it fixed.",
  },
  ai_scan: {
    title: 'Written from a template: no AI needed',
    detail: 'AI and agents scan',
    why: 'Mushi Mushi read your agent skills, rules, MCP configs or model calls with fixed rules and filed what it found: the rule, the file and line, why it matters and the fix. No AI model decided it; it closes only when a full re-scan no longer finds it.',
  },
  sdk_health: {
    title: 'Written from a template: no AI needed',
    detail: 'setup task',
    why: 'The SDK health check wrote these setup steps itself. A setup task gets no AI diagnosis: the steps in the report are the fix.',
  },
  code_audit: {
    title: 'Written by the code audit: no AI triage needed',
    detail: 'code audit finding',
    why: 'The local code audit filed this finding with the file, the rule and the evidence line it reproduced, so it skips the AI triage.',
  },
}

const NO_MODEL_GENERIC = {
  title: 'Sorted without AI',
  detail: 'no AI diagnosis',
  why: 'This report was sorted without an AI model (filed already sorted by a Mushi Mushi check, or sorted by a person), so there is no AI diagnosis. The report text and the fix prompt hold what is known.',
}

/** After this long with no result and no error, a missing diagnosis is not "in progress". */
const DIAGNOSIS_PENDING_FOR_MS = 10 * 60_000

/** The first line of a stored error, capped: the full text sits behind the Pipeline strip's Details. */
function firstLine(raw: string, max = 200): string {
  const line = raw.split(/\r?\n| \/ /)[0]?.trim() ?? raw
  return line.length > max ? `${line.slice(0, max - 1)}…` : line
}

export function diagnosisNodes(report: ReportDetail, now: number = Date.now()): DiagnosisNode[] {
  const view = reportDiagnosisView(report)
  if (view.kind === 'full' || view.kind === 'streaming') {
    const d = view.diagnosis
    const pending = view.kind === 'streaming'
    const weak = causeNeedsLook(d.confidence, gradedHappenedEvidence(report as Parameters<typeof gradedHappenedEvidence>[0])?.level)
    const nodes: DiagnosisNode[] = []
    nodes.push({
      id: 'cause',
      lane: 'diagnosis',
      title: d.rootCause ? `Root cause: ${headline(d.rootCause, 100)}` : 'Root cause not stated',
      // ADR 0133: the model's own confidence is not shown, only who answered.
      detail: modelName(d.model) || 'deep diagnosis',
      state: pending ? 'pending' : weak || !d.rootCause ? 'weak' : 'ok',
      confidence: d.confidence,
      needsLook: !pending && (weak || !d.rootCause),
      why: d.rootCause ?? 'The deep diagnosis did not state a root cause.',
      source: 'stage2_analysis.rootCause',
      anchor: DIAGNOSIS_ANCHORS.diagnosis,
    })
    if (d.component) {
      const pointsAtCode = /[/.]/.test(d.component)
      nodes.push({
        id: 'component',
        lane: 'diagnosis',
        title: `Where: ${headline(d.component, 80)}`,
        detail: pointsAtCode ? 'file or function' : 'area of the app',
        state: pending ? 'pending' : weak || !pointsAtCode ? 'weak' : 'ok',
        confidence: d.confidence,
        needsLook: !pending && (weak || !pointsAtCode),
        why: pointsAtCode
          ? `The fix most likely goes in ${d.component}.`
          : `"${d.component}" names an area, not a file, so a fix agent may not find the code to change.`,
        source: 'stage2_analysis.component',
        anchor: DIAGNOSIS_ANCHORS.diagnosis,
      })
    }
    if (d.suggestedFix) {
      nodes.push({
        id: 'fixdir',
        lane: 'diagnosis',
        title: `Suggested fix: ${headline(d.suggestedFix, 90)}`,
        detail: 'in the fix prompt',
        state: pending ? 'pending' : 'ok',
        confidence: null,
        needsLook: false,
        why: d.suggestedFix,
        source: 'stage2_analysis.suggestedFix',
        anchor: DIAGNOSIS_ANCHORS.diagnosis,
      })
    }
    return nodes
  }
  const base = { id: 'cause', lane: 'diagnosis' as const, confidence: report.confidence ?? null, source: 'stage2_analysis', anchor: DIAGNOSIS_ANCHORS.diagnosis }
  if (view.kind === 'failed') {
    return [{ ...base, title: 'Diagnosis failed', detail: 'deep diagnosis did not finish', state: 'failed', needsLook: true, why: `${firstLine(view.message)} The Pipeline strip above has the full error and a Retry button.` }]
  }
  if (view.kind === 'waiting') {
    return [{ ...base, confidence: null, title: 'Not diagnosed yet', detail: 'plan limit or spend cap reached', state: 'weak', needsLook: true, why: view.message }]
  }
  if (view.kind === 'no_model') {
    const words = (view.source && NO_MODEL_WORDS[view.source]) || NO_MODEL_GENERIC
    return [{ ...base, confidence: null, ...words, state: 'ok', needsLook: false }]
  }
  if (view.kind === 'stage1_only') {
    // The report's confidence is the first check's certainty about the
    // category (the Symptom node shows it); there is no diagnosis to be sure
    // of, so no % here: "no full diagnosis 97%" read as a 97% diagnosis.
    return [{ ...base, confidence: null, title: 'Quick summary only; no full diagnosis', detail: STAGE1_ONLY_DETAIL, state: 'ok', needsLook: false, why: 'Only the category was decided, so there is no root cause to show here. The fix prompt still gives your agent everything Mushi Mushi knows.' }]
  }
  const created = report.created_at ? Date.parse(report.created_at) : NaN
  if (Number.isFinite(created) && now - created >= DIAGNOSIS_PENDING_FOR_MS) {
    return [{ ...base, confidence: null, title: 'Not diagnosed', detail: 'no result and no error', state: 'weak', needsLook: true, why: 'No diagnosis was stored for this report and no error either, so triage most likely never ran on it. The Pipeline strip above shows where it stopped, with a Retry when one can help.' }]
  }
  return [{ ...base, title: 'Diagnosis in progress', detail: 'usually under a minute', state: 'pending', needsLook: false, why: 'Mushi Mushi is still reading this report.' }]
}

/**
 * The Review's grade (judge_eval.judge_score) under this marks its node "needs a look". A grade of
 * the diagnosis, not the diagnosis model's own confidence, so ADR 0134 left it in place.
 */
const REVIEW_GRADE_LOOK_BELOW = 0.8

/** True when nothing a model wrote is on this report, so the judge has nothing to grade. */
function sortedWithoutModel(report: ReportDetail): boolean {
  return reportDiagnosisView(report).kind === 'no_model'
}

export function checkNodes(report: ReportDetail): DiagnosisNode[] {
  const nodes: DiagnosisNode[] = []
  const judge = report.judge_eval
  if (judge) {
    const score = num(judge.judge_score)
    const agreed = judge.classification_agreed !== false
    nodes.push({
      id: 'judge',
      lane: 'check',
      title: agreed ? 'Review agrees with the triage' : 'Review disagrees with the triage',
      detail: score != null ? `score ${Math.round(score * 100)}%` : 'second model',
      state: agreed && (score == null || score >= REVIEW_GRADE_LOOK_BELOW) ? 'ok' : 'weak',
      confidence: score,
      needsLook: !agreed || (score != null && score < REVIEW_GRADE_LOOK_BELOW),
      why: text(judge.judge_reasoning) ?? 'Review, a second model, checked the category, severity, component and repro steps.',
      source: 'judge_eval',
    })
  } else if (sortedWithoutModel(report)) {
    nodes.push({
      id: 'judge',
      lane: 'check',
      title: 'Nothing for Review to check',
      detail: 'no AI triage ran',
      state: 'unchecked',
      confidence: null,
      needsLook: false,
      why: 'Review checks what an AI model decided about a report. No model sorted this one, so there is nothing to wait for.',
      source: 'judge_eval',
    })
  } else {
    nodes.push({
      id: 'judge',
      lane: 'check',
      title: 'Not reviewed yet',
      detail: 'Review checks a sample',
      state: 'unchecked',
      confidence: null,
      needsLook: false,
      why: 'Review, a second model, checks a sample of triaged reports (category, severity, component, repro). This one has not been reviewed yet.',
      source: 'judge_eval',
    })
  }
  const view = reportDiagnosisView(report)
  const steps = view.kind === 'full' || view.kind === 'streaming' ? view.diagnosis.reproductionSteps : []
  if (view.kind === 'full' || view.kind === 'streaming') {
    nodes.push({
      id: 'repro',
      lane: 'check',
      title: steps.length > 0 ? plural(steps.length, 'reproduction step', 'reproduction steps') : 'No reproduction steps',
      detail: steps.length > 0 ? 'how to see it happen' : 'a fix cannot be proven by replay',
      state: steps.length > 0 ? 'ok' : 'weak',
      confidence: null,
      needsLook: steps.length === 0,
      why: steps.length > 0 ? steps.map((s, i) => `${i + 1}. ${s}`).join('\n') : 'Without steps, nobody can confirm the fix by replaying the bug.',
      source: 'stage2_analysis.reproductionSteps',
      anchor: DIAGNOSIS_ANCHORS.diagnosis,
    })
  }
  return nodes
}

function attemptNode(attempts: ReportFixAttempt[]): DiagnosisNode {
  const latest = attempts[0]
  const who = [latest.agent, modelName(latest.llm_model)].filter(Boolean).join(' · ') || 'fix agent'
  const more = attempts.length > 1 ? ` · ${plural(attempts.length, 'attempt', 'attempts')}` : ''
  const base = { id: 'attempt', lane: 'fix' as const, confidence: null, source: 'fix_attempts', detail: `${who}${more}` }
  // Its own PR closed, its change shipped inside a batch PR (2026-12-05): done, named by the batch.
  if (!latest.merged_at && latest.shipped_at && latest.merged_via_pr_number) {
    return { ...base, title: `Fix shipped in PR #${latest.merged_via_pr_number}`, state: 'done', needsLook: false, why: 'Its own pull request was closed; the change landed inside that merged pull request.', href: latest.merged_via_pr_url ?? undefined }
  }
  if (latest.pr_state === 'merged' || latest.merged_at) {
    return { ...base, title: `Fix merged${latest.pr_number ? ` (PR #${latest.pr_number})` : ''}`, state: 'done', needsLook: false, why: `The fix landed${latest.files_changed?.length ? ` and changed ${plural(latest.files_changed.length, 'file', 'files')}` : ''}.`, href: latest.pr_url ?? undefined }
  }
  if (latest.pr_url) {
    return { ...base, title: `Pull request ${latest.pr_number ? `#${latest.pr_number} ` : ''}opened`, state: 'ok', needsLook: false, why: `The agent opened a draft pull request${latest.files_changed?.length ? ` touching ${plural(latest.files_changed.length, 'file', 'files')}` : ''}. Review it, then merge from the Fixes page.`, href: latest.pr_url }
  }
  if (latest.status === 'failed' || latest.status.startsWith('skipped')) {
    const human = humanizeFixError(latest.error)
    const title = latest.status.startsWith('skipped') ? 'Fix not attempted' : 'Agent stopped without a pull request'
    return { ...base, title, state: 'failed', needsLook: true, why: human ? `${human.title} ${human.hint}`.trim() : latest.error ?? 'The fix attempt ended without a pull request.' }
  }
  return { ...base, title: 'Fix in progress', state: 'pending', needsLook: false, why: 'A coding agent is drafting the fix; this updates when it opens a pull request or stops.' }
}

export function fixNodes(report: ReportDetail, diagnosisReady: boolean): DiagnosisNode[] {
  const attempts = Array.isArray(report.fix_attempts) ? report.fix_attempts : []
  const nodes: DiagnosisNode[] = []
  if (attempts.length > 0) nodes.push(attemptNode(attempts))
  const status = (report.status ?? '').toLowerCase()
  const latest = nodes[0]
  let next: Pick<DiagnosisNode, 'title' | 'detail' | 'why' | 'state'> | null = null
  // A closed report ends on the decision, never on "retry" (report f5575c9e).
  const closedLabel = CLOSE_REASONS.find((r) => r.value === report.closed_reason)?.label
  // Local-lane runs before 2026-10-29 carry the verdict only in the error line.
  const verdict = attempts[0]?.failure_category ?? verdictFromError(attempts[0]?.error)
  const needsPerson = verdict === 'needs_human'
  if (status === 'verified') next = { title: 'Verified in production', detail: 'loop closed', why: 'The fix shipped and the bug did not come back.', state: 'done' }
  // Set aside by an expiry (stale): say so, and where Undo is.
  else if (status === 'dismissed' && report.closed_reason === 'expired_no_progress') next = { title: 'Set aside: no progress in 30 days', detail: 'decision', why: "Nothing moved on it for 30 days, so it was set aside. Since 30 Dec 2026 a user's report is never set aside. Put it back from Fix progress, What's stuck.", state: 'done' }
  // A Security drift report whose objects now show on the app that made them: moved, not fixed.
  else if (status === 'dismissed' && report.closed_reason === 'moved_to_other_app') next = { title: 'Moved: these objects belong to another app', detail: 'decision', why: 'A Security scan found that the objects it listed are made by another connected app, or by none. They are now listed once, on that app or on the first app connected to this database. Nothing was fixed or dropped.', state: 'done' }
  // A person accepted a security finding's risk (F14): say so, and that the day to look again does not reopen it.
  else if (status === 'dismissed' && report.closed_reason === 'accepted_risk') next = { title: 'Closed: risk accepted', detail: 'decision', why: 'Someone accepted this risk with a reason and a day to look again, both kept with the report. Mushi Mushi does not reopen it on that day by itself; reopen it from the bug status bar.', state: 'done' }
  else if (status === 'dismissed') next = { title: closedLabel ? `Closed: ${closedLabel}` : 'Closed', detail: 'decision', why: 'Someone closed this report, so nothing runs on it. Reopen it from the triage bar if it comes back.', state: 'done' }
  else if (status === 'fixed' || latest?.state === 'done') next = { title: 'Check it in production', detail: 'next step', why: 'The fix merged. Watch for the bug to come back; Mushi Mushi reopens the report if it does.', state: 'open' }
  else if (latest?.state === 'ok') next = { title: 'Review and merge the pull request', detail: 'next step', why: 'Read the diff and the CI result, then merge from the Fixes page or GitHub.', state: 'open' }
  else if (latest?.state === 'failed' && needsPerson) next = { title: 'A person decides this one', detail: 'next step', why: 'The agent said this needs a decision, not a code change. Decide it yourself, or close it as "Not a code bug" in the triage bar; a retry would stop the same way.', state: 'open' }
  else if (latest?.state === 'failed' && verdict === 'already_fixed') next = { title: 'Check it is fixed, then close it', detail: 'next step', why: 'The agent found the bug already fixed in the code. If your app agrees, close the report as fixed; if not, send it again with what you still see.', state: 'open' }
  else if (latest?.state === 'failed' && (verdict === 'not_actionable' || verdict === 'wrong_repo')) next = { title: verdict === 'wrong_repo' ? 'Connect the right repo, or close it' : 'Close it, or point at the code', detail: 'next step', why: verdict === 'wrong_repo' ? 'The agent says the code is in another repo. Connect that repo and send it again.' : 'The agent found nothing in the code to change: often config, an outage or expected behaviour. Close it as "Not a code bug", or send it again with the file or screen to look at.', state: 'open' }
  else if (latest?.state === 'failed') next = { title: 'Check the weak spots, then retry', detail: 'next step', why: 'Look at the marked nodes first: a vague component or missing repro steps usually stop the agent. Fix those in the triage bar, then start the fix again or paste the fix prompt into your editor.', state: 'open' }
  else if (!latest && diagnosisReady && status !== 'dismissed') next = { title: 'Fix it: start a fix or paste the prompt', detail: 'next step', why: 'Copy the fix prompt into your coding agent, or send it to a cloud agent from "Fix it with your coding agent".', state: 'open' }
  if (next) nodes.push({ id: 'next', lane: 'fix', confidence: null, needsLook: false, source: 'status · fix_attempts', anchor: DIAGNOSIS_ANCHORS.diagnosis, ...next })
  return nodes
}
