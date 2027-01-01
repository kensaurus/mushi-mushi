// ============================================================
// backend-drift-scanner — daily cron that snapshots host-app
// Supabase schemas and writes gate_findings on drift.
//
// Trigger: pg_cron daily at 03:05 UTC (migration 20260612030000).
// Auth:    requireServiceRoleAuth (internal only).
//
// For each mushi project that has:
//   • project_settings.supabase_project_ref set
//   • a `supabase` BYOK key in byok_keys
//
// The scanner:
//   1. Fetches the current schema via the read-only hosted Supabase MCP.
//   2. Computes a SHA-256 hash.
//   3. Compares to the previous backend_schema_snapshots row.
//   4. If the hash differs, stores the new snapshot and writes
//      gate_findings of gate type `schema_drift`. A table that belongs to
//      another app on the same database is that app's finding, not this
//      one's (_shared/shared-database.ts).
//   5. Updates gate_runs for the schema_drift gate.
// ============================================================

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { getServiceClient } from '../_shared/db.ts'
import { log } from '../_shared/logger.ts'
import { errorForLog } from '../_shared/log-error.ts'
import { reportError, withSentry } from '../_shared/sentry.ts'
import { requireServiceRoleAuth } from '../_shared/auth.ts'
import {
  diffSchemaShapes,
  listTables,
  hashSchema,
  onlyOptionalColumnsAdded,
  resolveSupabasePat,
  schemaShape,
  type TableInfo,
} from '../_shared/supabase-mcp-client.ts'
import { codeIndexUse, tablesOfOtherApps } from '../_shared/shared-database.ts'
import { schemaDriftRunStatus } from '../_shared/schema-drift-status.ts'

declare const Deno: {
  serve(handler: (req: Request) => Response | Promise<Response>): void
  env: { get(name: string): string | undefined }
}

const dlog = log.child('backend-drift-scanner')

/**
 * Why one project's scan failed. `timeout` and `remote` are the linked Supabase
 * project not answering; `internal` is Mushi's own database or code.
 */
type ScanFailure = 'timeout' | 'remote' | 'internal'

class RemoteReadError extends Error {
  readonly kind: 'timeout' | 'remote'
  constructor(message: string, kind: 'timeout' | 'remote') {
    super(message)
    this.name = 'RemoteReadError'
    this.kind = kind
  }
}

const isTimeout = (err: unknown): boolean => ['TimeoutError', 'AbortError'].includes((err as { name?: string } | null)?.name ?? '')

interface ProjectWithSettings {
  id: string
  name: string
  slug: string
  organization_id: string | null
  supabase_project_ref: string | null
}

type SchemaDiff = { added: string[]; removed: string[]; modified: string[] }

/**
 * The diff without the tables of the team's other apps on this database. Another app counts only
 * while its own daily read works (a recent snapshot), so no change goes untold. A check that
 * fails leaves the diff whole: this snapshot is saved already, so the next run would not see it.
 */
async function withoutOtherApps(db: SupabaseClient, project: ProjectWithSettings, linked: readonly ProjectWithSettings[], diff: SchemaDiff): Promise<{ diff: SchemaDiff; left: number }> {
  const candidates = linked.filter((p) => p.id !== project.id && p.supabase_project_ref === project.supabase_project_ref && p.organization_id !== null && p.organization_id === project.organization_id)
  const stale = await Promise.all(candidates.map((p) => snapshotIsStale(db, p.id).catch(() => true)))
  const others = candidates.filter((_, i) => !stale[i])
  if (others.length === 0) return { diff, left: 0 }
  const theirs = await tablesOfOtherApps([...diff.added, ...diff.removed, ...diff.modified], project, others, codeIndexUse(db))
  const mine = (names: string[]) => names.filter((n) => !theirs.has(n))
  return { diff: { added: mine(diff.added), removed: mine(diff.removed), modified: mine(diff.modified) }, left: theirs.size }
}

