import {
  buildSdkIngestHeaders,
  MUSHI_INTERNAL_INIT_MARKER,
  refusedByHost,
  reportAuthorId,
  scrubReport,
  sendJson,
  type MushiInternalRequestKind,
  type MushiReport,
} from '@mushi-mushi/core'
import {
  decryptQueueBlob,
  encryptQueueBlob,
  ENCRYPTED_QUEUE_KEY,
  LEGACY_QUEUE_KEY,
  loadAsyncStorageModule,
  type AsyncStorageLike,
} from './secure-storage'

const QUEUE_KEY = ENCRYPTED_QUEUE_KEY
// As in core's queue.ts.
const REFUSED_WAIT_MS = 10 * 60 * 1000
const REFUSED_MAX_AGE_MS = 24 * 60 * 60 * 1000

interface QueueItem {
  report: Record<string, unknown>
  enqueuedAt: number
  /** When it was first not accepted on the way to the API (ADR 0155), and when to try it again. */
  refusedAt?: number
  waitUntil?: number
}

export interface AsyncStorageQueueConfig {
  maxSize?: number
  apiEndpoint: string
  apiKey: string
  projectId: string
  sdkPackage?: string
  sdkVersion?: string
  getUserToken?: () => string | null | undefined
  /** The person signed in now. A saved report by someone else is sent without their token. */
  getUserId?: () => string | null | undefined
  /** When true (default), encrypt queue + store reporter token in SecureStore when available. */
  secureStorage?: boolean
  /** Fired once per queued report that drains successfully to the server. */
  onSynced?: (reportId: string) => void
}

export class AsyncStorageQueue {
  constructor(private config: AsyncStorageQueueConfig) {}

  /** False when nothing was stored: no AsyncStorage, or encryption is installed and failed. */
  async enqueue(report: object): Promise<boolean> {
    const AsyncStorage = await loadAsyncStorageModule()
    if (!AsyncStorage) return false

    const queue = await this.getQueue(AsyncStorage)
    if (queue.length >= (this.config.maxSize ?? 50)) queue.shift()

    // Core's last scrub, as for a report sent at once (report-scrub.ts).
    const scrubbedReport = scrubReport(report as MushiReport) as unknown as Record<string, unknown>
    queue.push({ report: scrubbedReport, enqueuedAt: Date.now() })
    return this.persistQueue(AsyncStorage, queue).then(() => true, () => false)
  }

  async flush(): Promise<number> {
    const AsyncStorage = await loadAsyncStorageModule()
    if (!AsyncStorage) return 0

    const queue = await this.getQueue(AsyncStorage)
    if (!queue.length) return 0

    let flushed = 0
    const remaining: QueueItem[] = []

    for (const [i, item] of queue.entries()) {
      // Another project's report in the same app: its own queue sends it.
      const project = item.report.projectId
      if (typeof project === 'string' && project !== this.config.projectId) {
        remaining.push(item)
        continue
      }
      if (item.waitUntil && item.waitUntil > Date.now()) {
        remaining.push(item)
        continue
      }
      const outcome = await sendWithRetry(item, this.config)
      if (outcome === 'sent') {
        flushed++
        const reportId = (item.report as { id?: unknown }).id
        if (typeof reportId === 'string') {
          try {
            this.config.onSynced?.(reportId)
          } catch {
            // A host callback must never break the drain loop.
          }
        }
      } else if (outcome === 'refused') {
        // Keep it for a day, try it now and then, and send the others.
        const now = Date.now()
        item.refusedAt ??= now
        item.waitUntil = now + REFUSED_WAIT_MS
        if (now - item.refusedAt < REFUSED_MAX_AGE_MS) remaining.push(item)
      } else {
        // Keep this one and everything after it for the next flush.
        remaining.push(...queue.slice(i))
        break
      }
    }

    await this.persistQueue(AsyncStorage, remaining)
    return flushed
  }

  async size(): Promise<number> {
    const AsyncStorage = await loadAsyncStorageModule()
    if (!AsyncStorage) return 0
    const queue = await this.getQueue(AsyncStorage)
    return queue.length
  }

  private async persistQueue(storage: AsyncStorageLike, queue: QueueItem[]): Promise<void> {
    const plaintext = JSON.stringify(queue)
    const blob = await encryptQueueBlob(plaintext, this.config.secureStorage !== false)
    await storage.setItem(QUEUE_KEY, blob)
  }

  private async getQueue(storage: AsyncStorageLike): Promise<QueueItem[]> {
    try {
      let raw = await storage.getItem(QUEUE_KEY)
      if (!raw) {
        raw = await storage.getItem(LEGACY_QUEUE_KEY)
        if (raw) {
          await storage.removeItem(LEGACY_QUEUE_KEY)
        }
      }
      if (!raw) return []
      const plaintext = await decryptQueueBlob(raw, this.config.secureStorage !== false)
      return JSON.parse(plaintext) as QueueItem[]
    } catch {
      return []
    }
  }
}

interface SendContext {
  apiEndpoint: string
  apiKey: string
  projectId: string
  sdkPackage?: string
  sdkVersion?: string
  getUserToken?: () => string | null | undefined
  getUserId?: () => string | null | undefined
}

/** The identity a saved report goes with: only its own author's, read again on every try. */
function tokenFor(item: QueueItem, ctx: SendContext): string | null {
  return reportAuthorId(item.report) === (ctx.getUserId?.() ?? null) ? ctx.getUserToken?.() ?? null : null
}

async function sendWithRetry(item: QueueItem, ctx: SendContext): Promise<'sent' | 'refused' | 'failed'> {
  const internalKind: MushiInternalRequestKind = 'report-submit'
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await sendJson(`${ctx.apiEndpoint}/v1/reports`, {
        method: 'POST',
        headers: buildSdkIngestHeaders({ ...ctx, userToken: tokenFor(item, ctx), internalKind }),
        body: JSON.stringify(item.report),
        [MUSHI_INTERNAL_INIT_MARKER]: internalKind,
      } as Parameters<typeof sendJson>[1] & { [MUSHI_INTERNAL_INIT_MARKER]?: MushiInternalRequestKind })
      if (res.status !== 429 && res.status < 500) return res.ok ? 'sent' : refusedByHost(res) ? 'refused' : 'failed'
    } catch {
      // No answer: try again below.
    }
    if (attempt === 3) return 'failed'
    await sleep(Math.min(1000 * 2 ** attempt + Math.random() * 500, 10000))
  }
}

/** @internal Exported for unit tests — assert offline flush sends full SDK headers. */
export function buildOfflineFlushHeaders(ctx: SendContext): Record<string, string> {
  return buildSdkIngestHeaders({
    apiKey: ctx.apiKey,
    projectId: ctx.projectId,
    sdkPackage: ctx.sdkPackage,
    sdkVersion: ctx.sdkVersion,
    userToken: ctx.getUserToken?.() ?? null,
    internalKind: 'report-submit',
  })
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}
