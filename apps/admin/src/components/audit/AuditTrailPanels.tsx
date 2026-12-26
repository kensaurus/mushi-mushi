/**
 * FILE: apps/admin/src/components/audit/AuditTrailPanels.tsx
 * PURPOSE: The tamper-evident parts of the Activity log (ADR 0090): the chain
 *          check line, the full NDJSON download, the MCP call log, and the
 *          notice everyone but owners and admins sees.
 */

import { useMemo, useState } from 'react'
import { usePageData } from '../../lib/usePageData'
import { apiFetchRaw } from '../../lib/supabase'
import { consoleDate } from '../../lib/format'
import { useToast } from '../../lib/toast'
import { auditActionLabel, auditResourceView } from '../../lib/auditView'
import { AuditResource } from './AuditResource'
import { Badge, Btn, Card, EmptyState } from '../ui'
import { DataTable, type ColumnDef } from '../DataTable'
import { TableSkeleton } from '../skeletons/TableSkeleton'
import { PageLoadError } from '../PageLoadError'
import type { BadgeTone } from '../ui/layout'
import { HelpNote } from '../ui/HelpNote'

/**
 * The server's AUDIT_ADMIN_ONLY message, word for word.
 * @internal Exported for unit tests.
 */
export const AUDIT_ADMIN_ONLY_MESSAGE = 'Only owners and admins can see the audit log.'

export interface AuditIntegrity {
  projectId: string
  status: 'intact' | 'broken' | 'pending' | 'empty'
  since?: string | null
  rowsChecked?: number
  lastSeq?: number | null
  headHash?: string | null
  problem?: string | null
  problemSeq?: number | null
}

/**
 * @internal Exported for tests.
 * One line for the chain check. "Since" is when the chain starts: the first
 * entry, or the day older entries were sealed when the check was added.
 */
export function integrityLine(i: AuditIntegrity | null | undefined): { tone: BadgeTone; text: string; detail: string } | null {
  if (!i) return null
  const checked = i.rowsChecked ? `Checked ${i.rowsChecked.toLocaleString()} entries.` : ''
  const head = i.headHash ? ` Latest seal ${i.headHash.slice(0, 12)}.` : ''
  switch (i.status) {
    case 'intact':
      return { tone: 'ok', text: i.since ? `Audit log intact since ${consoleDate(i.since)}` : 'Audit log intact', detail: `${checked}${head}`.trim() }
    case 'broken':
      return {
        tone: 'danger',
        text: `Audit log check failed at entry ${i.problemSeq ?? 'unknown'}`,
        detail: `An entry was changed or is missing${i.problem ? ` (${i.problem})` : ''}. Download the log to keep a copy.`,
      }
    case 'empty':
      return { tone: 'neutral', text: 'Nothing recorded yet', detail: 'The check starts with the first entry.' }
    default:
      return { tone: 'neutral', text: 'Audit log check not available yet', detail: 'The server has not been updated yet.' }
  }
}

/** "Audit log intact since <date>", from the server's chain check, or that the check could not be read. */
export function AuditIntegrityBadge() {
  const { data, error, reload } = usePageData<AuditIntegrity>('/v1/admin/audit/integrity')
  if (error && !data) {
    return (
      <span className="inline-flex items-center gap-1 text-xs text-fg-secondary" data-testid="audit-integrity-unread">
        Could not check the log
        <Btn kind="bring" glyph="refresh" size="sm" variant="ghost" onClick={reload}>Retry</Btn>
      </span>
    )
  }
  const line = integrityLine(data)
  if (!line) return null
  return (
    <Badge tone={line.tone} title={line.detail} data-testid="audit-integrity">
      {line.text}
    </Badge>
  )
}

/** The project's whole log as NDJSON, in chain order, ending with the chain head. */
export function AuditExportButton() {
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  const download = async () => {
    setBusy(true)
    try {
      const res = await apiFetchRaw('/v1/admin/audit/export')
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null
        toast.error('Download failed', body?.error?.message ?? `The server answered ${res.status}. Try again in a minute.`)
        return
      }
      const blob = await res.blob()
      const named = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1]
      const a = document.createElement('a')
      a.href = URL.createObjectURL(blob)
      a.download = named ?? `mushi-audit-${new Date().toISOString().slice(0, 10)}.ndjson`
      a.click()
      setTimeout(() => URL.revokeObjectURL(a.href), 1_000)
      toast.success('Audit log downloaded', 'The last line is the chain head. Keep it to prove later that nothing before it changed.')
    } catch {
      toast.error('Download failed', 'Check your connection and try again.')
    } finally {
      setBusy(false)
    }
  }
  return (
    <Btn kind="bring" glyph="download" variant="ghost" size="sm" onClick={download} disabled={busy} data-testid="audit-export-ndjson">
      {busy ? 'Downloading…' : 'Download full log'}
    </Btn>
  )
}

interface McpCall {
  id: string
  project_id: string | null
  project_name: string | null
  tool_name: string
  scope: string | null
  transport: string
  status: 'ok' | 'error'
  duration_ms: number
  error_code: string | null
  created_at: string
}

