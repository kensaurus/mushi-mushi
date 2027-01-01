import type { Command } from 'commander';
import { loadConfig, type CliConfig } from '../config.js';
import { apiCall, nextStep, outputIsJson, requireConfig, requireUuid, type ApiError } from '../cli-shared.js';
import { MushiCliError } from '../errors.js';
import { assertEndpoint } from '../endpoint.js';
import { printErrLine, printLine } from '../print.js';

/**
 * Exit status when a merge or fix dispatch waits for a person's OK (ADR 0088):
 * not a failure, but nothing ran, so `mushi fix … && next-step` must not go on.
 */
const EXIT_AWAITING_APPROVAL = 4;

interface CliApproval {
  id: string;
  kind?: string;
  status?: string;
  summary?: string;
  url?: string;
  expiresAt?: string;
  result?: Record<string, unknown> | null;
}

/** The approval in a 409 APPROVAL_REQUIRED answer, or null. */
function approvalOf(result: ApiError): CliApproval | null {
  if (result.error.code !== 'APPROVAL_REQUIRED') return null;
  const a = (result.data as { approval?: unknown } | undefined)?.approval as Record<string, unknown> | undefined;
  if (!a || typeof a.id !== 'string' || !a.id) return null;
  const str = (x: unknown) => (typeof x === 'string' ? x : undefined);
  return { id: a.id, kind: str(a.kind), status: str(a.status), summary: str(a.summary), url: str(a.url), expiresAt: str(a.expiresAt) };
}

function printWaiting(approval: CliApproval): void {
  printErrLine(`Waiting for a person's OK: ${approval.url ?? 'open the Mushi console → Waiting for your OK'}`);
  if (approval.summary) printErrLine(`  ${approval.summary}`);
  if (approval.expiresAt) printErrLine(`  The request waits until ${approval.expiresAt}. Nothing has run yet.`);
}

/** The part of a report `fixes tail` reads. */
interface TailedReport {
  active_dispatch?: { id: string } | null;
  fix_attempts?: Array<{ status?: string | null; pr_url?: string | null }>;
}

const TAIL_RETRY_MS = 1_000;
/** Connections in a row that bring nothing before `fixes tail` gives up. */
const TAIL_SILENT_TRIES = 5;

interface TailEvent {
  name: string;
  text: string;
  /** The same for the same event on another connection. */
  key: string;
  /** The stream ends here, the fix does not. */
  reconnect: boolean;
}

/** The events of one connection. Any other end than run.completed or run.failed is the connection's, not the fix's. */
async function* tailEvents(body: ReadableStream<Uint8Array>): AsyncGenerator<TailEvent> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      buffer += decoder.decode(value, { stream: true });
      // A frame ends with an empty line, and one read may hold half of it.
      const frames = buffer.split('\n\n');
      buffer = frames.pop() ?? '';
      for (const frame of frames) {
        const event = tailEventOf(frame);
        if (event) yield event;
      }
    }
  } catch {
    // A dropped connection: the caller connects again.
  } finally {
    await reader.cancel().catch(() => {});
  }
}

/**
 * One frame of the fix stream, or null for one that says nothing new: the heartbeat
 * comments, and the older `status`, `error` and `done` frames that repeat the `run.*` ones.
 */
function tailEventOf(frame: string): TailEvent | null {
  const name = /^event: (.+)$/m.exec(frame)?.[1];
  const raw = /^data: (.+)$/m.exec(frame)?.[1];
  if (!name || !raw || !(name.startsWith('run.') || name === 'fix.event')) return null;
  let data: Record<string, unknown>;
  try {
    data = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return null;
  }
  const said = (name === 'fix.event' ? data : data.payload ?? {}) as Record<string, unknown>;
  const output = (said.output ?? {}) as Record<string, unknown>;
  const text = [said.label, said.status, said.detail, said.message, output.prUrl]
    .filter((x): x is string => typeof x === 'string' && x !== '')
    .join('  ');
  // A fix event keeps its id on every connection; a run event gets a new one.
  const id = name === 'fix.event' ? /^id: (.+)$/m.exec(frame)?.[1] : undefined;
  return { name, text, key: `${name} ${id ?? text}`, reconnect: name === 'run.failed' && said.retryable === true };
}

