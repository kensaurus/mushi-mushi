/**
 * FILE: apps/admin/src/lib/shellBatch.ts
 * PURPOSE: The console shell's reads of a page load go out as one request (MB-089).
 *
 * The header, switchers and setup strip each ask for their own read in the same moment (projects,
 * setup, teams, plan, AI-key badge). apiFetch hands those here: reads asked for within
 * BATCH_WINDOW_MS share one `GET /v1/admin/workspace/shell?get=…&get=…`, which answers one JSON
 * line per read as each is ready. Everything else (cache, backoff, schema checks, errors) stays in
 * apiFetch: a batched read gets back an ordinary Response.
 *
 * null means "send it yourself": a read that was alone, an API build without the route, a request
 * that failed, or a line that never came. After a failed batch, reads go out one by one for
 * OFF_AFTER_FAILURE_MS, so the shell never depends on this route.
 */

/** Batched paths and the tenant scope each takes; the same table as SHELL_READS on the server. */
const SHELL_READS: Readonly<Record<string, 'none' | 'enumeration' | 'project'>> = {
  '/v1/org': 'none',
  '/v1/admin/projects': 'enumeration',
  '/v1/admin/setup': 'enumeration',
  '/v1/admin/entitlements': 'project',
  '/v1/admin/privacy-status': 'project',
  '/v1/admin/billing': 'project',
}
/** What "Needs you" in the menu reads of one app, on every page (ADR 0176). APP_SHELL_READ on the server. */
const APP_SHELL_READ = /^\/v1\/admin\/projects\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\/(?:home\?view=needs|security-line|held-fixes\?view=counts)$/
const SHELL_PATH = '/v1/admin/workspace/shell'
const BATCH_WINDOW_MS = 25
const MAX_READS = 10
const BATCH_TIMEOUT_MS = 15_000
const OFF_AFTER_FAILURE_MS = 60_000

export interface ShellContext {
  apiBase: string
  token: string
  orgId: string | null
  projectId: string | null
}

interface Batch {
  key: string
  reads: Map<string, Array<(res: Response | null) => void>>
}

let open: Batch | null = null
let offUntil = 0

/** Whether apiFetch may hand this read over. The project list ignores the project header, so either scope fits. */
export function isShellRead(path: string, scope: 'none' | 'enumeration' | 'project'): boolean {
  const p = path.split('?')[0] ?? path
  if (scope === 'project' && APP_SHELL_READ.test(path)) return true
  return SHELL_READS[p] === scope || (p === '/v1/admin/projects' && scope === 'project')
}

/** Join the open batch (or open one). Resolves with this read's answer, or null to send it directly. */
export function batchShellRead(path: string, ctx: ShellContext): Promise<Response | null> {
  if (Date.now() < offUntil) return Promise.resolve(null)
  const key = `${ctx.token}|${ctx.orgId ?? ''}|${ctx.projectId ?? ''}`
  if (open && (open.key !== key || (open.reads.size >= MAX_READS && !open.reads.has(path)))) return Promise.resolve(null)
  if (!open) {
    const batch: Batch = { key, reads: new Map() }
    open = batch
    setTimeout(() => {
      open = null
      void send(batch, ctx)
    }, BATCH_WINDOW_MS)
  }
  const { reads } = open
  return new Promise((resolve) => reads.set(path, [...(reads.get(path) ?? []), resolve]))
}

async function send({ reads }: Batch, ctx: ShellContext): Promise<void> {
  const answer = (path: string, make: () => Response | null) => {
    const waiting = reads.get(path) ?? []
    reads.delete(path)
    for (const resolve of waiting) resolve(make())
  }
  const rest = (make: () => Response | null) => {
    for (const path of [...reads.keys()]) answer(path, make)
  }
  if (reads.size < 2) return rest(() => null)
  try {
    const query = new URLSearchParams([...reads.keys()].map((p): [string, string] => ['get', p]))
    const res = await fetch(`${ctx.apiBase}${SHELL_PATH}?${query.toString()}`, {
      signal: AbortSignal.timeout(BATCH_TIMEOUT_MS),
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${ctx.token}`,
        ...(ctx.projectId ? { 'X-Mushi-Project-Id': ctx.projectId } : {}),
        ...(ctx.orgId ? { 'X-Mushi-Org-Id': ctx.orgId, 'x-org-id': ctx.orgId } : {}),
      },
    })
    // Signed out, two-step sign-in or the request limit: the same answer each read would get.
    if (res.status === 401 || res.status === 403 || res.status === 429) return rest(() => res.clone())
    if (!res.ok || !res.body) throw new Error(`shell ${res.status}`)
    const reader = res.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    for (;;) {
      const { done, value } = await reader.read()
      buffer += done ? decoder.decode() : decoder.decode(value, { stream: true })
      const lines = buffer.split('\n')
      buffer = done ? '' : lines.pop() ?? ''
      for (const line of lines) {
        if (!line.trim()) continue
        const { path, status, body } = JSON.parse(line) as { path: string; status: number; body: unknown }
        answer(path, () => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }))
      }
      if (done) break
    }
    if (reads.size > 0) throw new Error('shell answer incomplete')
  } catch {
    offUntil = Date.now() + OFF_AFTER_FAILURE_MS
    rest(() => null)
  }
}
