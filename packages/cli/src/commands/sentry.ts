/**
 * FILE: packages/cli/src/commands/sentry.ts
 * PURPOSE: `mushi sentry import` — pull existing Sentry issues into the report
 *          queue (POST /v1/admin/projects/:id/sentry/import). The webhook only
 *          sees new issues; this brings in the ones already open. Re-running
 *          is safe: an issue already imported links to its report.
 *          `mushi sentry policy`: which Sentry issues are filed as bugs, and
 *          what happens in Sentry when an agent opens no pull request
 *          (GET/PUT /v1/admin/projects/:id/sentry/policy, ADR 0076).
 */

import { Option, type Command } from 'commander'
import { apiCall, die, outputIsJson, requireConfig } from '../cli-shared.js'
import { resolveProjectId } from '../command-helpers.js'
import { MushiCliError } from '../errors.js'
import { printLine } from '../print.js'

/** The import reads up to ten issues and their latest events from Sentry. */
const IMPORT_TIMEOUT_MS = 90_000

interface SentryImportData {
  items: Array<{ input: string; issueId: string | null; shortId: string | null; outcome: string; reportId: string | null; error?: string }>
  created: string[]
  linked: string[]
  failed: number
  indexing: { queued: boolean; paths: number }
  sentryProject: string | null
  sentryProjects: string[]
  nextCursor: string | null
}

interface SentryImportFlags {
  query?: string
  limit?: string
  sinceDays?: string
  cursor?: string
  sentryProject?: string
}

/** Build the request body, validating the same bounds the server enforces. */
function buildSentryImportBody(issueIds: string[], flags: SentryImportFlags): Record<string, unknown> {
  const body: Record<string, unknown> = {}
  if (issueIds.length > 0) {
    if (issueIds.length > 10) throw new MushiCliError('E_INVALID_INPUT', 'Import at most 10 issue ids at a time.')
    if (flags.query || flags.cursor || flags.sinceDays || flags.sentryProject) {
      throw new MushiCliError('E_INVALID_INPUT', 'Pass issue ids or a search (--query / --since-days / --cursor / --sentry-project), not both.')
    }
    body['issueIds'] = issueIds
  }
  if (flags.query) body['query'] = flags.query
  if (flags.limit !== undefined) {
    const n = Number(flags.limit)
    if (!Number.isInteger(n) || n < 1 || n > 10) throw new MushiCliError('E_INVALID_INPUT', '--limit must be 1 to 10')
    body['limit'] = n
  }
  if (flags.sinceDays !== undefined) {
    const n = Number(flags.sinceDays)
    if (!Number.isInteger(n) || n < 1 || n > 90) throw new MushiCliError('E_INVALID_INPUT', '--since-days must be 1 to 90')
    body['sinceDays'] = n
  }
  if (flags.cursor) body['cursor'] = flags.cursor
  if (flags.sentryProject) body['sentryProject'] = flags.sentryProject
  return body
}

/** The same search, one page on: a cursor only makes sense with the flags that produced it. */
function nextPageCommand(flags: SentryImportFlags, cursor: string): string {
  const parts = ['npx mushi-mushi sentry import']
  if (flags.query) parts.push(`--query ${JSON.stringify(flags.query)}`)
  if (flags.sinceDays) parts.push(`--since-days ${flags.sinceDays}`)
  if (flags.limit) parts.push(`--limit ${flags.limit}`)
  if (flags.sentryProject) parts.push(`--sentry-project ${flags.sentryProject}`)
  parts.push(`--cursor ${cursor}`)
  return parts.join(' ')
}

function renderSentryImport(data: SentryImportData, flags: SentryImportFlags = {}): string[] {
  const lines = [`Sentry project: ${data.sentryProject ?? data.sentryProjects.join(', ')}`]
  if (data.items.length === 0) lines.push('  No matching issues.')
  for (const i of data.items) {
    const label = i.shortId ?? i.issueId ?? i.input
    const tail = i.reportId ? ` → report ${i.reportId}` : i.error ? ` — ${i.error}` : ''
    lines.push(`  ${i.outcome.toUpperCase().padEnd(10)} ${label}${tail}`)
  }
  lines.push(`New reports: ${data.created.length} · linked to existing: ${data.linked.length} · failed: ${data.failed}`)
  if (data.indexing.queued && data.indexing.paths > 0) lines.push(`Indexing ${data.indexing.paths} file(s) from the stack traces so the fix context can reach them.`)
  if (data.nextCursor) lines.push(`More issues: ${nextPageCommand(flags, data.nextCursor)}`)
  return lines
}