interface McpCallsResponse {
  calls: McpCall[]
  count: number
  retentionDays: number
  scope: 'mine' | 'project'
}

const MCP_PAGE = 50

/**
 * @internal Exported for tests.
 * The line above the MCP table: whose calls, and how long they are kept.
 */
export function mcpCallsCaption(scope: 'mine' | 'project', count: number, retentionDays: number): string {
  const whose = scope === 'mine' ? 'made with your keys' : 'on this project'
  return `${count.toLocaleString()} MCP tool call${count === 1 ? '' : 's'} ${whose}. Kept ${retentionDays} days.`
}

/** MCP tool calls: the project's (owners and admins) or the caller's own keys' (`mine`). */
export function AuditMcpCalls({ scope }: { scope: 'project' | 'mine' }) {
  const [page, setPage] = useState(0)
  const mcpCallsPath = `/v1/admin/audit/mcp-calls?limit=${MCP_PAGE}&offset=${page * MCP_PAGE}${scope === 'mine' ? '&scope=mine' : ''}`
  const { data, loading, error, errorCode, reload } = usePageData<McpCallsResponse>(mcpCallsPath, { deps: [mcpCallsPath] })

  const columns = useMemo<ColumnDef<McpCall, unknown>[]>(
    () => [
      {
        id: 'time',
        header: 'Time',
        accessorFn: (r) => r.created_at,
        cell: ({ row }) => <span className="whitespace-nowrap text-xs text-fg-muted">{consoleDate(row.original.created_at, { time: true })}</span>,
      },
      {
        id: 'tool',
        header: 'Tool',
        accessorFn: (r) => r.tool_name,
        cell: ({ row }) => <span className="text-xs">{row.original.tool_name}</span>,
      },
      {
        id: 'result',
        header: 'Result',
        accessorFn: (r) => r.status,
        cell: ({ row }) =>
          row.original.status === 'ok' ? (
            <Badge tone="ok">OK</Badge>
          ) : (
            <Badge tone="danger" title={row.original.error_code ?? undefined}>
              {row.original.error_code ? `Error: ${row.original.error_code}` : 'Error'}
            </Badge>
          ),
      },
      {
        id: 'duration',
        header: 'Time taken',
        accessorFn: (r) => r.duration_ms,
        cell: ({ row }) => <span className="tabular-nums text-xs">{row.original.duration_ms.toLocaleString()} ms</span>,
      },
      {
        id: 'where',
        header: scope === 'mine' ? 'Project' : 'Via',
        accessorFn: (r) => (scope === 'mine' ? r.project_name ?? '' : r.transport),
        cell: ({ row }) => (
          <span className="truncate text-xs text-fg-muted">
            {scope === 'mine' ? row.original.project_name ?? 'Account key' : row.original.transport === 'stdio' ? 'Local' : 'Hosted'}
          </span>
        ),
      },
    ],
    [scope],
  )

  if (loading && !data) return <TableSkeleton rows={6} columns={5} showFilters={false} label="Loading MCP calls" />
  if (error) return <PageLoadError error={error} code={errorCode} resource="MCP call log" onRetry={reload} />
  const calls = data?.calls ?? []
  const count = data?.count ?? 0
  const pages = Math.max(Math.ceil(count / MCP_PAGE), 1)
  return (
    <Card className="space-y-3 p-4" data-testid="audit-mcp-calls">
      <p className="text-xs text-fg-muted">{mcpCallsCaption(scope, count, data?.retentionDays ?? 400)}</p>
      {calls.length === 0 ? (
        <EmptyState title="No MCP calls yet" description="Calls from Cursor, Claude and other MCP clients show up here." />
      ) : (
        <DataTable<McpCall> data={calls} columns={columns} getRowId={(r) => r.id} density="compact" ariaLabel="MCP tool calls" />
      )}
      {pages > 1 ? (
        <div className="flex items-center gap-2">
          <Btn kind="open" glyph="none" variant="ghost" size="sm" onClick={() => setPage((p) => Math.max(p - 1, 0))} disabled={page === 0}>
            ← Newer
          </Btn>
          <span className="text-xs text-fg-muted tabular-nums">
            Page {page + 1} of {pages}
          </span>
          <Btn kind="open" glyph="none" variant="ghost" size="sm" onClick={() => setPage((p) => Math.min(p + 1, pages - 1))} disabled={page >= pages - 1}>
            Older →
          </Btn>
        </div>
      ) : null}
    </Card>
  )
}

interface OwnAuditRow {
  id: string
  project_name: string | null
  action: string
  resource_type: string | null
  resource_id: string | null
  metadata?: Record<string, unknown> | null
  /** The report the row is about, and its title when the reader may open it. */
  report_id?: string | null
  report_title?: string | null
  created_at: string
}

/** The same words the owner's log uses; the stored code stays in the hover text. */
function ownResource(r: OwnAuditRow) {
  return r.resource_type ? auditResourceView({ ...r, resource_type: r.resource_type }) : null
}