async function scanProject(
  db: SupabaseClient,
  project: ProjectWithSettings,
  linked: readonly ProjectWithSettings[],
): Promise<{ scanned: boolean; drifted: boolean; findings: number; notConfigured?: boolean }> {
  // Not configured is a state, not an error: the console shows the schema
  // element as not connected. Everything below that fails THROWS, so the run
  // counts it as an error instead of a quiet "scanned: false".
  const pat = await resolveSupabasePat(db, project.id)
  if (!pat || !project.supabase_project_ref) {
    dlog.info('skip project — no PAT or ref', { projectId: project.id })
    return { scanned: false, drifted: false, findings: 0, notConfigured: true }
  }

  const opts = { projectRef: project.supabase_project_ref, pat }
  let currTables: TableInfo[]

  try {
    currTables = await listTables(opts)
  } catch (err) {
    throw new RemoteReadError(`listTables failed for ${project.id}: ${String(err).slice(0, 300)}`, isTimeout(err) ? 'timeout' : 'remote')
  }

  // Hash the schema shape only: row counts change daily without a schema change.
  const currHash = await hashSchema(schemaShape(currTables))

  // Fetch the most recent snapshot for this project.
  const { data: prevSnap } = await db
    .from('backend_schema_snapshots')
    .select('id, schema_hash, schema_json')
    .eq('project_id', project.id)
    .order('captured_at', { ascending: false })
    .limit(1)
    .maybeSingle()

  // Store the new snapshot regardless of drift.
  let diffSummary: Record<string, unknown> | null = null
  let drifted = false

  if (prevSnap && prevSnap.schema_hash !== currHash) {
    // A hash from before the shape-only rule differs on row counts alone:
    // only a real added, removed or changed table is drift.
    const prevTables = (prevSnap.schema_json as TableInfo[] | null) ?? []
    const diff = diffSchemaShapes(prevTables, currTables)
    if (diff.added.length + diff.removed.length + diff.modified.length > 0) {
      drifted = true
      diffSummary = diff as Record<string, unknown>
      dlog.info('schema drift detected', { projectId: project.id, diff })
    }
  }

  const { error: snapErr } = await db.from('backend_schema_snapshots').insert({
    project_id: project.id,
    schema_json: currTables,
    schema_hash: currHash,
    diff_summary: diffSummary,
  })
  if (snapErr) throw new Error(`backend_schema_snapshots insert failed for ${project.id}: ${snapErr.message}`)

  // The snapshot keeps the whole diff; the findings are this app's own tables.
  const own = diffSummary ? await withoutOtherApps(db, project, linked, diffSummary as SchemaDiff) : null
  const ownChanges = own ? own.diff.added.length + own.diff.removed.length + own.diff.modified.length : 0
  const otherApps = own?.left ? { other_apps_tables: own.left } : {}

  if (!own || ownChanges === 0) {
    // A clean read is a result too: record it as a pass, so last day's
    // findings stop reading as the current state of the schema.
    if (prevSnap) {
      const now = new Date().toISOString()
      const { error: passErr } = await db.from('gate_runs').insert({
        project_id: project.id,
        gate: 'schema_drift',
        status: 'pass',
        triggered_by: 'backend-drift-scanner',
        summary: { added: 0, removed: 0, modified: 0, total_changes: 0, ...otherApps },
        findings_count: 0,
        started_at: now,
        completed_at: now,
      })
      if (passErr) throw new Error(`schema_drift pass run insert failed for ${project.id}: ${passErr.message}`)
    }
    return { scanned: true, drifted, findings: 0 }
  }

  // Create a gate_run for schema_drift.
  const { data: runData, error: runErr } = await db
    .from('gate_runs')
    .insert({
      project_id: project.id,
      gate: 'schema_drift',
      status: 'running',
      triggered_by: 'backend-drift-scanner',
    })
    .select('id')
    .single()

  if (runErr || !runData) {
    throw new Error(`schema_drift gate_runs insert failed for ${project.id}: ${runErr?.message ?? 'no row'}`)
  }
  const runId = runData.id as string

  const diff = own.diff
  let inserted = 0
  let errorFindings = 0
  const insertErrors: string[] = []

  // Removed tables are critical — data loss risk.
  for (const tableName of diff.removed ?? []) {
    const { error } = await db.from('gate_findings').insert({
      gate_run_id: runId,
      project_id: project.id,
      severity: 'error',
      rule_id: 'schema-drift-table-removed',
      message: `Table "${tableName}" was removed from the linked Supabase project. If any frontend code still references it, you will get runtime errors.`,
    })
    if (error) insertErrors.push(error.message)
    else {
      inserted++
      errorFindings++
    }
  }

  // Added tables are informational — but flag if no RLS.
  for (const tableName of diff.added ?? []) {
    const table = currTables.find((t) => t.name === tableName)
    if (table && !table.rls_enabled) {
      const { error } = await db.from('gate_findings').insert({
        gate_run_id: runId,
        project_id: project.id,
        severity: 'warn',
        rule_id: 'schema-drift-table-added-no-rls',
        message: `New table "${tableName}" was added without Row Level Security. Enable RLS to prevent unintentional data exposure.`,
      })
      if (error) insertErrors.push(error.message)
      else inserted++
    } else {
      const { error } = await db.from('gate_findings').insert({
        gate_run_id: runId,
        project_id: project.id,
        severity: 'info',
        rule_id: 'schema-drift-table-added',
        message: `New table "${tableName}" was added to the linked Supabase project.`,
      })
      if (error) insertErrors.push(error.message)
      else inserted++
    }
  }

  // Modified tables: warn on column changes (could break API contracts); optional new columns are news.
  const before = (prevSnap?.schema_json as TableInfo[] | null) ?? []
  for (const tableName of diff.modified ?? []) {
    const was = before.find((t) => t.name === tableName)
    const is = currTables.find((t) => t.name === tableName)
    const added = was && is ? onlyOptionalColumnsAdded(was, is) : null
    const { error } = await db.from('gate_findings').insert({
      gate_run_id: runId,
      project_id: project.id,
      severity: added ? 'info' : 'warn',
      rule_id: 'schema-drift-table-modified',
      message: added
        ? `Table "${tableName}" got new optional columns: ${added.join(', ')}. Existing code keeps working.`
        : `Table "${tableName}" schema changed (columns or RLS policy). Verify the frontend and API contracts are compatible with the new schema.`,
    })
    if (error) insertErrors.push(error.message)
    else inserted++
  }

  await db.from('gate_runs').update({
    // `fail` only for an error finding (a removed table), like every other gate.
    status: schemaDriftRunStatus({ insertErrors: insertErrors.length, errorFindings }),
    summary: {
      added: diff.added.length,
      removed: diff.removed.length,
      modified: diff.modified.length,
      total_changes: ownChanges,
      ...otherApps,
    },
    findings_count: inserted,
    completed_at: new Date().toISOString(),
  }).eq('id', runId)

  if (insertErrors.length > 0) {
    throw new Error(`schema_drift findings insert failed for ${project.id}: ${insertErrors[0]}`)
  }
  return { scanned: true, drifted: true, findings: inserted }
}

