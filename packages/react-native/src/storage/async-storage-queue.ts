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
// React Native has no limit of its own on Android, and a send that never ends would stop every later one.
const SEND_LIMIT_MS = 60 * 1000

/**
 * Shared by every queue in the app, as they share the stored list: changes to it run one after the
 * other, and an app's reports go out in one pass at a time, or one would arrive twice.
 */
let lastChange: Promise<unknown> = Promise.resolve()
const passes: Record<string, Promise<number> | undefined> = {}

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
  enqueue(report: object): Promise<boolean> {
    // Core's last scrub, as for a report sent at once (report-scrub.ts).
    const scrubbedReport = scrubReport(report as MushiReport) as unknown as Record<string, unknown>
    return this.change((queue) => [
      ...queue.slice(queue.length < (this.config.maxSize ?? 50) ? 0 : 1),
      { report: scrubbedReport, enqueuedAt: Date.now() },
    ])
  }

  private change(edit: (queue: QueueItem[]) => QueueItem[]): Promise<boolean> {
    // Changes the list as it is stored now. False when that failed.
    const done = lastChange.then(async () => {
      const AsyncStorage = await loadAsyncStorageModule()
      if (!AsyncStorage) return false
      const stored = await this.getQueue(AsyncStorage)
      const next = edit(stored)
      // Nothing to take out, or a list that could not be read just now: writing would empty it.
      if (!stored.length && !next.length) return false
      await AsyncStorage.setItem(QUEUE_KEY, await encryptQueueBlob(JSON.stringify(next), this.config.secureStorage !== false))
      await AsyncStorage.removeItem(LEGACY_QUEUE_KEY)
      return true
    }).catch(() => false)
    lastChange = done
    return done
  }

  /** Sends what is stored. Asked again meanwhile, it gives the pass that is running. */
  flush(): Promise<number> {
    const { projectId } = this.config
    return (passes[projectId] ??= this.sendAll().finally(() => {
      passes[projectId] = undefined
    }))
  }

  private async sendAll(): Promise<number> {
    const AsyncStorage = await loadAsyncStorageModule()
    if (!AsyncStorage) return 0
    let flushed = 0
    for (const item of await this.getQueue(AsyncStorage)) {
      const { id, projectId } = item.report
      // Another project's report in the same app: its own queue sends it.
      if (typeof projectId === 'string' && projectId !== this.config.projectId) continue
      const now = Date.now()
      if (item.waitUntil && item.waitUntil > now) continue
      const outcome = await sendWithRetry(item, this.config)
      // Keep this one and everything after it for the next flush.
      if (outcome === 'failed') break
      const refused = outcome === 'refused'
      if (refused) {
        // Keep it for a day, try it now and then, and send the others.
        item.refusedAt ??= now
        item.waitUntil = now + REFUSED_WAIT_MS
      }
      const keep = refused && now - item.refusedAt! < REFUSED_MAX_AGE_MS
      // Only this one: a report saved in the meantime stays.
      await this.change((queue) => queue.flatMap((q) => (q.report.id !== id ? q : keep ? item : [])))
      if (outcome === 'sent') {
        flushed++
        try {
          this.config.onSynced?.(id as string)
        } catch {
          // A host callback must never break the drain loop.
        }
      }
    }
    return flushed
  }

  async size(): Promise<number> {
    const AsyncStorage = await loadAsyncStorageModule()
    if (!AsyncStorage) return 0
    const queue = await this.getQueue(AsyncStorage)
    return queue.length
  }

  private async getQueue(storage: AsyncStorageLike): Promise<QueueItem[]> {
    try {
      const raw = (await storage.getItem(QUEUE_KEY)) || (await storage.getItem(LEGACY_QUEUE_KEY))
      return raw ? (JSON.parse(await decryptQueueBlob(raw, this.config.secureStorage !== false)) as QueueItem[]) : []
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

async function sendWithRetry(item: QueueItem, ctx: SendContext): Promise<'sent' | 'refused' | 'never' | 'failed'> {
  const internalKind: MushiInternalRequestKind = 'report-submit'
  for (let attempt = 0; ; attempt++) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), SEND_LIMIT_MS)
    try {
      const res = await sendJson(`${ctx.apiEndpoint}/v1/reports`, {
        method: 'POST',
        headers: buildSdkIngestHeaders({ ...ctx, userToken: tokenFor(item, ctx), internalKind }),
        body: JSON.stringify(item.report),
        signal: controller.signal,
        [MUSHI_INTERNAL_INIT_MARKER]: internalKind,
      } as Parameters<typeof sendJson>[1] & { [MUSHI_INTERNAL_INIT_MARKER]?: MushiInternalRequestKind })
      if (res.ok) return 'sent'
      if (refusedByHost(res)) return 'refused'
      if (res.status === 413 && item.report.screenshotDataUrl) {
        // Too large with its picture: the text alone.
        item.report.screenshotDataUrl = undefined
        continue
      }
      // As in core's queue.ts: these never change, however often it is sent. A key (401) and a
      // quota (402) can be put right.
      if ([400, 403, 413, 422].includes(res.status)) return 'never'
      if (res.status !== 429 && res.status < 500) return 'failed'
    } catch {
      // No answer: try again below.
    } finally {
      clearTimeout(timer)
    }
    if (attempt >= 3) return 'failed'
    await sleep(Math.min(1000 * 2 ** attempt + Math.random() * 500, 10000))
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}