const APPROVAL_POLL_MS = 5_000;
/** How long --wait waits for a person (the request itself waits 24 hours). */
const APPROVAL_MAX_POLLS = 360; // 30 min

/**
 * Poll GET /v1/admin/approvals/:id until a person decides. Returns the
 * decided approval, or null when --wait ran out first.
 */
async function waitForApproval(approvalId: string, cfg: CliConfig): Promise<CliApproval | null> {
  for (let i = 0; i < APPROVAL_MAX_POLLS; i++) {
    await new Promise((r) => setTimeout(r, APPROVAL_POLL_MS));
    const res = await apiCall<{ approval?: CliApproval }>(`/v1/admin/approvals/${encodeURIComponent(approvalId)}`, cfg);
    if (!res.ok) continue;
    const approval = res.data.approval;
    if (approval && approval.status && approval.status !== 'pending') return approval;
  }
  return null;
}

/** What a decided approval means, in one line; null when the action ran. */
function approvalRefusal(approval: CliApproval): string | null {
  if (approval.status === 'approved') return null;
  if (approval.status === 'declined') return 'A person declined the request. Nothing ran.';
  if (approval.status === 'expired') return 'Nobody approved the request in time. Nothing ran; ask again.';
  const why = (approval.result as { message?: unknown } | null | undefined)?.message;
  return `The request was approved, but Mushi refused to run it${typeof why === 'string' && why ? `: ${why}` : '.'}`;
}

/** `owner/name` of a GitHub repo URL, lower-cased; null when it is not one. */
function githubOwnerName(url: string): string | null {
  const cleaned = url
    .trim()
    .replace(/^git@github\.com:/i, 'https://github.com/')
    .replace(/\/+$/, '')
    .replace(/\.git$/i, '');
  const match = cleaned.match(/github\.com\/([^/]+)\/([^/]+)/i);
  return match ? `${match[1]}/${match[2]}`.toLowerCase() : null;
}

/**
 * `--repo` takes a linked repo's id or its GitHub `owner/name`. A name is
 * looked up among the project's linked repos (GET /v1/admin/repo/repos), so
 * it needs a project id; the server still checks the id belongs to it.
 */
async function resolveTargetRepoId(repo: string, cfg: CliConfig): Promise<string> {
  if (!repo.includes('/')) return requireUuid(repo, '--repo');
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) {
    throw new MushiCliError('E_INVALID_INPUT', '--repo must be a repo id or owner/name', 'e.g. --repo acme/app-backend');
  }
  if (!cfg.projectId) {
    throw new MushiCliError(
      'E_INVALID_INPUT',
      '--repo owner/name needs a project to look the repo up in',
      'pass --project-id or set MUSHI_PROJECT_ID, or pass the repo id instead',
    );
  }
  const res = await apiCall<Array<{ id: string; repo_url: string }>>(
    `/v1/admin/repo/repos?project_id=${encodeURIComponent(cfg.projectId)}`,
    cfg,
  );
  if (!res.ok) {
    printErrLine('Error listing linked repos:', res.error.message);
    process.exit(1);
  }
  const linked = res.data ?? [];
  const matches = linked.filter((r) => githubOwnerName(r.repo_url) === repo.toLowerCase());
  if (matches.length === 1) return matches[0]!.id;
  const names = linked.map((r) => githubOwnerName(r.repo_url) ?? r.repo_url).join(', ') || 'none';
  throw new MushiCliError(
    'E_INVALID_INPUT',
    matches.length === 0
      ? `${repo} is not linked to this project`
      : `${repo} matches ${matches.length} linked repos; pass the repo id`,
    `linked repos: ${names}`,
  );
}

/** GET /v1/admin/fixes/:id/verification (Plan 024, ADR 0035). */
interface CliVerification {
  headSha: string | null
  gates: Array<{ id: string; status: string; label: string; detail: string }>
  passed: boolean
  autoMerge?: { state: string; detail: string | null } | null
  regressions?: Array<Record<string, unknown>>
  /** When the gates were last checked; tells a fresh result from one before a --rerun. */
  evaluatedAt?: string | null
}

