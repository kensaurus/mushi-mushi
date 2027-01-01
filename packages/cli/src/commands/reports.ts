import type { Command } from 'commander';
import { apiCall, die, requireConfig, requireUuid, fmtDate, pad, outputIsJson, printResult } from '../cli-shared.js';
import type { ReportListData, ReportDetail } from '../cli-types.js';
import { oneLine, resolveProjectId } from '../command-helpers.js';
import { MushiCliError } from '../errors.js';
import { printErrText, printLine } from '../print.js';

/** The severities `reports file` accepts (the server checks the same set). */
const FILE_REPORT_SEVERITIES = ['critical', 'high', 'medium', 'low'] as const;

interface FileReportFlags {
  title?: string;
  description?: string;
  severity?: string;
  component?: string;
  lane?: string;
}

/** What a stored report's status can be; `resolved` is saved as `fixed`. */
const REPORT_STATUSES = ['new', 'classified', 'grouped', 'triaged', 'fixing', 'in_progress', 'fixed', 'verified', 'reopened', 'dismissed', 'pending', 'submitted', 'queued'];

/** The `status` filter as the server stores it. A word it does not know found nothing and read as "no bugs". */
function statusFilter(raw: string): string {
  const status = raw.trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (status === 'resolved') return 'fixed';
  if (REPORT_STATUSES.includes(status)) return status;
  throw new MushiCliError('E_INVALID_INPUT', `--status does not know "${raw}".`, `use one of: ${REPORT_STATUSES.slice(0, 10).join(', ')}. Leave it out to see every report`);
}

function severityFilter(raw: string): string {
  const severity = raw.trim().toLowerCase();
  if ((FILE_REPORT_SEVERITIES as readonly string[]).includes(severity)) return severity;
  throw new MushiCliError('E_INVALID_INPUT', `--severity must be one of: ${FILE_REPORT_SEVERITIES.join(', ')}.`);
}

/** The table's width with a full summary. */
const TABLE_WIDTH = 130;

const LANE_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The POST /v1/admin/projects/:id/reports body, validated with the server's bounds before any call. */
function buildFileReportBody(flags: FileReportFlags): Record<string, unknown> {
  const title = (flags.title ?? '').trim();
  const description = (flags.description ?? '').trim();
  if (title.length < 3 || title.length > 200) {
    throw new MushiCliError('E_INVALID_INPUT', '--title must be 3 to 200 characters.');
  }
  if (description.length < 1 || description.length > 10_000) {
    throw new MushiCliError('E_INVALID_INPUT', '--description must be 1 to 10000 characters.');
  }
  const body: Record<string, unknown> = { title, description };
  if (flags.severity !== undefined) {
    const severity = flags.severity.trim().toLowerCase();
    if (!(FILE_REPORT_SEVERITIES as readonly string[]).includes(severity)) {
      throw new MushiCliError('E_INVALID_INPUT', `--severity must be one of: ${FILE_REPORT_SEVERITIES.join(', ')}.`);
    }
    body['severity'] = severity;
  }
  if (flags.component !== undefined) {
    const component = flags.component.trim();
    if (component.length > 200) throw new MushiCliError('E_INVALID_INPUT', '--component is at most 200 characters.');
    if (component) body['component'] = component;
  }
  if (flags.lane !== undefined) {
    if (!LANE_ID_RE.test(flags.lane.trim())) throw new MushiCliError('E_INVALID_INPUT', '--lane must be a lane id (npx mushi-mushi worker status lists them).');
    body['queue'] = { laneId: flags.lane.trim() };
  }
  return body;
}

interface FiledReport {
  reportId: string;
  projectId: string;
  title: string;
  status: string;
  severity: string | null;
  component: string | null;
  queued?: { laneId: string } | null;
}

