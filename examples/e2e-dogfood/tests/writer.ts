/**
 * The e2e writer: the only account a live run writes with.
 *
 * The QA account (TEST_USER_*) sees the owner's real apps and stays
 * read-only (fixtures.ts). Specs that create reports run as the writer
 * (E2E_WRITER_EMAIL / _PASSWORD), and ingest with WRITER_PROJECT_ID's SDK
 * key (E2E_WRITER_API_KEY). The writer is its own Free team: it signed up
 * through the console and made WRITER_PROJECT_ID there, its only app. No
 * one invites it anywhere, and it is in no team of the owner's.
 *
 * `writerSession()` is the setup guard. Before any write it signs the writer
 * in and checks, through the console API:
 *   - the writer can see exactly one project, and it is WRITER_PROJECT_ID;
 *   - E2E_WRITER_API_KEY is an active key of that project (its 12-character
 *     prefix, the part the console shows).
 * Anything else throws, so a writer that was added to a real team, or a key
 * of another app, stops the run before it writes. `ingestReport()` and
 * `closeReport()` re-check the project on every call.
 *
 * The target is a constant on purpose: moving the writer to another project
 * is a reviewed change to this file, not a repository variable.
 *
 * Error messages carry counts and ids only (the CI log is public).
 */
import type { APIRequestContext } from '@playwright/test'

/** "Mushi e2e sample", the writer's own app in its own team. */
export const WRITER_PROJECT_ID = '278b6e6b-3e5e-481d-b11c-9f4e0a5f311c'

const SUPABASE_URL = (process.env.VITE_SUPABASE_URL ?? '').replace(/\/$/, '')
const ANON_KEY = process.env.VITE_SUPABASE_ANON_KEY ?? ''
const WRITER_EMAIL = process.env.E2E_WRITER_EMAIL ?? ''
const WRITER_PASSWORD = process.env.E2E_WRITER_PASSWORD ?? ''
const WRITER_API_KEY = process.env.E2E_WRITER_API_KEY ?? ''
export const API_URL = process.env.MUSHI_API_URL ?? `${SUPABASE_URL}/functions/v1/api`

/** Why the writer specs can't run here, or null when they can. */
export function writerSkipReason(): string | null {
  if (!SUPABASE_URL || !ANON_KEY) return 'VITE_SUPABASE_URL + VITE_SUPABASE_ANON_KEY required'
  if (!WRITER_EMAIL || !WRITER_PASSWORD) return 'E2E_WRITER_EMAIL + E2E_WRITER_PASSWORD not set (the e2e writer account)'
  if (!WRITER_API_KEY) return "E2E_WRITER_API_KEY not set (the writer project's SDK key)"
  return null
}

export interface WriterSession {
  accessToken: string
  refreshToken: string
  expiresIn: number
  userId: string
}

let verified: { at: number; session: WriterSession } | null = null

/** Sign the writer in and run the guard. Cached for 10 minutes per worker. */
export async function writerSession(request: APIRequestContext): Promise<WriterSession> {
  if (verified && Date.now() - verified.at < 10 * 60_000) return verified.session
  const reason = writerSkipReason()
  if (reason) throw new Error(`writer guard: ${reason}`)

  const auth = await request.post(`${SUPABASE_URL}/auth/v1/token?grant_type=password`, {
    headers: { apikey: ANON_KEY, 'Content-Type': 'application/json' },
    data: { email: WRITER_EMAIL, password: WRITER_PASSWORD },
  })
  if (!auth.ok()) throw new Error(`writer guard: sign-in failed (HTTP ${auth.status()})`)
  const body = (await auth.json()) as {
    access_token: string
    refresh_token: string
    expires_in: number
    user: { id: string }
  }
  const session: WriterSession = {
    accessToken: body.access_token,
    refreshToken: body.refresh_token,
    expiresIn: body.expires_in,
    userId: body.user.id,
  }

  const res = await request.get(`${API_URL}/v1/admin/projects`, {
    headers: { Authorization: `Bearer ${session.accessToken}` },
  })
  if (!res.ok()) throw new Error(`writer guard: project list failed (HTTP ${res.status()})`)
  const list = (await res.json()) as {
    data?: { projects?: Array<{ id: string; api_keys?: Array<{ key_prefix?: string; is_active?: boolean }> }> }
  }
  const projects = list.data?.projects ?? []
  if (projects.length !== 1 || projects[0].id !== WRITER_PROJECT_ID) {
    throw new Error(
      `writer guard: the writer must see exactly ${WRITER_PROJECT_ID}; it sees ${projects.length} project(s)` +
        (projects.length === 1 ? ` (${projects[0].id})` : '') +
        '. Writes aborted.',
    )
  }
  const prefix = WRITER_API_KEY.slice(0, 12)
  const keyOk = (projects[0].api_keys ?? []).some((k) => k.key_prefix === prefix && k.is_active !== false)
  if (!keyOk) {
    throw new Error('writer guard: E2E_WRITER_API_KEY is not an active key of the writer project. Writes aborted.')
  }

  verified = { at: Date.now(), session }
  return session
}