/**
 * What `verification` is: `checked` = the current result; `queued` = a re-check
 * was accepted and its result is not in, so `verification` is the one from
 * before it, or null; `not_checked` = no result and none asked for.
 */
type VerificationStatus = 'checked' | 'queued' | 'not_checked'

const GATE_MARK: Record<string, [string, string]> = {
  pass: ['✓', 'pass'],
  fail: ['✗', 'fail'],
  pending: ['…', 'pending'],
  unavailable: ['–', 'unavailable'],
  not_set_up: ['○', 'not set up'],
}

const AUTO_MERGE_WORDS: Record<string, string> = {
  none: 'not merged by Mushi',
  eligible: 'eligible, waiting for the next run',
  merged: 'merged by Mushi',
  skipped: 'skipped',
  failed: 'failed',
}

const SIGNAL_WORDS: Record<string, string> = {
  ci_failed_on_merge: 'CI failed on the merge commit',
  report_reopened: 'the report was reopened',
  new_report_in_changed_file: 'a new report names a file this fix changed',
}

/** The gate checklist as lines: glyph, word, label, then what to do. */
function renderVerification(v: CliVerification): string[] {
  const lines = [`Head ${v.headSha ? v.headSha.slice(0, 7) : 'unknown'}: ${v.passed ? 'every gate passes' : 'not verified yet'}`]
  for (const g of v.gates ?? []) {
    const [glyph, word] = GATE_MARK[g.status] ?? ['?', g.status]
    lines.push(`  ${glyph} ${word.padEnd(11)} ${g.label}`)
    if (g.detail && g.status !== 'pass') lines.push(`                ${g.detail}`)
  }
  const am = v.autoMerge
  if (am) lines.push(`Automatic merge: ${AUTO_MERGE_WORDS[am.state] ?? am.state}${am.detail ? `. ${am.detail}` : ''}`)
  for (const r of v.regressions ?? []) {
    const signal = String(r['signal'] ?? '')
    const revertUrl = (r['revertPrUrl'] ?? r['revert_pr_url']) as string | null | undefined
    const revertState = String(r['revertState'] ?? r['revert_state'] ?? 'none')
    const detail = typeof r['detail'] === 'string' && r['detail'] ? `: ${r['detail']}` : ''
    lines.push(`Regression: ${SIGNAL_WORDS[signal] ?? signal}${detail}`)
    if (revertUrl) lines.push(`  Revert PR: ${revertUrl}`)
    else if (revertState === 'not_safe') lines.push('  No revert PR: later commits changed the same files. Revert by hand.')
    else if (revertState === 'needs_person') lines.push('  No revert PR: a person decides (see the reason above).')
  }
  return lines
}