interface SentryPolicyData {
  policy: {
    verdictComments: boolean
    archiveNotActionable: boolean
    assignee: string | null
    webVitalsAsSignals: boolean
    titlePatterns: string[]
    minLevel: string | null
    minEvents: number | null
    minUsers: number | null
    environments: string[]
  }
  filtered?: Array<{ reason: string; count: number }>
  days?: number
}

/** Settings `--clear` can take back, by the name of their option. */
const CLEARABLE = { title: 'titlePatterns', 'min-level': 'minLevel', 'min-events': 'minEvents', 'min-users': 'minUsers', environment: 'environments', assignee: 'assignee' } as const

interface SentryPolicyFlags {
  webVitals?: boolean
  title?: string[]
  minLevel?: string
  minEvents?: string
  minUsers?: string
  environment?: string[]
  comment?: boolean
  archive?: boolean
  assignee?: string
  clear?: Array<keyof typeof CLEARABLE>
}

/** Only what was named: the server keeps every other setting, and checks the values. */
function buildSentryPolicyPatch(flags: SentryPolicyFlags): Record<string, unknown> {
  const patch: Record<string, unknown> = {
    ...(flags.webVitals === undefined ? {} : { webVitalsAsSignals: flags.webVitals }),
    ...(flags.title ? { titlePatterns: flags.title } : {}),
    ...(flags.minLevel === undefined ? {} : { minLevel: flags.minLevel }),
    ...(flags.minEvents === undefined ? {} : { minEvents: flags.minEvents }),
    ...(flags.minUsers === undefined ? {} : { minUsers: flags.minUsers }),
    ...(flags.environment ? { environments: flags.environment } : {}),
    ...(flags.comment === undefined ? {} : { verdictComments: flags.comment }),
    ...(flags.archive === undefined ? {} : { archiveNotActionable: flags.archive }),
    ...(flags.assignee === undefined ? {} : { assignee: flags.assignee }),
  }
  for (const name of flags.clear ?? []) {
    if (CLEARABLE[name] in patch) throw new MushiCliError('E_INVALID_INPUT', `--clear ${name} and --${name} say two different things. Use one of them.`)
    patch[CLEARABLE[name]] = null
  }
  return patch
}

function renderSentryPolicy({ policy: p, filtered, days }: SentryPolicyData): string[] {
  const yes = (on: boolean) => (on ? 'yes' : 'no')
  const lines = [
    'Which Sentry issues become bugs',
    `  Lowest level:                  ${p.minLevel ?? 'any'}`,
    `  Events before it is a bug:     ${p.minEvents ?? 'any'}`,
    `  Users before it is a bug:      ${p.minUsers ?? 'any'}`,
    `  Environments:                  ${p.environments.join(', ') || 'all'}`,
    `  Slow pages filed as signals:   ${yes(p.webVitalsAsSignals)}`,
    `  Titles filed as signals:       ${p.titlePatterns.join(', ') || 'none'}`,
    'When an agent opens no pull request',
    `  Say why on the Sentry issue:   ${yes(p.verdictComments)}`,
    `  Archive it when nothing in the code explains it: ${yes(p.archiveNotActionable)}`,
    `  Assign what needs a person to: ${p.assignee ?? 'nobody'}`,
  ]
  if (filtered?.length) lines.push(`Not filed as an ordinary bug in the last ${days ?? 30} days`, ...filtered.map((r) => `  ${String(r.count).padStart(5)}  ${r.reason.replace(/_/g, ' ')}`))
  return lines
}