/** How long a project may go without a schema snapshot before a timed-out read pages. */
const STALE_AFTER_MS = 3 * 24 * 60 * 60 * 1000

/** True when the project's newest snapshot is older than STALE_AFTER_MS, missing, or unreadable. */
async function snapshotIsStale(db: SupabaseClient, projectId: string): Promise<boolean> {
  const { data, error } = await db
    .from('backend_schema_snapshots')
    .select('captured_at')
    .eq('project_id', projectId)
    .order('captured_at', { ascending: false })
    .limit(1)
    .maybeSingle()
  if (error) return true
  const at = Date.parse((data as { captured_at?: string } | null)?.captured_at ?? '')
  return !Number.isFinite(at) || Date.now() - at > STALE_AFTER_MS
}

async function handler(req: Request): Promise<Response> {
  const authResp = requireServiceRoleAuth(req)
  if (authResp) return authResp

  const db = getServiceClient()

  // Fetch all projects that have a supabase_project_ref set.
  const { data: projects, error } = await db
    .from('project_settings')
    .select('project_id, supabase_project_ref, projects!inner(id, name, slug, organization_id)')
    .not('supabase_project_ref', 'is', null)
    .returns<Array<{
      project_id: string
      supabase_project_ref: string
      projects: { id: string; name: string; slug: string; organization_id: string | null }
    }>>()

  if (error) {
    dlog.error('failed to list linked projects', { err: errorForLog(error) })
    return new Response(
      JSON.stringify({ ok: false, error: error.message }),
      { status: 500, headers: { 'Content-Type': 'application/json' } },
    )
  }

  const toScan: ProjectWithSettings[] = (projects ?? []).map((row) => ({
    id: row.projects.id,
    name: row.projects.name,
    slug: row.projects.slug,
    organization_id: row.projects.organization_id,
    supabase_project_ref: row.supabase_project_ref,
  }))

  dlog.info('starting drift scan', { projectCount: toScan.length })

  const results = await Promise.allSettled(toScan.map((p) => scanProject(db, p, toScan)))

  const failed: Array<{ projectId: string; kind: ScanFailure }> = []
  const summary = { scanned: 0, drifted: 0, totalFindings: 0, errors: 0, notConfigured: 0 }
  /** Failures that page: anything but a timeout on a project read recently. */
  let loud = 0
  let firstLoud: unknown = null
  for (let i = 0; i < results.length; i++) {
    const r = results[i]
    if (r.status === 'fulfilled') {
      summary.notConfigured += r.value.notConfigured ? 1 : 0
      summary.scanned += r.value.scanned ? 1 : 0
      summary.drifted += r.value.drifted ? 1 : 0
      summary.totalFindings += r.value.findings
      continue
    }
    const kind: ScanFailure = r.reason instanceof RemoteReadError ? r.reason.kind : 'internal'
    failed.push({ projectId: toScan[i].id, kind })
    summary.errors++
    // A linked project that did not answer in time is retried by the next
    // daily run (MUSHI-MUSHI-SERVER-2A). It pages only once the project has
    // gone STALE_AFTER_MS without a snapshot, so a schema that can never be
    // read is still loud.
    if (kind === 'timeout' && !(await snapshotIsStale(db, toScan[i].id))) {
      dlog.warn('scanProject timed out; the next run retries', { project: toScan[i].id, err: errorForLog(r.reason) })
      continue
    }
    dlog.error('scanProject rejected', { project: toScan[i]?.id, kind, err: errorForLog(r.reason) })
    loud++
    firstLoud ??= r.reason
  }

  dlog.info('drift scan complete', summary)

  if (summary.errors > 0) {
    if (loud > 0 || summary.scanned === 0) {
      const firstErr = firstLoud ?? (results.find((r) => r.status === 'rejected') as PromiseRejectedResult | undefined)?.reason
      reportError(new Error(`backend-drift-scanner: ${summary.errors} project(s) failed: ${String(firstErr).slice(0, 300)}`), {
        tags: { function: 'backend-drift-scanner' },
        extra: summary,
      })
    }
    // Some linked projects not answering is not a failed run: the others were
    // scanned, and `failed` says which were not. It is a 500 when no project
    // could be read, or when Mushi could not save what it read.
    if (summary.scanned === 0 || failed.some((f) => f.kind === 'internal')) {
      return new Response(
        JSON.stringify({ ok: false, error: { code: 'SCAN_FAILED', message: `${summary.errors} project(s) failed` }, data: { total: toScan.length, ...summary, failed } }),
        { status: 500, headers: { 'Content-Type': 'application/json' } },
      )
    }
  }

  return new Response(
    JSON.stringify({ ok: true, data: { total: toScan.length, ...summary, failed } }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  )
}

if (typeof Deno !== 'undefined') {
  Deno.serve(withSentry('backend-drift-scanner', handler))
}
