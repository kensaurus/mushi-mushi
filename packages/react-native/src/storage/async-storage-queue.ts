import {
  buildSdkIngestHeaders,
  MUSHI_INTERNAL_INIT_MARKER,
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
// The waits of core's queue.ts.
const REFUSED_WAIT_MS = 10 * 60 * 1000
const REFUSED_MAX_AGE_MS = 24 * 60 * 60 * 1000
// React Native has no limit of its own on Android, and a send that never ends would stop every later one.
const SEND_LIMIT_MS = 60 * 1000
// The whole list is one stored value, a third longer once encrypted. On Android the app's own data
// shares 6 MB with it, and a value of about 2 MB can no longer be read.
const MAX_LIST_LENGTH = 1_000_000

/**
 * Shared by every queue in the app, as they share the stored list: changes to it run one after the
 * other, and an app's reports go out in one pass at a time, or one would arrive twice.
 */
let lastChange: Promise<unknown> = Promise.resolve()
const passes: Record<string, Promise<number> | undefined> = {}

interface QueueItem {
  report: Record<string, unknown>
  enqueuedAt: number
  /** When it was first answered 403, by the API or on the way to it (ADR 0155), and when to try it again. */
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

  async enqueue(report: object): Promise<boolean> {
    // False when nothing was stored: no AsyncStorage, a list that can not be read now, or encryption is installed and failed.
    // A picture that found no room is taken out of `report` as well, so that the caller can say so.
    // Core's last scrub, as for a report sent at once (report-scrub.ts).
    const scrubbedReport = scrubReport(report as MushiReport) as unknown as Record<string, unknown>
    const kept = await this.change((queue) => [
      ...queue.slice(queue.length < (this.config.maxSize ?? 50) ? 0 : 1),
      { report: scrubbedReport, enqueuedAt: Date.now() },
    ])
    // Not by assignment: an app may hand over a frozen report, and that throws after it was stored.
    if ((report as Partial<MushiReport>).screenshotDataUrl && !scrubbedReport.screenshotDataUrl) Reflect.set(report, 'screenshotDataUrl', undefined)
    return kept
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
      let plaintext = JSON.stringify(next)
      for (const { report } of next) {
        // Too long: the pictures go, oldest first. The words always stay.
        if (plaintext.length > MAX_LIST_LENGTH && report.screenshotDataUrl) {
          report.screenshotDataUrl = undefined
          plaintext = JSON.stringify(next)
        }
      }
      await AsyncStorage.setItem(QUEUE_KEY, await encryptQueueBlob(plaintext, this.config.secureStorage !== false))
      await AsyncStorage.removeItem(LEGACY_QUEUE_KEY)
      return true
    }).catch(() => false)
    lastChange = done
    return done
  }

  flush(): Promise<number> {
    // Sends what is stored. Asked again meanwhile, it gives the pass that is running.
    const { projectId } = this.config
    return (passes[projectId] ??= this.sendAll().catch(() => 0).finally(() => {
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
      // Keep it for a day, try it now and then, and send the others.
      item.waitUntil = now + REFUSED_WAIT_MS
      const keep = outcome === 'refused' && now - (item.refusedAt ??= now) < REFUSED_MAX_AGE_MS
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
    return this.getQueue(AsyncStorage).then((queue) => queue.length, () => 0)
  }

  private async getQueue(storage: AsyncStorageLike): Promise<QueueItem[]> {
    // Throws when the storage can not be read now, so that nobody writes over what is in it. A value
    // that will never be readable is given up, or nothing could be kept on this phone again.
    const read = (key: string) => storage.getItem(key).catch((err: unknown) => {
      if (/CursorWindow/.test(String(err))) return null // Android: the value is too long to read
      throw err
    })
    const raw = (await read(QUEUE_KEY)) || (await read(LEGACY_QUEUE_KEY))
    try {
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
      // From something on the way, or a key without the right scope: both can be put right.
      if (res.status === 403) return 'refused'
      if (res.status === 413 && item.report.screenshotDataUrl) {
        // Too large with its picture: the text alone.
        item.report.screenshotDataUrl = undefined
        continue
      }
      // These never change, however often it is sent. A key (401) and a quota (402) can be put right.
      if ([400, 413, 422].includes(res.status)) return 'never'
      if (res.status !== 429 && res.status < 500) return 'failed'
    } catch {
      // No answer: try again below.
    } finally {
      clearTimeout(timer)
    }
    if (attempt >= 3) return 'failed'
    await new Promise((resolve) => setTimeout(resolve, 1000 * 2 ** attempt + Math.random() * 500))
  }
}