export function registerFixCommands(program: Command): void {
// ─── mushi fix ───────────────────────────────────────────────────────────────

const fixCmd = program.command('fix').description('Dispatch an agentic fix for a report')

fixCmd
  .argument('<reportId>', 'Report UUID to fix')
  .option(
    '--agent <name>',
    'Agent adapter: claude_code (default), cursor_cloud, codex, mcp',
    'claude_code',
  )
  .option(
    '--model <slug>',
    'Model override for cursor_cloud (e.g. composer-latest)',
  )
  .option(
    '--no-auto-pr',
    'For cursor_cloud: skip automatic PR creation (branch only)',
  )
  .option(
    '--wait',
    'Poll until terminal state and exit non-zero on error/cancelled (CI-friendly)',
  )
  .option(
    '--repo <repoId|owner/name>',
    "Linked repo to open the fix PR against (a project with several repos). Default: the project's primary repo",
  )
  .option('-e, --endpoint <url>', 'API endpoint (overrides MUSHI_API_ENDPOINT)')
  .option('--api-key <key>', 'API key (overrides MUSHI_API_KEY)')
  .option('--project-id <id>', 'Project ID (overrides MUSHI_PROJECT_ID)')
  .addHelpText('after', `
Examples:
  npx mushi-mushi fix abc123 --agent cursor_cloud --wait
  npx mushi-mushi fix abc123 --agent cursor_cloud --model composer-latest --no-auto-pr
  npx mushi-mushi fix abc123 --agent claude_code

  # A project with a frontend and a backend repo: send the fix to the backend
  npx mushi-mushi fix abc123 --repo acme/app-backend

  # CI: fail the pipeline if the fix errors
  npx mushi-mushi fix $REPORT_ID --agent cursor_cloud --wait && echo "Fix PR opened"`)
  .action(async (reportId: string, opts: {
    agent: string
    model?: string
    autoPr: boolean
    wait?: boolean
    repo?: string
    endpoint?: string
    apiKey?: string
    projectId?: string
  }) => {
    requireUuid(reportId, 'reportId')
    const cfg = loadConfig(undefined, { endpoint: opts.endpoint })
    if (opts.apiKey) cfg.apiKey = opts.apiKey
    if (opts.projectId) cfg.projectId = opts.projectId
    if (!cfg.apiKey) requireConfig()
    const targetRepoId = opts.repo ? await resolveTargetRepoId(opts.repo, cfg) : undefined

    const isTTY = process.stdout.isTTY

    const emitEvent = (type: string, data: Record<string, unknown>) => {
      if (isTTY) {
        const ts = new Date().toISOString()
        printLine(`[${ts}] ${type}`, JSON.stringify(data))
      } else {
        process.stdout.write(JSON.stringify({ type, ...data }) + '\n')
      }
    }

    emitEvent('dispatch.start', {
      reportId,
      agent: opts.agent,
      model: opts.model ?? null,
      targetRepoId: targetRepoId ?? null,
    })

    const body: Record<string, unknown> = {
      reportId,
      projectId: cfg.projectId,
      agent: opts.agent,
      ...(targetRepoId ? { targetRepoId } : {}),
    }
    if (opts.agent === 'cursor_cloud') {
      if (opts.model) body.cursorModel = opts.model
      if (!opts.autoPr) body.cursorAutoCreatePR = false
    }

    const result = await apiCall<{
      dispatchId?: string; fixId?: string; status?: string; agentId?: string; runId?: string; prUrl?: string
    }>('/v1/admin/fixes/dispatch', cfg, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })

    let dispatched: { dispatchId?: string; fixId?: string; status?: string; agentId?: string; runId?: string; prUrl?: string }
    if (!result.ok) {
      // An API key only asks: a person approves the fix in the console (ADR 0088).
      const approval = approvalOf(result)
      if (!approval) {
        printErrLine('Error dispatching fix:', result.error.message)
        const next = nextStep(result, cfg.projectId)
        if (next) printErrLine(`  → fix: ${next}`)
        process.exit(1)
      }
      emitEvent('dispatch.approval_required', { approvalId: approval.id, url: approval.url ?? null, expiresAt: approval.expiresAt ?? null })
      printWaiting(approval)
      if (!opts.wait) process.exit(EXIT_AWAITING_APPROVAL)
      const decided = await waitForApproval(approval.id, cfg)
      if (!decided) {
        printErrLine('Nobody approved it within 30 minutes. The request still waits in the console.')
        process.exit(EXIT_AWAITING_APPROVAL)
      }
      const refusal = approvalRefusal(decided)
      if (refusal) {
        printErrLine(refusal)
        process.exit(1)
      }
      const approvedId = (decided.result as { dispatchId?: unknown } | null | undefined)?.dispatchId
      dispatched = { dispatchId: typeof approvedId === 'string' ? approvedId : undefined, status: 'queued' }
      emitEvent('dispatch.approved', { approvalId: decided.id, dispatchId: dispatched.dispatchId ?? null })
    } else {
      dispatched = result.data
    }

    const { dispatchId, fixId, status, agentId, runId, prUrl } = dispatched
    emitEvent('dispatch.ok', { dispatchId, fixId, status, agentId, runId, prUrl })

    if (!opts.wait) {
      process.exit(0)
    }

    // The route answers with the dispatch job id; poll that job.
    if (!dispatchId) {
      printErrLine('No dispatchId returned — cannot poll.')
      process.exit(1)
    }

    // Poll until terminal state.
    const POLL_MS = 5_000
    const MAX_POLLS = 120 // 10 min max
    const TERMINAL = new Set(['completed', 'failed', 'error', 'cancelled', 'skipped', 'skipped_unsupported_agent', 'skipped_no_sandbox'])

    for (let i = 0; i < MAX_POLLS; i++) {
      await new Promise(r => setTimeout(r, POLL_MS))
      const pollResult = await apiCall<{ status?: string; pr_url?: string; error?: string; cursor_agent_id?: string }>(
        `/v1/admin/fixes/dispatch/${dispatchId}`,
        cfg,
      )
      if (!pollResult.ok) {
        emitEvent('poll.error', { error: pollResult.error.message })
        continue
      }
      const s = pollResult.data.status
      emitEvent('fix.status', { status: s, pr_url: pollResult.data.pr_url, cursor_agent_id: pollResult.data.cursor_agent_id })

      if (s && TERMINAL.has(s)) {
        const success = s === 'completed'
        if (!success) {
          printErrLine(`Fix ended with status: ${s}${pollResult.data.error ? ` — ${pollResult.data.error}` : ''}`)
          process.exit(1)
        }
        process.exit(0)
      }
    }

    printErrLine('Polling timed out after 10 minutes. The fix may still be running.')
    process.exit(1)
  })