function OwnResource({ row }: { row: OwnAuditRow }) {
  const { resource_type } = row
  return resource_type ? <AuditResource entry={{ ...row, resource_type }} /> : <span className="text-xs text-fg-muted">—</span>
}

function OwnActionName({ row }: { row: OwnAuditRow }) {
  return (
    <span className="text-xs" title={row.action}>
      {auditActionLabel(row.action, row.metadata)}
    </span>
  )
}

interface OwnAuditResponse {
  logs: OwnAuditRow[]
  count: number
  scope?: 'all' | 'own'
}

const OWN_PAGE = 25

/**
 * A member's or viewer's own entries. The server scopes the list to rows the
 * caller made (ADR 0090), so this asks for nothing narrower.
 */
function AuditOwnActions() {
  const [page, setPage] = useState(0)
  const ownActionsPath = `/v1/admin/audit?limit=${OWN_PAGE}&offset=${page * OWN_PAGE}`
  const { data, loading, error, errorCode, reload } = usePageData<OwnAuditResponse>(ownActionsPath, { deps: [ownActionsPath] })

  const columns = useMemo<ColumnDef<OwnAuditRow, unknown>[]>(
    () => [
      {
        id: 'time',
        header: 'Time',
        accessorFn: (r) => r.created_at,
        cell: ({ row }) => <span className="whitespace-nowrap text-xs text-fg-muted">{consoleDate(row.original.created_at, { time: true })}</span>,
      },
      {
        id: 'action',
        header: 'Action',
        accessorFn: (r) => auditActionLabel(r.action, r.metadata),
        cell: ({ row }) => <OwnActionName row={row.original} />,
      },
      {
        id: 'resource',
        header: 'Resource',
        accessorFn: (r) => ownResource(r)?.label ?? '',
        cell: ({ row }) => <OwnResource row={row.original} />,
      },
      {
        id: 'project',
        header: 'Project',
        accessorFn: (r) => r.project_name ?? '',
        cell: ({ row }) => <span className="truncate text-xs text-fg-muted">{row.original.project_name ?? '—'}</span>,
      },
    ],
    [],
  )

  if (loading && !data) return <TableSkeleton rows={4} columns={4} showFilters={false} label="Loading your actions" />
  if (error) return <PageLoadError error={error} code={errorCode} resource="your actions" onRetry={reload} />
  const logs = data?.logs ?? []
  const count = data?.count ?? 0
  const pages = Math.max(Math.ceil(count / OWN_PAGE), 1)
  return (
    <Card className="space-y-3 p-4" data-testid="audit-own-actions">
      <p className="text-xs text-fg-muted">
        {count.toLocaleString()} action{count === 1 ? '' : 's'} you made.
      </p>
      {logs.length === 0 ? (
        <EmptyState title="No actions yet" description="Changes you make on this team show up here." />
      ) : (
        <>
          <div className="hidden md:block">
            <DataTable<OwnAuditRow> data={logs} columns={columns} getRowId={(r) => r.id} density="compact" ariaLabel="Your actions" />
          </div>
          {/* Phone: one stacked row each, as in the owner's log, so Resource never hides behind a sideways scroll. */}
          <ul className="divide-y divide-edge-subtle md:hidden" aria-label="Your actions" data-testid="audit-own-cards">
            {logs.map((row) => (
              <li key={row.id} className="space-y-1 py-2">
                <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-1">
                  <OwnActionName row={row} />
                  <span className="text-xs text-fg-muted tabular-nums">{consoleDate(row.created_at, { time: true })}</span>
                </div>
                <OwnResource row={row} />
                {row.project_name ? <p className="text-xs text-fg-muted [overflow-wrap:anywhere]">{row.project_name}</p> : null}
              </li>
            ))}
          </ul>
        </>
      )}
      {pages > 1 ? (
        <div className="flex items-center gap-2">
          <Btn kind="open" glyph="none" variant="ghost" size="sm" onClick={() => setPage((p) => Math.max(p - 1, 0))} disabled={page === 0}>
            ← Newer
          </Btn>
          <span className="text-xs text-fg-muted tabular-nums">
            Page {page + 1} of {pages}
          </span>
          <Btn kind="open" glyph="none" variant="ghost" size="sm" onClick={() => setPage((p) => Math.min(p + 1, pages - 1))} disabled={page >= pages - 1}>
            Older →
          </Btn>
        </div>
      ) : null}
    </Card>
  )
}

/** What a member or viewer sees: who can read the log, their own actions and their own keys' MCP calls. */
export function AuditAdminOnly() {
  return (
    <div className="space-y-4" data-testid="audit-admin-only">
      <Card className="p-4">
        <p className="text-sm font-medium">{AUDIT_ADMIN_ONLY_MESSAGE}</p>
        <HelpNote className="mt-1">
          Ask an owner or admin of this team for any other entry. Below are the actions you made and the MCP calls made with your own keys.
        </HelpNote>
      </Card>
      <AuditOwnActions />
      <AuditMcpCalls scope="mine" />
    </div>
  )
}