export function registerSentryCommands(program: Command): void {
  const sentry = program.command('sentry').description('Sentry issues in your Mushi queue')

  sentry
    .command('import [issueIds...]')
    .description('Import open Sentry issues as reports (by id, by search, or the newest unresolved)')
    .option('--query <q>', 'Sentry search, e.g. "is:unresolved level:error"')
    .option('--limit <n>', 'Issues per page, 1-10')
    .option('--since-days <n>', 'Only issues seen in the last N days (1-90)')
    .option('--cursor <cursor>', 'Next page, from the previous import')
    .option('--sentry-project <slug>', 'Which connected Sentry project (default: the primary)')
    .option('--project-id <id>', 'Mushi project ID (defaults to the configured project)')
    .option('--json', 'Machine-readable JSON output')
    .addHelpText('after', `
Needs the Sentry org slug, project slug and an auth token with event:read and
project:read (console: Integrations → Sentry). With no ids and no --query it
imports the newest unresolved issues.

Examples:
  npx mushi-mushi sentry import
  npx mushi-mushi sentry import PROJ-1A2 PROJ-1A3
  npx mushi-mushi sentry import --query "is:unresolved level:error" --since-days 7`)
    .action(async (issueIds: string[], opts: SentryImportFlags & { projectId?: string; json?: boolean }) => {
      const body = buildSentryImportBody(issueIds, opts)
      const config = requireConfig()
      const projectId = resolveProjectId(opts.projectId, config.projectId)
      const result = await apiCall<SentryImportData>(
        `/v1/admin/projects/${projectId}/sentry/import`,
        config,
        { method: 'POST', body: JSON.stringify(body) },
        { timeoutMs: IMPORT_TIMEOUT_MS },
      )
      if (!result.ok) die(result)
      if (outputIsJson(opts.json)) {
        console.log(JSON.stringify(result.data, null, 2))
        return
      }
      for (const line of renderSentryImport(result.data, opts)) printLine(line)
      if (result.data.failed > 0) process.exitCode = 1
    })

  sentry
    .command('policy')
    .description('Which Sentry issues become bugs, and what happens in Sentry when an agent opens no pull request')
    .option('--web-vitals', 'File slow-page issues (INP, LCP, CLS) as signals')
    .option('--no-web-vitals', 'File them as bugs')
    .option('--title <text...>', 'File issues whose title contains one of these as signals')
    .option('--min-level <level>', 'Lowest level to file: debug, info, warning, error or fatal')
    .option('--min-events <n>', 'Events before an issue is a bug')
    .option('--min-users <n>', 'Users before an issue is a bug')
    .option('--environment <name...>', 'File only issues from these environments')
    .option('--comment', 'Say on the Sentry issue why no pull request was opened')
    .option('--no-comment', 'Say nothing there')
    .option('--archive', 'Archive the Sentry issue when nothing in the code explains it')
    .option('--no-archive', 'Leave it open')
    .option('--assignee <who>', 'Assign issues that need a person: user:<id>, team:<id>, a username or an email')
    .addOption(new Option('--clear <setting...>', 'Take a setting back').choices(Object.keys(CLEARABLE)))
    .option('--project-id <id>', 'Mushi project ID (defaults to the configured project)')
    .option('--json', 'Machine-readable JSON output')
    .addHelpText('after', `
With no setting named it shows the policy and what was not filed as a bug in
the last 30 days. A setting you do not name stays as it is.

Examples:
  npx mushi-mushi sentry policy
  npx mushi-mushi sentry policy --min-level error --min-events 5
  npx mushi-mushi sentry policy --environment production --no-archive
  npx mushi-mushi sentry policy --clear min-events environment`)
    .action(async (opts: SentryPolicyFlags & { projectId?: string; json?: boolean }) => {
      const patch = buildSentryPolicyPatch(opts)
      const config = requireConfig()
      const path = `/v1/admin/projects/${resolveProjectId(opts.projectId, config.projectId)}/sentry/policy`
      const change = Object.keys(patch).length > 0
      const result = await apiCall<SentryPolicyData>(path, config, change ? { method: 'PUT', body: JSON.stringify(patch) } : {})
      if (!result.ok) die(result)
      if (outputIsJson(opts.json)) {
        console.log(JSON.stringify(result.data, null, 2))
        return
      }
      if (change) printLine('Saved.')
      for (const line of renderSentryPolicy(result.data)) printLine(line)
    })
}
