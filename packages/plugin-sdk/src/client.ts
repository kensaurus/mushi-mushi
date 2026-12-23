/**
 * Tiny HTTPS client that plugins use to call back into the Mushi REST API.
 *
 * Needs a project API key with the `mcp:write` scope (it covers reading too;
 * `mcp:read` is enough for `fetchReport`). An SDK key (`report:write`) is
 * refused with a 403. The client adds the canonical headers and throws
 * MushiPluginApiError on any answer that is not 2xx. It does not retry.
 */

export interface MushiPluginClientOptions {
  apiKey: string
  projectId: string
  /** Defaults to Mushi Cloud Supabase API. Override for self-host or staging. */
  baseUrl?: string
  /** Custom fetch (e.g., undici); defaults to `globalThis.fetch`. */
  fetchImpl?: typeof fetch
}

export interface MushiPluginClient {
  fetchReport(reportId: string): Promise<unknown>
  /**
   * Adds a team note (at most 4,000 characters), or with `visibleToReporter`
   * a reply that is sent to the person who filed the report (at most 10,000).
   */
  comment(reportId: string, body: string, opts?: { visibleToReporter?: boolean }): Promise<unknown>
  /**
   * Changes the status; `reason` is kept as a team note. `fixed` closes the
   * report and tells its reporter; the console shows it as Live until someone
   * or a check confirms it. Send `verified` only when yours did.
   */
  setStatus(reportId: string, status: string, reason?: string): Promise<unknown>
  raw(method: string, path: string, body?: unknown): Promise<unknown>
}

export function createMushiClient(opts: MushiPluginClientOptions): MushiPluginClient {
  const baseUrl = (opts.baseUrl ?? 'https://dxptnwrhwsqckaftyymj.supabase.co/functions/v1/api').replace(/\/$/, '')
  const f = opts.fetchImpl ?? fetch

  async function call(method: string, path: string, body?: unknown): Promise<unknown> {
    const res = await f(`${baseUrl}${path}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        'X-Mushi-Api-Key': opts.apiKey,
        'X-Mushi-Project': opts.projectId,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    const text = await res.text()
    let parsed: unknown = text
    try {
      parsed = text ? JSON.parse(text) : null
    } catch {
      // not JSON — return the raw text so the caller can decide
    }
    if (!res.ok) {
      throw new MushiPluginApiError(res.status, parsed)
    }
    return parsed
  }

  return {
    fetchReport: (reportId) => call('GET', `/v1/sync/reports/${encodeURIComponent(reportId)}`),
    comment: (reportId, body, opts2) =>
      opts2?.visibleToReporter
        ? call('POST', `/v1/sync/reports/${encodeURIComponent(reportId)}/reply`, { message: body })
        : call('PATCH', `/v1/admin/reports/${encodeURIComponent(reportId)}`, { note: body }),
    setStatus: (reportId, status, reason) =>
      call('PATCH', `/v1/admin/reports/${encodeURIComponent(reportId)}`, {
        status,
        ...(reason ? { note: reason } : {}),
      }),
    raw: (method, path, body) => call(method, path, body),
  }
}

export class MushiPluginApiError extends Error {
  constructor(public readonly status: number, public readonly body: unknown) {
    super(`Mushi API error: ${status}`)
    this.name = 'MushiPluginApiError'
  }
}