const fixes = program.command('fixes').description('Fix dispatch management')

fixes
  .command('tail')
  .description(
    'Stream SSE dispatch events for a report in real time. ' +
      'Useful for headless debugging without opening the browser.',
  )
  .requiredOption('--report-id <id>', 'Report ID to follow')
  .action(async (opts: { reportId: string }) => {
    const config = loadConfig()
    if (!config.apiKey) { printErrLine('Run `npx mushi-mushi login` first'); process.exit(1) }
    if (!config.endpoint) { printErrLine('No endpoint configured. Run `npx mushi-mushi init`'); process.exit(1) }
    requireUuid(opts.reportId, '--report-id')

    // The stream belongs to the fix job, so ask the report which one is running.
    const report = await apiCall<TailedReport>(`/v1/admin/reports/${encodeURIComponent(opts.reportId)}`, config)
    if (!report.ok) {
      printErrLine(`Error: ${report.error.message}`)
      process.exit(1)
    }
    const dispatchId = report.data.active_dispatch?.id
    if (!dispatchId) {
      printLine('No fix is running for this report.')
      const last = report.data.fix_attempts?.[0]
      if (last?.status) printLine(`Last attempt: ${[last.status, last.pr_url].filter(Boolean).join(', ')}`)
      process.exit(0)
    }

    printLine(`Tailing the fix for report ${opts.reportId}…`)
    printLine(`(Ctrl-C to stop)\n`)

    // The key goes in the headers: never over plain http:// to another machine.
    const url = `${assertEndpoint(config.endpoint)}/v1/admin/fixes/dispatch/${encodeURIComponent(dispatchId)}/stream`
    const headers = {
      'Authorization': `Bearer ${config.apiKey}`,
      'X-Mushi-Api-Key': config.apiKey,
      'X-Mushi-Project': config.projectId ?? '',
      'Accept': 'text/event-stream',
    }

    // Handle Ctrl-C gracefully
    process.on('SIGINT', () => {
      printLine('\nDisconnected.')
      process.exit(0)
    })

    // The api ends a stream after some minutes, a fix can take longer: connect
    // again until the fix itself ends. Each connection tells the story from the
    // start, so a line is printed once.
    const printed = new Set<string>()
    let silentTries = 0
    while (silentTries < TAIL_SILENT_TRIES) {
      silentTries++
      const res = await fetch(url, { headers }).catch(() => null)
      if (res && res.status >= 400 && res.status < 500 && res.status !== 429) {
        printErrLine(`Failed to connect: HTTP ${res.status}`)
        const text = await res.text().catch(() => '')
        if (text) printErrLine(text.slice(0, 300))
        process.exit(1)
      }
      if (res?.ok && res.body) {
        for await (const event of tailEvents(res.body)) {
          silentTries = 0
          if (event.reconnect) break
          if (!printed.has(event.key)) {
            printed.add(event.key)
            printLine(`${new Date().toISOString()}  ${event.name.padEnd(24)}  ${event.text}`)
          }
          if (event.name === 'run.completed') process.exit(0)
          if (event.name === 'run.failed') process.exit(1)
        }
      }
      await new Promise((resolve) => setTimeout(resolve, TAIL_RETRY_MS))
    }
    printErrLine('Lost the connection before the fix finished. Run the command again to keep watching.')
    process.exit(1)
  })

