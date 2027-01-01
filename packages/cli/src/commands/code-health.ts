/**
 * FILE: packages/cli/src/commands/code-health.ts
 * PURPOSE: `mushi code-health show|stats` — console parity for the Code
 *          Health page: oversized files from the latest `code_health` run and
 *          the bundle / file-size trend (GET /v1/admin/code-health,
 *          GET /v1/admin/code-health/stats). Data arrives from your CI through
 *          POST /v1/ingest/metrics.
 *          `mushi code-health find` looks at the clone it runs in (ADR 0161): unused and copied code, as
 *          names, places and sizes. It needs no account and sends nothing, unless `--send` gives the list
 *          to the app, where the next upkeep job is chosen from it.
 */

import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Command } from 'commander'
import { apiCall, die, fmtDate, outputIsJson, requireConfig } from '../cli-shared.js'
import { oneLine, resolveProjectId } from '../command-helpers.js'
import { MushiCliError } from '../errors.js'
import { printErrLine, printLine } from '../print.js'
import { findItems, hostPlace, INSIDE_FIND, type FindResult } from '../upkeep/find.js'
import { parseConfig, parseFound, totals, UPKEEP_CONFIG_PATH, type FoundItem } from '../upkeep/job.js'
import { findBacklog } from '../upkeep/repo.js'
import { UPKEEP_LIMITS } from '../upkeep/shared/upkeep.js'
import { sendList } from '../upkeep/server.js'
import { emptyDir, repoEnvOff } from '../worker/sandbox.js'
import { git } from './work.js'

interface CodeHealthData {
  godFiles: Array<{ id: string; rule_id: string; severity: 'error' | 'warn' | 'info'; file_path: string | null; line: number | null; message: string }>
  latestRunAt: string | null
  latestRunStatus: string | null
  summary: { error_count: number; warn_count: number; max_loc: number | null; latest_bundle_kb: number | null }
}

interface CodeHealthStats {
  hasAnyProject: boolean
  projectName: string | null
  errorCount: number
  warnCount: number
  godFileCount: number
  hasRun: boolean
  latestRunAt: string | null
  topPriorityLabel: string | null
}

function renderCodeHealth(data: CodeHealthData): string[] {
  if (!data.latestRunAt) {
    return [
      'No code-health run yet. Post one from CI:',
      '  POST /v1/ingest/metrics with metrics[] (bundle.*, code_health.*) and findings[]',
    ]
  }
  const s = data.summary
  const lines = [
    `Latest run ${fmtDate(data.latestRunAt)} (${data.latestRunStatus ?? 'unknown'}): ${s.error_count} error(s), ${s.warn_count} warning(s)` +
      `${s.max_loc != null ? ` · largest file ${s.max_loc} lines` : ''}${s.latest_bundle_kb != null ? ` · bundle ${s.latest_bundle_kb} KB gzip` : ''}`,
  ]
  for (const f of data.godFiles) {
    const where = f.file_path ? `${f.file_path}${f.line ? `:${f.line}` : ''}` : '(no file)'
    lines.push(`  ${f.severity.toUpperCase().padEnd(5)} ${where}`)
    lines.push(`        ${oneLine(f.message, 110)}  [${f.id}]`)
  }
  if (data.godFiles.length > 0) lines.push('Explain one: npx mushi-mushi audit explain <finding id>')
  return lines
}

const SHOWN = 20

function textAt(file: string): string {
  try {
    return readFileSync(file, 'utf8')
  } catch {
    throw new MushiCliError('E_FILE_NOT_FOUND', `${file} could not be read.`)
  }
}

async function findHere(passEnv: readonly string[]): Promise<FindResult> {
  const top = await git(process.cwd(), ['rev-parse', '--show-toplevel'])
  const settings = join(top, UPKEEP_CONFIG_PATH)
  const config = existsSync(settings) ? parseConfig(textAt(settings)) : null
  const r = await findItems(hostPlace(top, repoEnvOff(process.env, emptyDir(), [...passEnv, INSIDE_FIND])), config, printErrLine)
  // Inside the project's own command the list is about code: that command is run again after a change.
  if (!config?.backlog || process.env[INSIDE_FIND] || (!r.ok && !r.noTool)) return r
  if (!UPKEEP_LIMITS.backlog.offered) {
    printErrLine(`  Upkeep does not close backlog rows yet, so ${config.backlog} was not read.`)
    return r
  }
  printErrLine(`  list: open rows in ${config.backlog}`)
  const rows = await findBacklog(top, config.backlog)
  const code = r.ok ? r : { found: [], missing: [r.detail] }
  return { ok: true, found: [...code.found, ...rows.found], missing: [...code.missing, ...rows.missing] }
}

function foundInFile(file: string): FindResult {
  const found = parseFound(textAt(file))
  if (!found) throw new MushiCliError('E_INVALID_INPUT', `${file} is not a list of the form {"items": [{"kind": "unused", "names": ["old"], "files": ["src/a.ts"], "size": 3}]}.`, 'The kinds are unused, copied and large_file.')
  return { ok: true, found, missing: [] }
}

