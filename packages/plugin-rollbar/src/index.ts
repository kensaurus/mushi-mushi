// SPDX-License-Identifier: MIT
// Copyright (c) 2024–2026 kensaurus LLC — Mushi Mushi
/**
 * Rollbar plugin for Mushi Mushi.
 *
 * Bridges Mushi events into Rollbar so that user-reported bugs appear
 * alongside automatic error telemetry in the Rollbar dashboard.
 *
 * Events handled:
 *   - `report.classified` → POST https://api.rollbar.com/api/1/item/
 *       Creates a Rollbar item (occurrence) for the classified report.
 *       Rollbar answers with the UUID of the occurrence, not with an item ID.
 *       It is cached by Mushi report ID so the resolve step can find the
 *       item.  In production, swap the default in-memory cache
 *       for a durable store.
 *   - `fix.applied` → GET https://api.rollbar.com/api/1/item/?uuid={uuid},
 *       then PATCH https://api.rollbar.com/api/1/item/{id}
 *       Sets the Rollbar item status to `resolved`.
 *
 * Auth: `X-Rollbar-Access-Token: {accessToken}` header. Creating needs the
 * scope `post_server_item`; resolving needs `read` and `write` too.
 */

import {
  createPluginHandler,
  type MushiEventEnvelope,
  type MushiFixEvent,
  type MushiReportClassifiedEvent,
} from '@mushi-mushi/plugin-sdk'

const ROLLBAR_API = 'https://api.rollbar.com'

export interface RollbarPluginConfig {
  /** Rollbar project access token with the scopes `post_server_item`, `read` and `write`. */
  accessToken: string
  /** Rollbar project ID (visible in Project Settings). */
  projectId: string
  /** Mushi admin base URL used to build deep-link report URLs. */
  adminBaseUrl: string
  /** Mushi plugin signing secret. */
  mushiSecret: string
  /** Override `fetch` for tests. */
  fetchImpl?: typeof fetch
}

/**
 * Pluggable cache mapping Mushi report IDs to Rollbar occurrence UUIDs. A
 * Rollbar item ID (digits only) works as well.
 * Default is an in-memory Map; replace with a database-backed store for
 * multi-process / serverless deployments.
 */
export interface RollbarItemCache {
  get(reportId: string): string | null | Promise<string | null>
  set(reportId: string, occurrenceUuid: string): void | Promise<void>
}

const SEVERITY_TO_ROLLBAR: Record<string, string> = {
  critical: 'critical',
  high: 'error',
  medium: 'warning',
  low: 'info',
}

export function createRollbarPlugin(cfg: RollbarPluginConfig, cache: RollbarItemCache = createInMemoryCache()) {
  const f = cfg.fetchImpl ?? fetch
  const adminBase = cfg.adminBaseUrl.replace(/\/$/, '')

  async function createItem(envelope: MushiEventEnvelope): Promise<void> {
    const data = envelope.data as MushiReportClassifiedEvent
    const { report, classification } = data
    const level = SEVERITY_TO_ROLLBAR[classification.severity] ?? 'error'

    const body = {
      data: {
        environment: 'production',
        level,
        timestamp: Math.floor(new Date(envelope.occurredAt).getTime() / 1000),
        body: {
          message: {
            body: report.title ?? `Mushi report ${report.id}`,
          },
        },
        fingerprint: `mushi-${envelope.projectId}-${report.id}`,
        title: report.title ?? `Mushi report ${report.id}`,
        custom: {
          mushi_report_id: report.id,
          mushi_project_id: envelope.projectId,
          mushi_severity: classification.severity,
          mushi_category: classification.category,
          mushi_confidence: classification.confidence,
          mushi_report_url: `${adminBase}/reports/${encodeURIComponent(report.id)}`,
        },
      },
    }

    const res = await f(`${ROLLBAR_API}/api/1/item/`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Rollbar-Access-Token': cfg.accessToken,
      },
      body: JSON.stringify(body),
    })
    if (!res.ok) throw new Error(`Rollbar create item ${res.status}: ${await res.text()}`)

    const json = (await res.json()) as { result?: { uuid?: string | null } }
    if (json.result?.uuid) {
      await cache.set(report.id, json.result.uuid)
    }
  }

  /** True when the token may not do it: sending again would not help, so it is said once. */
  function refused(res: Response): boolean {
    if (res.status !== 401 && res.status !== 403) return false
    console.warn(`[mushi-plugin-rollbar] Rollbar ${res.status}: the item stays open. To resolve items, the access token needs the scopes read and write.`)
    return true
  }

  /** The item an occurrence belongs to; null when Rollbar has none or does not let us look. */
  async function findItem(uuid: string): Promise<string | null> {
    const res = await f(`${ROLLBAR_API}/api/1/item/?uuid=${encodeURIComponent(uuid)}`, {
      method: 'GET',
      headers: { 'X-Rollbar-Access-Token': cfg.accessToken },
    })
    if (res.status === 404 || refused(res)) return null
    if (!res.ok) throw new Error(`Rollbar find item ${res.status}: ${await res.text()}`)
    const json = (await res.json()) as { result?: { id?: number | null } }
    return json.result?.id ? String(json.result.id) : null
  }

  async function resolveItem(envelope: MushiEventEnvelope): Promise<void> {
    const data = envelope.data as MushiFixEvent
    const kept = await cache.get(data.report.id)
    if (!kept) return
    const itemId = /^\d{1,18}$/.test(kept) ? kept : await findItem(kept)
    if (!itemId) return

    const res = await f(`${ROLLBAR_API}/api/1/item/${encodeURIComponent(itemId)}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        'X-Rollbar-Access-Token': cfg.accessToken,
      },
      body: JSON.stringify({ status: 'resolved' }),
    })
    if (!res.ok && res.status !== 404 && !refused(res)) {
      throw new Error(`Rollbar resolve item ${res.status}: ${await res.text()}`)
    }
  }

  return createPluginHandler({
    secret: cfg.mushiSecret,
    on: {
      'report.classified': async (e) => {
        await createItem(e)
      },
      'fix.applied': async (e) => {
        await resolveItem(e)
      },
    },
    logger: {
      info: (msg, meta) => console.warn(`[mushi-plugin-rollbar] ${msg}`, meta ?? ''),
      warn: (msg, meta) => console.warn(`[mushi-plugin-rollbar] ${msg}`, meta ?? ''),
      error: (msg, meta) => console.error(`[mushi-plugin-rollbar] ${msg}`, meta ?? ''),
    },
  })
}

function createInMemoryCache(): RollbarItemCache {
  const map = new Map<string, string>()
  return {
    get: (id) => map.get(id) ?? null,
    set: (id, occurrenceUuid) => {
      map.set(id, occurrenceUuid)
    },
  }
}