fixes
  .command('merge <fixId>')
  .description(
    'Squash-merge the fix PR on GitHub and mark the report Fixed (same as console merge)',
  )
  .option(
    '--method <method>',
    'GitHub merge method: squash (default), merge, or rebase',
    'squash',
  )
  .option(
    '--override',
    'Not available here: the CLI signs in with an API key, and only a person in the Mushi console can override an AI review "hold" (with a reason)',
  )
  .option('--wait', "When a person's OK is needed, wait (up to 30 minutes) for them to approve it")
  .option('--json', 'Machine-readable JSON output')
  .action(async (fixId: string, opts: { method: string; override?: boolean; wait?: boolean; json?: boolean }) => {
    const config = loadConfig()
    if (!config.apiKey) { printErrLine('Run `npx mushi-mushi login` first'); process.exit(1) }
    if (!config.endpoint) { printErrLine('No endpoint configured. Run `npx mushi-mushi init`'); process.exit(1) }

    if (opts.override) {
      printErrLine(
        'Overriding an AI review "hold" needs a person in the Mushi console: open the fix, read the findings, and choose Merge anyway with a reason. The CLI signs in with an API key, which cannot override (ADR 0030).',
      )
      process.exit(1)
    }

    const method = opts.method as 'squash' | 'merge' | 'rebase'
    if (!['squash', 'merge', 'rebase'].includes(method)) {
      printErrLine('--method must be squash, merge, or rebase')
      process.exit(1)
    }

    const result = await apiCall<{
      merged?: boolean
      alreadyMerged?: boolean
      reportId?: string
      reportStatus?: string | null
      review?: { state: string; label: string; overridden: boolean }
    }>(`/v1/admin/fixes/${fixId}/merge`, config, {
      method: 'POST',
      body: JSON.stringify({ mergeMethod: method }),
    })

    if (!result.ok) {
      // An API key only asks: a person approves the merge in the console (ADR 0088).
      const approval = approvalOf(result)
      if (approval) {
        if (opts.json) console.log(JSON.stringify({ ok: false, status: 'approval_required', approval }, null, 2))
        else printWaiting(approval)
        if (!opts.wait) process.exit(EXIT_AWAITING_APPROVAL)
        const decided = await waitForApproval(approval.id, config)
        if (!decided) {
          printErrLine('Nobody approved it within 30 minutes. The request still waits in the console.')
          process.exit(EXIT_AWAITING_APPROVAL)
        }
        const refusal = approvalRefusal(decided)
        if (refusal) {
          if (opts.json) console.log(JSON.stringify({ ok: false, approval: decided }, null, 2))
          else printErrLine(refusal)
          process.exit(1)
        }
        if (opts.json) console.log(JSON.stringify({ ok: true, approval: decided }, null, 2))
        else printLine(`Approved and merged${typeof decided.result?.sha === 'string' ? ` (${decided.result.sha})` : ''}.`)
        return
      }
      if (opts.json) {
        console.log(JSON.stringify({ ok: false, error: result.error }, null, 2))
      } else {
        printErrLine('Merge failed:', result.error.message)
        if (result.error.code === 'REVIEW_HOLD') {
          printErrLine(`Read the review: npx mushi-mushi fixes review ${fixId} --show. To merge anyway, override the hold in the Mushi console (with a reason).`)
        }
      }
      process.exit(1)
    }

    const data = result.data ?? {}
    if (opts.json) {
      console.log(JSON.stringify({ ok: true, ...data }, null, 2))
      return
    }

    if (data.alreadyMerged) {
      printLine(`PR was already merged. Report status: ${data.reportStatus ?? 'unknown'}`)
    } else {
      printLine(`Merged successfully. Report status: ${data.reportStatus ?? 'fixed'}`)
    }
    if (data.review) {
      printLine(`${data.review.label}${data.review.overridden ? ' (overridden)' : ''}`)
    }
  })

interface CliFixReview {
  state: string
  label: string
  /** The line above the pull request comment, and why the verdict was raised (server 2026-12-24+). */
  heading?: string | null
  verdictReason?: string | null
  summary: string | null
  reason: string | null
  findings: Array<{ severity: string; file: string; line: number | null; issue: string; suggested_fix: string }>
  removesBehavior: string[]
  needsHumanDecision: string | null
  commentUrl: string | null
}

