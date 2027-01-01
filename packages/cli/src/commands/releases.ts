/**
 * FILE: packages/cli/src/commands/releases.ts
 * PURPOSE: `mushi releases …` — console parity for the Releases page and the
 *          team release calendar:
 *            list | stats | show | draft | edit | delete | publish  → /v1/admin/releases*
 *            auto-release                                          → /v1/admin/releases/auto-release
 *            deploys                                               → /v1/admin/releases/deploys
 *            calendar                                              → /v1/admin/orgs/:orgId/releases
 *          `publish` messages every credited reporter, and `delete` removes a
 *          draft, so both need --yes.
 */

import type { Command } from 'commander'
import { readFileSync } from 'node:fs'
import type { ApiOk } from '../cli-shared.js'
import { apiCall, die, fmtDate, outputIsJson, pad, requireConfig, requireUuid } from '../cli-shared.js'
import { dieOrgError, oneLine, orgSegment, requireYes, resolveProjectId } from '../command-helpers.js'
import { MushiCliError } from '../errors.js'
import { printLine } from '../print.js'

/** release-builder reads merged fixes and writes notes; give it longer than the 15 s default. */
const DRAFT_TIMEOUT_MS = 120_000
/** Publishing messages each credited reporter before it answers. */
const PUBLISH_TIMEOUT_MS = 60_000

interface ReleaseRow {
  id: string
  project_id: string
  version: string
  title: string | null
  status: 'draft' | 'published'
  published_at: string | null
  credited_reporter_ids: string[] | null
  fixed_report_ids: string[] | null
  fulfilled_ticket_ids: string[] | null
  created_at: string
  body_md?: string | null
  credits?: Array<{ id: string; display_name_at_time: string | null; contribution_type: string; notified_at: string | null }>
}

/** POST /v1/admin/releases/draft answers release-builder's payload. */
interface ReleaseDraftData {
  release: ReleaseRow
  creditCount: number
  reportCount: number
}

interface ReleaseDelivery {
  reports_listed: number
  reports_resolved: number
  reporters_notified: number
  reporters_held: number
  reporters_failed: number
  credits_stamped?: number
  credits_pending?: number
}

/** GET /v1/admin/releases/auto-release: one automatic draft at a time blocks every later one. */
interface AutoReleaseDraft {
  id: string
  version: string
  createdAt: string
  autoSource: string
  stale: boolean
}

interface ReleaseCalendarData {
  rows: Array<{
    projectId: string
    name: string
    stage: string
    mergedNotBuilt: number
    builtNotSubmitted: number | null
    otaPending: number
    live: { version: string; rolloutPct: number | null } | null
  }>
  batchSuggestion: { otaNow: string[]; nextStoreBatch: string[]; ciMinutesNow: number; ciMinutesBatched: number; note: string } | null
  note?: string
}

function renderReleaseList(rows: ReleaseRow[], total: number): string[] {
  if (rows.length === 0) return ['No releases yet. Draft one with: npx mushi-mushi releases draft 1.2.0']
  const lines = [`${pad('VERSION', 12)}${pad('STATUS', 11)}${pad('FIXES', 7)}${pad('CREATED', 18)}ID`]
  for (const r of rows) {
    lines.push(`${pad(r.version, 12)}${pad(r.status, 11)}${pad(String(r.fixed_report_ids?.length ?? 0), 7)}${pad(fmtDate(r.created_at), 18)}${r.id}`)
  }
  if (total > rows.length) lines.push(`… ${total - rows.length} more (use --limit / --offset)`)
  return lines
}

function renderPublish(release: ReleaseRow, delivery: ReleaseDelivery | undefined, ticketsFulfilled: number | undefined): string[] {
  const lines = [`Published ${release.version}.`]
  if (delivery) {
    lines.push(`  Reports resolved: ${delivery.reports_resolved} of ${delivery.reports_listed}`)
    lines.push(`  Reporters messaged: ${delivery.reporters_notified}, held for review: ${delivery.reporters_held}, failed: ${delivery.reporters_failed}`)
    if (delivery.reporters_held > 0) lines.push('  Held messages wait in the outbox: npx mushi-mushi outbox list')
  }
  if (ticketsFulfilled) lines.push(`  Support tickets marked shipped: ${ticketsFulfilled}`)
  return lines
}