function renderFound(found: readonly FoundItem[], complete: boolean): string[] {
  const t = totals(found)
  const lines = [`Unused names and files: ${t.unused}. Copied code: ${t.copied}. Large files: ${t.large_file}.${t.backlog ? ` Backlog rows that may be done: ${t.backlog}.` : ''}${complete ? '' : ' Not everything was looked for, see above.'}`]
  const inFile = found.filter((f) => f.usedInFile).length
  if (inFile > 0) lines.push(`${inFile} of the unused names are used in their own file, so only their export is unused.`)
  const person = found.filter((f) => f.forPerson && !f.usedInFile).length
  if (person > 0) lines.push(`${person} ${person === 1 ? 'is' : 'are'} for a person: the file imports or exports something named after money, sign-in or deleting, or it is on your own "neverTouch" list.`)
  for (const f of found.filter((x) => !x.usedInFile).sort((a, b) => b.size - a.size).slice(0, SHOWN)) {
    const what = f.kind === 'backlog' ? `backlog row${f.names[0] ? ` ${f.names[0]}` : ''}` : f.kind === 'large_file' ? 'large file' : f.kind === 'copied' ? 'copied' : f.wholeFile ? 'unused file' : `unused ${f.names.join(', ')}`
    lines.push(`  ${oneLine(`${what}, ${f.size} line${f.size === 1 ? '' : 's'}: ${f.files.join(', ')}${f.line && f.files.length === 1 ? `:${f.line}` : ''}${f.forPerson ? `, for a person: ${f.forPerson.name}` : ''}`, 200)}`)
  }
  if (found.length - inFile > SHOWN) lines.push(`The ${SHOWN} largest of ${found.length - inFile}. The whole list: --json`)
  return lines
}

export function registerCodeHealthCommands(program: Command): void {
  const codeHealth = program
    .command('code-health')
    .description('Oversized files and bundle size from your CI (App weight page), and unused or copied code in this clone')

  codeHealth
    .command('find')
    .description('List unused code (Knip) and copied code (jscpd) in this clone, with the tools it already has; sends nothing without --send')
    .option('--from <file>', 'Read the list from a file that another tool wrote instead')
    .option('--pass-env <names...>', 'Environment variables the tools need; no others with a key reach them')
    .option('--send', 'Give the list to your app, for upkeep: names, places and sizes, never code')
    .option('--project-id <id>', 'Project ID for --send (defaults to the configured project)')
    .option('--json', 'The whole list as {"items": […]}')
    .action(async (opts: { from?: string; passEnv?: string[]; send?: boolean; projectId?: string; json?: boolean }) => {
      const r = opts.from ? foundInFile(opts.from) : await findHere(opts.passEnv ?? [])
      if (!r.ok) throw new MushiCliError('E_INVALID_INPUT', `There is no list. ${r.detail}`)
      for (const m of r.missing) printErrLine(m)
      if (opts.send) {
        const { stored, left } = await sendList(r, { commit: await git(process.cwd(), ['rev-parse', 'HEAD']), listedOnly: opts.from !== undefined, projectId: opts.projectId })
        printErrLine(`Sent: ${stored} ${stored === 1 ? 'entry' : 'entries'}.${left > 0 ? ` The ${left} smallest were left out.` : ''}`)
      }
      if (outputIsJson(opts.json)) {
        console.log(JSON.stringify({ items: r.found }))
        return
      }
      for (const line of renderFound(r.found, r.missing.length === 0)) printLine(line)
      if (opts.from) printLine('From a file: for you to read. A job needs a "find" command that can be run again after the change.')
    })

  codeHealth
    .command('show')
    .description('Findings from the latest code-health run and the size summary')
    .option('--project-id <id>', 'Project ID (defaults to the configured project)')
    .option('--days <n>', 'Trend window in days (1-365)', '30')
    .option('--json', 'Machine-readable JSON output (includes the trend series)')
    .action(async (opts: { projectId?: string; days: string; json?: boolean }) => {
      const config = requireConfig()
      const projectId = resolveProjectId(opts.projectId, config.projectId)
      const qs = new URLSearchParams({ project_id: projectId, days: opts.days })
      const result = await apiCall<CodeHealthData>(`/v1/admin/code-health?${qs}`, config)
      if (!result.ok) die(result)
      if (outputIsJson(opts.json)) {
        console.log(JSON.stringify(result.data, null, 2))
        return
      }
      for (const line of renderCodeHealth(result.data)) printLine(line)
    })

  codeHealth
    .command('stats')
    .description('Counts only: errors, warnings and oversized files')
    .option('--project-id <id>', 'Project ID (defaults to the configured project)')
    .option('--json', 'Machine-readable JSON output')
    .action(async (opts: { projectId?: string; json?: boolean }) => {
      const config = requireConfig()
      const projectId = resolveProjectId(opts.projectId, config.projectId)
      const result = await apiCall<CodeHealthStats>(
        `/v1/admin/code-health/stats?${new URLSearchParams({ project_id: projectId })}`,
        config,
      )
      if (!result.ok) die(result)
      const d = result.data
      if (outputIsJson(opts.json)) {
        console.log(JSON.stringify(d, null, 2))
        return
      }
      if (!d.hasRun) {
        printLine('No code-health run yet.')
        return
      }
      printLine(`${d.projectName ?? projectId}: ${d.errorCount} error(s), ${d.warnCount} warning(s), ${d.godFileCount} oversized file(s) · last run ${fmtDate(d.latestRunAt)}`)
      if (d.topPriorityLabel) printLine(`Next: ${d.topPriorityLabel}`)
    })
}