function printReview(review: CliFixReview): void {
  printLine(review.label)
  if (review.heading) printLine(review.heading)
  if (review.verdictReason) printLine(review.verdictReason)
  if (review.reason) printLine(review.reason)
  if (review.summary) printLine(`\n${review.summary}`)
  for (const f of review.findings) {
    const where = f.file === '(general)' ? '' : ` ${f.file}${f.line ? `:${f.line}` : ''}`
    printLine(`  - ${f.severity}${where}: ${f.issue} Fix: ${f.suggested_fix}`)
  }
  for (const r of review.removesBehavior) printLine(`  - removes: ${r}`)
  if (review.needsHumanDecision) printLine(`Needs your decision: ${review.needsHumanDecision}`)
  if (review.commentUrl) printLine(`On GitHub: ${review.commentUrl}`)
}

fixes
  .command('review <fixId>')
  .description('Re-run the AI review of a fix PR (ADR 0030), or show the current one with --show')
  .option('--show', 'Show the current review instead of starting a new one')
  .option('--json', 'Machine-readable JSON output')
  .action(async (fixId: string, opts: { show?: boolean; json?: boolean }) => {
    const config = loadConfig()
    if (!config.apiKey) { printErrLine('Run `npx mushi-mushi login` first'); process.exit(1) }
    if (!config.endpoint) { printErrLine('No endpoint configured. Run `npx mushi-mushi init`'); process.exit(1) }

    const result = opts.show
      ? await apiCall<{ review?: CliFixReview }>(`/v1/admin/fixes/${fixId}/timeline`, config)
      : await apiCall<{ review?: CliFixReview; reused?: boolean; message?: string }>(`/v1/admin/fixes/${fixId}/review`, config, { method: 'POST' })
    if (!result.ok) {
      if (opts.json) console.log(JSON.stringify({ ok: false, error: result.error }, null, 2))
      else printErrLine(opts.show ? 'Could not read the review:' : 'Review not started:', result.error.message)
      process.exit(1)
    }
    const review = result.data?.review
    if (opts.json) {
      console.log(JSON.stringify({ ok: true, review: review ?? null }, null, 2))
      return
    }
    // The server keeps the review of a commit it already read (P2-14) and says so.
    const reused = (result.data as { reused?: boolean; message?: string } | undefined)?.reused === true
    if (!opts.show) printLine(reused ? ((result.data as { message?: string }).message ?? 'This commit was already reviewed.') : 'Review queued. It takes a few minutes; check with --show.')
    if (review) printReview(review)
  })

fixes
  .command('verify <fixId>')
  .description("Show the verified-merge gates for a fix PR's current head (ADR 0035), or re-check them with --rerun")
  .option('--rerun', 'Ask for a re-check now; its result takes a few minutes')
  .option('--json', 'Machine-readable JSON output')
  .addHelpText('after', `
Gates: AI review, CI, a test that fails without the fix, no tests weakened,
a small change, and a second review. Mushi merges on its own only when every
gate passes and Verified merge is on for the project.
JSON: "status" is checked, queued (a re-check runs; "verification" is the result from before it, or null)
or not_checked.
Docs: https://kensaur.us/mushi-mushi/docs/admin/verified-merge`)
  .action(async (fixId: string, opts: { rerun?: boolean; json?: boolean }) => {
    requireUuid(fixId, 'fixId')
    const config = requireConfig()
    const json = outputIsJson(opts.json)
    let evaluatedBefore: string | null = null
    if (opts.rerun) {
      const started = await apiCall<CliVerification | null>(`/v1/admin/fixes/${fixId}/verify`, config, { method: 'POST' })
      if (!started.ok) {
        if (json) console.log(JSON.stringify({ ok: false, error: started.error }, null, 2))
        else printErrLine('Re-check not started:', started.error.message)
        process.exit(1)
      }
      evaluatedBefore = started.data?.evaluatedAt ?? null
    }
    const result = await apiCall<CliVerification>(`/v1/admin/fixes/${fixId}/verification`, config)
    // The server answers NOT_FOUND until the first check. After an accepted
    // re-check that is "not yet", not a failure.
    const notYet = opts.rerun && !result.ok && result.error.code === 'NOT_FOUND'
    if (!result.ok && !notYet) {
      if (json) console.log(JSON.stringify({ ok: false, error: result.error }, null, 2))
      else printErrLine('Could not read the verification:', result.error.message)
      process.exit(1)
    }
    const verification = result.ok ? (result.data ?? null) : null
    const evaluatedAt = verification?.evaluatedAt ?? null
    const fresh = !opts.rerun || (evaluatedAt !== null && evaluatedAt !== evaluatedBefore)
    const status: VerificationStatus = verification && fresh ? 'checked' : opts.rerun ? 'queued' : 'not_checked'
    if (json) {
      console.log(JSON.stringify({ ok: true, status, verification }, null, 2))
      return
    }
    if (status === 'queued') {
      printLine(`Re-check queued; its result is not in yet. See it in a few minutes: npx mushi-mushi fixes verify ${fixId}`)
      if (!verification) return
      printLine(`The result from before the re-check${evaluatedAt ? ` (${evaluatedAt})` : ''}:`)
    }
    if (!verification) {
      printLine('No verification for this fix yet. Mushi checks open agent PRs every 10 minutes after their review.')
      return
    }
    for (const line of renderVerification(verification)) printLine(line)
  })