/** GET /v1/admin/releases/deploys (server _shared/deploy-timeline.ts). */
interface DeployFix {
  reportId: string
  title: string
  state: 'live' | 'confirmed' | 'merged'
  prNumber: number | null
}

interface DeployTimelineData {
  live: { at: string; commit: string | null; version: string | null } | null
  seenInApp: { version: string; at: string } | null
  deploys: Array<{ commit: string; at: string; ok: boolean; version: string | null; workflow: string | null; runUrl: string | null; prNumber: number | null; fixes: DeployFix[]; moreFixes: number }>
  moreDeploys: number
  notLiveYet: DeployFix[]
  windowDays: number
  unread?: string[]
}

const FIX_WORD: Record<DeployFix['state'], string> = { live: 'Live', confirmed: 'Confirmed', merged: 'Merged' }

function fixLine(f: DeployFix): string {
  return `    ${pad(FIX_WORD[f.state], 10)}${oneLine(f.title, 70)}${f.prNumber ? ` (#${f.prNumber})` : ''}  report ${f.reportId}`
}

/** What is live, what is merged but not live, then each deploy with the fixes it carried. */
function renderDeploys(d: DeployTimelineData, limit: number): string[] {
  const lines: string[] = []
  const live = d.live ? (d.live.version ?? d.live.commit?.slice(0, 7) ?? 'a deploy') : null
  lines.push(live && d.live ? `Live: ${live}, deployed ${fmtDate(d.live.at)}` : 'No deploy seen yet.')
  if (d.seenInApp && d.seenInApp.version !== d.live?.version) lines.push(`Seen in a bug report: ${d.seenInApp.version} (${fmtDate(d.seenInApp.at)})`)
  if (d.notLiveYet.length > 0) {
    lines.push('', `Merged, not live yet (${d.notLiveYet.length}):`)
    for (const f of d.notLiveYet) lines.push(fixLine(f))
  }
  lines.push('', `Deploys, last ${d.windowDays} days:`)
  if (d.deploys.length === 0) lines.push('  None. Mushi Mushi reads GitHub deployments and deploy workflow runs on your main branch.')
  for (const r of d.deploys.slice(0, limit)) {
    const what = r.version ?? r.commit.slice(0, 7)
    const pr = r.prNumber ? ` PR #${r.prNumber}` : ''
    const status = r.ok ? 'OK       ' : 'FAILED   '
    const extra = r.ok ? `${r.fixes.length + r.moreFixes} fix(es)` : (r.runUrl ?? 'deploy run failed')
    lines.push(`  ${status}${pad(fmtDate(r.at), 18)}${pad(what + pr, 22)}${extra}`)
    for (const f of r.fixes) lines.push(fixLine(f))
    if (r.moreFixes > 0) lines.push(`    … ${r.moreFixes} more fix(es)`)
  }
  const older = d.deploys.length - Math.min(limit, d.deploys.length) + d.moreDeploys
  if (older > 0) lines.push(`  … ${older} older deploy(s) (use --limit)`)
  if (d.unread && d.unread.length > 0) lines.push(`Could not read: ${d.unread.join(', ')}.`)
  return lines
}

function renderCalendar(data: ReleaseCalendarData): string[] {
  if (data.rows.length === 0) return ['No apps in this team yet.']
  const lines: string[] = []
  for (const r of data.rows) {
    const live = r.live ? `live ${r.live.version}${r.live.rolloutPct != null && r.live.rolloutPct < 100 ? ` at ${r.live.rolloutPct}%` : ''}` : 'not live yet'
    lines.push(`  ${pad(r.stage, 18)} ${pad(oneLine(r.name, 28), 29)} ${live} · ${r.mergedNotBuilt} native change(s) to build · ${r.otaPending} OTA fix(es)`)
  }
  if (data.batchSuggestion) lines.push(data.batchSuggestion.note)
  if (data.note) lines.push(data.note)
  return lines
}

function readBody(path: string | undefined): string | undefined {
  if (!path) return undefined
  try {
    return readFileSync(path, 'utf8')
  } catch (err) {
    throw new MushiCliError('E_FILE_NOT_FOUND', `Could not read ${path}`, 'pass a Markdown file you can read', err)
  }
}

export function registerReleasesCommands(program: Command): void {
  const releases = program
    .command('releases')
    .description('Release notes that credit your reporters and tell them the fix shipped')

  releases
    .command('list')
    .description('Drafts and published releases, newest first')
    .option('--status <status>', 'draft | published')
    .option('--project-id <id>', 'Only this project')
    .option('--limit <n>', 'How many (max 100)', '20')
    .option('--offset <n>', 'Skip this many', '0')
    .option('--json', 'Machine-readable JSON output')
    .action(async (opts: { status?: string; projectId?: string; limit: string; offset: string; json?: boolean }) => {
      if (opts.status && opts.status !== 'draft' && opts.status !== 'published') {
        throw new MushiCliError('E_INVALID_INPUT', '--status must be draft or published')
      }
      const config = requireConfig()
      const qs = new URLSearchParams({ limit: opts.limit, offset: opts.offset })
      if (opts.status) qs.set('status', opts.status)
      if (opts.projectId) qs.set('project_id', requireUuid(opts.projectId, 'project id'))
      const result = await apiCall<ReleaseRow[]>(`/v1/admin/releases?${qs}`, config)
      if (!result.ok) die(result)
      const total = Number((result.meta as { total?: number } | undefined)?.total ?? result.data.length)
      if (outputIsJson(opts.json)) {
        console.log(JSON.stringify({ releases: result.data, total }, null, 2))
        return
      }
      for (const line of renderReleaseList(result.data, total)) printLine(line)
    })

  releases
    .command('stats')
    .description('Drafts, published releases, credited reporters and what to do next')
    .option('--json', 'Machine-readable JSON output')
    .action(async (opts: { json?: boolean }) => {
      const config = requireConfig()
      const result = await apiCall<Record<string, unknown>>('/v1/admin/releases/stats', config)
      if (!result.ok) die(result)
      const d = result.data
      if (outputIsJson(opts.json)) {
        console.log(JSON.stringify(d, null, 2))
        return
      }
      printLine(`Releases: ${String(d['draftCount'] ?? 0)} draft, ${String(d['publishedCount'] ?? 0)} published · fixes linked ${String(d['totalFixesLinked'] ?? 0)} · reporters credited ${String(d['totalCredits'] ?? 0)} (${String(d['creditsPending'] ?? 0)} not told yet)`)
      if (typeof d['topPriorityLabel'] === 'string') printLine(`Next: ${d['topPriorityLabel']}`)
    })

  releases
    .command('show <releaseId>')
    .description('One release with its notes and credited reporters')
    .option('--json', 'Machine-readable JSON output')
    .action(async (releaseId: string, opts: { json?: boolean }) => {
      const id = requireUuid(releaseId, 'release id')
      const config = requireConfig()
      const result = await apiCall<ReleaseRow>(`/v1/admin/releases/${id}`, config)
      if (!result.ok) die(result)
      const r = result.data
      if (outputIsJson(opts.json)) {
        console.log(JSON.stringify(r, null, 2))
        return
      }
      printLine(`${r.version} — ${oneLine(r.title ?? '(untitled)', 80)} [${r.status}${r.published_at ? ` ${fmtDate(r.published_at)}` : ''}]`)
      printLine(`Fixed reports: ${r.fixed_report_ids?.length ?? 0} · credited reporters: ${r.credits?.length ?? 0}`)
      if (r.body_md) printLine(`\n${r.body_md}`)
    })

  // The version is positional: a `--version` flag would collide with the
  // root program's `mushi --version`.
  releases
    .command('draft <version>')
    .description('Draft notes from the fixes merged in a window (nothing is sent)')
    .option('--title <title>', 'Release title')
    .option('--since <iso>', 'Window start (ISO date); default: since the last release')
    .option('--until <iso>', 'Window end (ISO date); default: now')
    .option('--project-id <id>', 'Project ID (defaults to the configured project)')
    .option('--json', 'Machine-readable JSON output')
    .action(async (version: string, opts: { title?: string; since?: string; until?: string; projectId?: string; json?: boolean }) => {
      const config = requireConfig()
      const projectId = resolveProjectId(opts.projectId, config.projectId)
      const body: Record<string, string> = { project_id: projectId, version }
      if (opts.title) body['title'] = opts.title
      if (opts.since) body['window_start'] = opts.since
      if (opts.until) body['window_end'] = opts.until
      const result = await apiCall<ReleaseDraftData>('/v1/admin/releases/draft', config, { method: 'POST', body: JSON.stringify(body) }, { timeoutMs: DRAFT_TIMEOUT_MS })
      if (!result.ok) die(result)
      if (outputIsJson(opts.json)) {
        console.log(JSON.stringify(result.data, null, 2))
        return
      }
      const r = result.data.release
      printLine(`Drafted ${r.version} (${r.id}) from ${result.data.reportCount} fixed report(s), crediting ${result.data.creditCount} reporter(s).`)
      printLine(`Review it with \`npx mushi-mushi releases show ${r.id}\`, then: npx mushi-mushi releases publish ${r.id} --yes`)
    })

  releases
    .command('edit <releaseId>')
    .description('Change a draft: title, version or notes')
    .option('--title <title>', 'New title')
    .option('--set-version <version>', 'New version')
    .option('--body-file <path>', 'Replace the notes with this Markdown file')
    .option('--json', 'Machine-readable JSON output')
    .action(async (releaseId: string, opts: { title?: string; setVersion?: string; bodyFile?: string; json?: boolean }) => {
      const id = requireUuid(releaseId, 'release id')
      const patch: Record<string, string> = {}
      if (opts.title) patch['title'] = opts.title
      if (opts.setVersion) patch['version'] = opts.setVersion
      const bodyMd = readBody(opts.bodyFile)
      if (bodyMd !== undefined) patch['body_md'] = bodyMd
      if (Object.keys(patch).length === 0) {
        throw new MushiCliError('E_INVALID_INPUT', 'Nothing to change.', 'pass --title, --set-version or --body-file')
      }
      const config = requireConfig()
      const result = await apiCall<ReleaseRow>(`/v1/admin/releases/${id}`, config, { method: 'PATCH', body: JSON.stringify(patch) })
      if (!result.ok) die(result)
      if (outputIsJson(opts.json)) {
        console.log(JSON.stringify(result.data, null, 2))
        return
      }
      printLine(`Saved draft ${result.data.version}.`)
    })

  releases
    .command('delete <releaseId>')
    .description('Delete a draft (published releases cannot be deleted)')
    .option('--yes', 'Confirm the delete')
    .action(async (releaseId: string, opts: { yes?: boolean }) => {
      const id = requireUuid(releaseId, 'release id')
      requireYes(opts.yes, `This deletes draft release ${id}.`)
      const config = requireConfig()
      const result = await apiCall<unknown>(`/v1/admin/releases/${id}`, config, { method: 'DELETE' })
      if (!result.ok) die(result)
      printLine(`Deleted draft ${id}.`)
    })

  releases
    .command('publish <releaseId>')
    .description('Publish a draft: resolves its fixed reports and messages each credited reporter')
    .option('--yes', 'Confirm: reporters are messaged (or held for review)')
    .option('--json', 'Machine-readable JSON output')
    .action(async (releaseId: string, opts: { yes?: boolean; json?: boolean }) => {
      const id = requireUuid(releaseId, 'release id')
      requireYes(opts.yes, `Publishing ${id} tells every credited reporter their fix shipped.`)
      const config = requireConfig()
      const result = await apiCall<ReleaseRow>(`/v1/admin/releases/${id}/publish`, config, { method: 'POST', body: '{}' }, { timeoutMs: PUBLISH_TIMEOUT_MS })
      if (!result.ok) die(result)
      const extra = result as ApiOk<ReleaseRow> & { delivery?: ReleaseDelivery; notified?: number; tickets_fulfilled?: number }
      if (outputIsJson(opts.json)) {
        console.log(JSON.stringify({ release: extra.data, notified: extra.notified, tickets_fulfilled: extra.tickets_fulfilled, delivery: extra.delivery }, null, 2))
        return
      }
      for (const line of renderPublish(extra.data, extra.delivery, extra.tickets_fulfilled)) printLine(line)
    })

  releases
    .command('auto-release')
    .description('The automatic draft that blocks auto-release for a project, if any')
    .option('--project-id <id>', 'Project ID (defaults to the configured project)')
    .option('--json', 'Machine-readable JSON output')
    .action(async (opts: { projectId?: string; json?: boolean }) => {
      const config = requireConfig()
      const pid = resolveProjectId(opts.projectId, config.projectId)
      // The route reads the project from ?project_id= (an account-level key has no project of its own).
      const result = await apiCall<{ blockingDraft: AutoReleaseDraft | null }>(`/v1/admin/releases/auto-release?project_id=${pid}`, config)
      if (!result.ok) die(result)
      if (outputIsJson(opts.json)) {
        console.log(JSON.stringify(result.data, null, 2))
        return
      }
      const d = result.data.blockingDraft
      if (!d) {
        printLine('Nothing blocks auto-release: no automatic draft is waiting.')
        return
      }
      printLine(`Auto-release is blocked by draft ${d.version} (${d.id}), created ${fmtDate(d.createdAt)}${d.stale ? ', stale' : ''}.`)
      printLine(`Publish it (npx mushi-mushi releases publish ${d.id} --yes) or delete it (npx mushi-mushi releases delete ${d.id} --yes) to let the next build release.`)
    })

  releases
    .command('deploys')
    .description('What is live, fixes merged but not live yet, and each deploy with the fixes it carried')
    .option('--project-id <id>', 'Project ID (defaults to the configured project)')
    .option('--limit <n>', 'Deploys to print', '10')
    .option('--json', 'Machine-readable JSON output')
    .action(async (opts: { projectId?: string; limit: string; json?: boolean }) => {
      const config = requireConfig()
      const pid = resolveProjectId(opts.projectId, config.projectId)
      const result = await apiCall<DeployTimelineData | null>(`/v1/admin/releases/deploys?project_id=${pid}`, config)
      if (!result.ok) die(result)
      if (outputIsJson(opts.json)) {
        console.log(JSON.stringify(result.data, null, 2))
        return
      }
      if (!result.data) {
        printLine('No project selected.')
        return
      }
      const limit = Math.max(1, Number.parseInt(opts.limit, 10) || 10)
      for (const line of renderDeploys(result.data, limit)) printLine(line)
    })

  releases
    .command('calendar')
    .description('What is waiting to ship in each app, and one suggested batch (needs an account-level key)')
    .option('--org <id>', 'Organization UUID (default: your only organization)')
    .option('--json', 'Machine-readable JSON output')
    .action(async (opts: { org?: string; json?: boolean }) => {
      const config = requireConfig()
      const result = await apiCall<ReleaseCalendarData>(`/v1/admin/orgs/${orgSegment(opts.org)}/releases`, config)
      if (!result.ok) dieOrgError(result)
      if (outputIsJson(opts.json)) {
        console.log(JSON.stringify(result.data, null, 2))
        return
      }
      for (const line of renderCalendar(result.data)) printLine(line)
    })
}