/** The console's localStorage session for the writer (for seeding a page). */
export function writerStorage(session: WriterSession): { key: string; value: string } {
  const ref = SUPABASE_URL.match(/^https?:\/\/([^.]+)\./)?.[1] ?? 'local'
  return {
    key: `sb-${ref}-auth-token`,
    value: JSON.stringify({
      access_token: session.accessToken,
      refresh_token: session.refreshToken,
      expires_in: session.expiresIn,
      expires_at: Math.floor(Date.now() / 1000) + session.expiresIn,
      token_type: 'bearer',
      user: { id: session.userId },
    }),
  }
}

/** A report row as the console API returns it (the fields these specs read). */
export interface WriterReport {
  id: string
  project_id: string
  status: string
  description?: string
  report_group_id?: string | null
  closed_reason?: string | null
}

/** Read a report as the writer; throws unless it is in the writer project. */
export async function readReport(request: APIRequestContext, id: string): Promise<WriterReport | null> {
  const session = await writerSession(request)
  const res = await request.get(`${API_URL}/v1/admin/reports/${id}`, {
    headers: { Authorization: `Bearer ${session.accessToken}` },
  })
  if (res.status() === 404) return null
  if (!res.ok()) throw new Error(`GET report failed (HTTP ${res.status()})`)
  const json = (await res.json()) as { data?: WriterReport & { report?: WriterReport } }
  const row = (json.data?.report ?? json.data) as WriterReport | undefined
  if (!row) return null
  if (row.project_id !== WRITER_PROJECT_ID) throw new Error(`writer guard: report ${id} is not in the writer project`)
  return row
}

/**
 * POST /v1/reports with the writer project's SDK key. The guard runs first;
 * the body always names WRITER_PROJECT_ID. Returns the new report id.
 */
export async function ingestReport(
  request: APIRequestContext,
  input: { description: string; marker: string; metadata?: Record<string, unknown> },
): Promise<string> {
  await writerSession(request)
  const now = new Date().toISOString()
  const res = await request.post(`${API_URL}/v1/reports`, {
    headers: {
      'X-Mushi-Api-Key': WRITER_API_KEY,
      'X-Mushi-Project-Id': WRITER_PROJECT_ID,
      'Content-Type': 'application/json',
    },
    data: {
      projectId: WRITER_PROJECT_ID,
      category: 'bug',
      description: input.description,
      environment: {
        userAgent: 'playwright/e2e-writer',
        platform: 'linux',
        language: 'en-US',
        viewport: { width: 1280, height: 720 },
        url: 'https://example.invalid/e2e',
        referrer: '',
        timestamp: now,
        timezone: 'UTC',
      },
      reporterToken: `e2e-${input.marker}-${Math.random().toString(36).slice(2)}`,
      createdAt: now,
      metadata: { e2e: true, marker: input.marker, ...(input.metadata ?? {}) },
      sessionId: `e2e-${input.marker}`,
    },
  })
  if (!res.ok()) throw new Error(`POST /v1/reports failed (HTTP ${res.status()})`)
  const json = (await res.json()) as { data?: { reportId?: string; id?: string }; id?: string }
  const id = json.data?.reportId ?? json.data?.id ?? json.id
  if (!id) throw new Error('POST /v1/reports returned no report id')
  // The key is checked above; reading the row back proves where it landed.
  const row = await readReport(request, id)
  if (!row) throw new Error(`writer guard: report ${id} is not readable by the writer`)
  return id
}

/**
 * Close what a spec created: dismissed as a false alarm (silent, no reporter
 * message), so test reports leave the writer project's open list.
 */
export async function closeReport(request: APIRequestContext, id: string): Promise<void> {
  const session = await writerSession(request)
  const row = await readReport(request, id)
  if (!row) return
  const res = await request.patch(`${API_URL}/v1/admin/reports/${id}`, {
    headers: { Authorization: `Bearer ${session.accessToken}`, 'Content-Type': 'application/json' },
    data: { status: 'dismissed', closed_reason: 'false_alarm', note: 'e2e run cleanup' },
  })
  if (!res.ok()) throw new Error(`closing e2e report ${id} failed (HTTP ${res.status()})`)
}