fixes
  .command('refresh-ci <fixId>')
  .description('Pull latest GitHub Actions check-run status for a fix attempt (on-demand ci-sync)')
  .option('--json', 'Machine-readable JSON output')
  .action(async (fixId: string, opts: { json?: boolean }) => {
    const config = loadConfig()
    if (!config.apiKey) { printErrLine('Run `npx mushi-mushi login` first'); process.exit(1) }
    if (!config.endpoint) { printErrLine('No endpoint configured. Run `npx mushi-mushi init`'); process.exit(1) }

    const result = await apiCall<{
      check_run_status?: string | null
      check_run_conclusion?: string | null
      check_run_updated_at?: string | null
    }>(`/v1/admin/fixes/${fixId}/refresh-ci`, config, { method: 'POST' })

    if (!result.ok) {
      if (opts.json) {
        console.log(JSON.stringify({ ok: false, error: result.error }, null, 2))
      } else {
        printErrLine('CI refresh failed:', result.error.message)
      }
      process.exit(1)
    }

    const data = result.data ?? {}
    if (opts.json) {
      console.log(JSON.stringify({ ok: true, ...data }, null, 2))
      return
    }

    const status = data.check_run_status ?? 'unknown'
    const conclusion = data.check_run_conclusion ?? '—'
    const updated = data.check_run_updated_at
      ? new Date(data.check_run_updated_at).toISOString()
      : '—'
    printLine(`CI status: ${status} · conclusion: ${conclusion} · updated: ${updated}`)
  })

fixes
  .command('rerun-ci <fixId>')
  .description('Re-run the failed or cancelled CI runs on a fix PR\'s latest commit (for example after the test machine stopped)')
  .option('--json', 'Machine-readable JSON output')
  .action(async (fixId: string, opts: { json?: boolean }) => {
    const config = loadConfig()
    if (!config.apiKey) { printErrLine('Run `npx mushi-mushi login` first'); process.exit(1) }
    if (!config.endpoint) { printErrLine('No endpoint configured. Run `npx mushi-mushi init`'); process.exit(1) }

    const result = await apiCall<{ rerun?: Array<{ runId: number }>; headSha?: string }>(
      `/v1/admin/fixes/${fixId}/ci/rerun`,
      config,
      { method: 'POST' },
    )
    if (!result.ok) {
      if (opts.json) console.log(JSON.stringify({ ok: false, error: result.error }, null, 2))
      else printErrLine('Re-run failed:', result.error.message)
      process.exit(1)
    }
    const runs = result.data?.rerun ?? []
    if (opts.json) {
      console.log(JSON.stringify({ ok: true, ...result.data }, null, 2))
      return
    }
    printLine(`Re-ran ${runs.length} run${runs.length === 1 ? '' : 's'}: ${runs.map((r) => `#${r.runId}`).join(', ')}`)
  })

}