export function registerReportsCommands(program: Command): void {
// ─── reports ──────────────────────────────────────────────────────────────────
const reports = program.command('reports').description('Manage bug reports')

reports
  .command('list')
  .description('List recent reports for the current project')
  .option('--limit <n>', 'Max results (1–100)', '20')
  .option('--status <status>', 'Filter by status: new|classified|fixing|fixed|verified|reopened|dismissed')
  .option('--severity <severity>', 'Filter by severity: critical|high|medium|low')
  .option('--search <query>', 'Full-text search in summary and description')
  .option('--json', 'Output as JSON (alias for -o json)')
  .addHelpText('after', `
Examples:
  npx mushi-mushi reports list
  npx mushi-mushi reports list --status new --severity critical
  npx mushi-mushi reports list --search "button not working" --limit 5 --json`)
  .action(async (opts: { limit: string; status?: string; severity?: string; search?: string; json?: boolean }) => {
    const config = requireConfig()
    const limit = Math.min(Math.max(1, parseInt(opts.limit) || 20), 100)
    const params = new URLSearchParams({ limit: String(limit) })
    if (opts.status) params.set('status', statusFilter(opts.status))
    if (opts.severity) params.set('severity', severityFilter(opts.severity))
    if (opts.search) params.set('search', opts.search)
    const result = await apiCall<ReportListData>(`/v1/sync/reports?${params}`, config)
    if (!result.ok) die(result)
    printResult(result.data, {
      json: opts.json,
      render(d) {
        const rows = d.reports
        if (rows.length === 0) {
          printLine('No reports found.')
          if (opts.status || opts.severity || opts.search) printLine('  Without a filter: npx mushi-mushi reports list')
          else printLine('  Send a first one from your app, or a test: npx mushi-mushi test')
          return
        }
        // A terminal narrower than the table broke every row in two. There, two lines per report.
        if (process.stdout.isTTY && (process.stdout.columns ?? 80) < TABLE_WIDTH) {
          const width = Math.max(40, process.stdout.columns ?? 80)
          for (const r of rows) {
            printLine(oneLine(r.summary ?? r.description, width - 1) || '(no text)')
            printLine(`  ${r.id}  ${r.severity ?? 'unset'} · ${r.status ?? 'new'} · ${fmtDate(r.created_at)}`)
          }
          if (d.total > rows.length) printLine(`\n  … ${d.total - rows.length} more. Use --limit to see more.`)
          printLine('\n  One in full: npx mushi-mushi reports show <id>')
          return
        }
        printLine(`${pad('ID', 38)} ${pad('SEV', 9)} ${pad('STATUS', 12)} ${pad('CREATED', 17)} SUMMARY`)
        printLine('─'.repeat(110))
        for (const r of rows) {
          const sev = r.severity ?? 'unset'
          const status = r.status ?? 'new'
          const summary = oneLine(r.summary ?? r.description, 50)
          printLine(`${pad(r.id, 38)} ${pad(sev, 9)} ${pad(status, 12)} ${pad(fmtDate(r.created_at), 17)} ${summary}`)
        }
        if (d.total > rows.length) printLine(`\n  … ${d.total - rows.length} more. Use --limit to see more.`)
      },
    })
  })

reports
  .command('thread <id>')
  .description('Show unified timeline for a report (comments, fixes, QA, pipelines)')
  .option('--json', 'Output as JSON (alias for -o json)')
  .option('--watch', 'Poll for new timeline entries (TTY only)')
  .action(async (id: string, opts: { json?: boolean; watch?: boolean }) => {
    requireUuid(id, 'report id')
    const config = requireConfig()
    const fetchTimeline = async () => {
      const result = await apiCall<{ report_id: string; timeline: Array<{
        id: string; lane: string; at: string; title: string; body?: string; status?: string
      }> }>(`/v1/sync/reports/${id}/timeline`, config)
      if (!result.ok) {
        if (result.httpStatus === 404 || result.error.code === 'NOT_FOUND') {
          printErrText(`error: report "${id}" not found\n`)
          process.exit(3)
        }
        die(result)
      }
      return result.data
    }

    const render = (data: Awaited<ReturnType<typeof fetchTimeline>>) => {
      if (outputIsJson(opts.json)) {
        console.log(JSON.stringify(data, null, 2))
        return
      }
      printLine(`Timeline for ${data.report_id}`)
      printLine('─'.repeat(72))
      for (const e of data.timeline) {
        printLine(`${fmtDate(e.at)}  [${e.lane}] ${oneLine(e.title, 200)}${e.status ? ` (${e.status})` : ''}`)
        if (e.body) printLine(`    ${e.body.replace(/\n/g, '\n    ')}`)
      }
    }

    if (opts.watch && process.stdout.isTTY) {
      let lastLen = -1
      for (;;) {
        const data = await fetchTimeline()
        if (data.timeline.length !== lastLen) {
          console.clear()
          render(data)
          lastLen = data.timeline.length
        }
        await new Promise((r) => setTimeout(r, 3000))
      }
    }

    render(await fetchTimeline())
  })

reports
  .command('show <id>')
  .description('Show full details for a single report')
  .option('--json', 'Output as JSON (alias for -o json)')
  .action(async (id: string, opts: { json?: boolean }) => {
    requireUuid(id, 'report id')
    const config = requireConfig()
    const result = await apiCall<ReportDetail>(`/v1/sync/reports/${id}`, config)
    if (!result.ok) {
      if (result.httpStatus === 404 || result.error.code === 'NOT_FOUND') {
        printErrText(`error: report "${id}" not found\n`)
        process.exit(3)
      }
      die(result)
    }
    printResult(result.data, {
      json: opts.json,
      render(r) {
        printLine(`Report: ${r.id}`)
        printLine(`  Status:   ${r.status ?? 'new'}`)
        printLine(`  Severity: ${r.severity ?? 'unset'}`)
        printLine(`  Category: ${r.category ?? '—'}`)
        printLine(`  Created:  ${fmtDate(r.created_at)}`)
        // Before the report's own words, so whoever reads them, a person or an agent, has read this.
        for (const warning of (r.agent_notice ?? '').split('\n\n').filter(Boolean)) printLine(`  ${oneLine(warning.replaceAll('**', ''), 600)}`)
        if (r.summary) printLine(`  Summary:  ${oneLine(r.summary, 500)}`)
        if (r.description) {
          printLine(`  Description:`)
          printLine(`    ${r.description.replace(/\n/g, '\n    ')}`)
        }
        if (r.environment?.url) printLine(`  URL:      ${r.environment.url}`)
        if (r.component) printLine(`  Component: ${r.component}`)
        if (r.sentry_event_id) printLine(`  Sentry:   ${r.sentry_event_id}`)
        if (r.fix_id) printLine(`  Fix:      ${r.fix_id}`)
        if (r.tags && Object.keys(r.tags).length > 0) printLine(`  Tags:     ${JSON.stringify(r.tags)}`)
      },
    })
  })

reports
  .command('triage <id>')
  .description('Update the status and/or severity of a report')
  .option('--status <status>', 'New status: new|triaged|in_progress|resolved|dismissed')
  .option('--severity <severity>', 'New severity: critical|high|medium|low')
  .option('--note <text>', 'Internal triage note')
  .option('--json', 'Output as JSON (alias for -o json)')
  .addHelpText('after', `
Examples:
  npx mushi-mushi reports triage <id> --status triaged --severity high
  npx mushi-mushi reports triage <id> --status in_progress --note "assigned to @alice"`)
  .action(async (id: string, opts: { status?: string; severity?: string; note?: string; json?: boolean }) => {
    requireUuid(id, 'report id')
    const config = requireConfig()
    const body: Record<string, string> = {}
    if (opts.status) body['status'] = opts.status
    if (opts.severity) body['severity'] = opts.severity
    if (opts.note) body['note'] = opts.note
    if (Object.keys(body).length === 0) {
      printErrText('error: provide at least one of --status, --severity, or --note\n')
      process.exit(2)
    }
    const result = await apiCall<ReportDetail>(`/v1/sync/reports/${id}`, config, {
      method: 'PATCH',
      body: JSON.stringify(body),
    })
    if (!result.ok) {
      if (result.httpStatus === 404 || result.error.code === 'NOT_FOUND') {
        printErrText(`error: report "${id}" not found\n`)
        process.exit(3)
      }
      die(result)
    }
    printResult(result.data, {
      json: opts.json,
      render() {
        printLine(`✓ Updated report ${id}`)
        if (opts.status) printLine(`  Status:   ${opts.status}`)
        if (opts.severity) printLine(`  Severity: ${opts.severity}`)
        if (opts.note) printLine(`  Note:     ${opts.note}`)
      },
    })
  })

reports
  .command('resolve <id>')
  .description('Mark a report as resolved (shorthand for triage --status resolved)')
  .option('--note <text>', 'Resolution note')
  .option('--json', 'Output as JSON (alias for -o json)')
  .action(async (id: string, opts: { note?: string; json?: boolean }) => {
    requireUuid(id, 'report id')
    const config = requireConfig()
    const body: Record<string, string> = { status: 'resolved' }
    if (opts.note) body['note'] = opts.note
    const result = await apiCall<ReportDetail>(`/v1/sync/reports/${id}`, config, {
      method: 'PATCH',
      body: JSON.stringify(body),
    })
    if (!result.ok) {
      if (result.httpStatus === 404 || result.error.code === 'NOT_FOUND') {
        printErrText(`error: report "${id}" not found\n`)
        process.exit(3)
      }
      die(result)
    }
    printResult(result.data, {
      json: opts.json,
      render() {
        printLine(`✓ Resolved report ${id}`)
        if (opts.note) printLine(`  Note: ${opts.note}`)
      },
    })
  })

reports
  .command('reopen <id>')
  .description('Reopen a resolved or dismissed report')
  .option('--note <text>', 'Note explaining the reopen')
  .option('--json', 'Output as JSON (alias for -o json)')
  .action(async (id: string, opts: { note?: string; json?: boolean }) => {
    requireUuid(id, 'report id')
    const config = requireConfig()
    const body: Record<string, string> = { status: 'reopened' }
    if (opts.note) body['note'] = opts.note
    const result = await apiCall<ReportDetail>(`/v1/sync/reports/${id}`, config, {
      method: 'PATCH',
      body: JSON.stringify(body),
    })
    if (!result.ok) {
      if (result.httpStatus === 404 || result.error.code === 'NOT_FOUND') {
        printErrText(`error: report "${id}" not found\n`)
        process.exit(3)
      }
      die(result)
    }
    printResult(result.data, {
      json: opts.json,
      render() { printLine(`✓ Reopened report ${id}`) },
    })
  })

reports
  .command('verify <id>')
  .description('Not available here: a person confirms that a fix works, in the app or in the Mushi console')
  .option('--note <text>', 'Not used')
  .option('--json', 'Not used')
  .action((id: string) => {
    printErrText(
      'error: a person confirms that a fix works: the reporter in the app, or someone on the team in the Mushi console. ' +
      `The CLI signs in with an API key, which cannot. To mark it fixed: npx mushi-mushi reports resolve ${id}\n`,
    )
    process.exit(1)
  })

reports
  .command('dismiss <id>')
  .description('Dismiss a report (not a real bug / out of scope)')
  .option('--note <text>', 'Reason for dismissal')
  .option('--json', 'Output as JSON (alias for -o json)')
  .action(async (id: string, opts: { note?: string; json?: boolean }) => {
    requireUuid(id, 'report id')
    const config = requireConfig()
    const body: Record<string, string> = { status: 'dismissed' }
    if (opts.note) body['note'] = opts.note
    const result = await apiCall<ReportDetail>(`/v1/sync/reports/${id}`, config, {
      method: 'PATCH',
      body: JSON.stringify(body),
    })
    if (!result.ok) {
      if (result.httpStatus === 404 || result.error.code === 'NOT_FOUND') {
        printErrText(`error: report "${id}" not found\n`)
        process.exit(3)
      }
      die(result)
    }
    printResult(result.data, {
      json: opts.json,
      render() { printLine(`✓ Dismissed report ${id}`) },
    })
  })

reports
  .command('reply <id> <message>')
  .description('Send a visible reply to the reporter widget for a report')
  .option('--author <name>', 'Display name for the sender (default: "Mushi Mushi Admin")')
  .option('--json', 'Output as JSON (alias for -o json)')
  .addHelpText('after', `
Examples:
  npx mushi-mushi reports reply <id> "Thanks for reporting — fixing this in the next release."
  npx mushi-mushi reports reply <id> "Can you share a screenshot?" --author "Alice"`)
  .action(async (id: string, message: string, opts: { author?: string; json?: boolean }) => {
    requireUuid(id, 'report id')
    const config = requireConfig()
    const body: Record<string, string> = { message }
    if (opts.author) body['author_name'] = opts.author
    const result = await apiCall<{ comment: unknown }>(`/v1/sync/reports/${id}/reply`, config, {
      method: 'POST',
      body: JSON.stringify(body),
    })
    if (!result.ok) {
      if (result.httpStatus === 404 || result.error.code === 'NOT_FOUND') {
        printErrText(`error: report "${id}" not found\n`)
        process.exit(3)
      }
      die(result)
    }
    printResult(result.data, {
      json: opts.json,
      render() { printLine(`✓ Reply sent to reporter for report ${id}`) },
    })
  })

reports
  .command('search <query>')
  .description('Search reports by keyword in summary and description')
  .option('--limit <n>', 'Max results (1–50)', '10')
  .option('--status <status>', 'Filter by status')
  .option('--json', 'Output as JSON (alias for -o json)')
  .addHelpText('after', `
Examples:
  npx mushi-mushi reports search "login button"
  npx mushi-mushi reports search "404 error" --status new --limit 20`)
  .action(async (query: string, opts: { limit: string; status?: string; json?: boolean }) => {
    const config = requireConfig()
    const limit = Math.min(Math.max(1, parseInt(opts.limit) || 10), 50)
    const params = new URLSearchParams({ search: query, limit: String(limit) })
    if (opts.status) params.set('status', statusFilter(opts.status))
    const result = await apiCall<ReportListData>(`/v1/sync/reports?${params}`, config)
    if (!result.ok) die(result)
    printResult(result.data, {
      json: opts.json,
      render(d) {
        const rows = d.reports
        if (rows.length === 0) { printLine(`No reports matching "${query}".`); return }
        printLine(`${rows.length} result${rows.length === 1 ? '' : 's'} for "${query}":`)
        printLine('')
        for (const r of rows) {
          printLine(`  ${r.id}`)
          printLine(`    ${r.severity ?? 'unset'} · ${r.status ?? 'new'} · ${fmtDate(r.created_at)}`)
          const text = r.summary ?? r.description ?? ''
          if (text) printLine(`    ${oneLine(text, 76)}`)
          printLine('')
        }
      },
    })
  })


reports
  .command('file')
  .description('File a report by hand (a backlog item, a bug you found yourself); it is triaged like any other report')
  .requiredOption('--title <text>', 'One-line title (3-200 characters)')
  .requiredOption('--description <text>', 'What happens, steps, what you expected (up to 10000 characters)')
  .option('--severity <severity>', 'Your hint: critical|high|medium|low (triage may refine it)')
  .option('--component <name>', 'Area of the app, e.g. checkout')
  .option('--lane <id>', 'Also put it at the end of one of your local worker lanes (npx mushi-mushi worker status lists them)')
  .option('--project <id>', 'Project ID (defaults to the configured project)')
  .option('--project-id <id>', 'Same as --project')
  .option('--json', 'Output as JSON (alias for -o json)')
  .addHelpText('after', `
Needs a key with the mcp:write scope (or an account key that reaches the app),
or a local worker key (worker:run).
At most 30 reports an hour per app.

Examples:
  npx mushi-mushi reports file --title "Checkout adds tax twice" --description "Cart of 2 items shows tax x2 on /checkout"
  npx mushi-mushi reports file --title "Bump sharp to 0.34" --description "..." --severity low --component build --project <uuid>`)
  .action(async (opts: FileReportFlags & { project?: string; projectId?: string; json?: boolean }) => {
    const body = buildFileReportBody(opts)
    const config = requireConfig()
    const projectId = resolveProjectId(opts.project ?? opts.projectId, config.projectId)
    const result = await apiCall<FiledReport>(`/v1/admin/projects/${projectId}/reports`, config, {
      method: 'POST',
      body: JSON.stringify(body),
    })
    if (!result.ok) die(result)
    printResult(result.data, {
      json: opts.json,
      render(d) {
        printLine(`✓ Filed report ${d.reportId}`)
        printLine(`  ${oneLine(d.title, 200)}`)
        printLine(`  Triage runs now; see it with: npx mushi-mushi reports show ${d.reportId}`)
        if (d.queued) printLine(`  Queued at the end of lane ${d.queued.laneId}.`)
      },
    })
  })

}
