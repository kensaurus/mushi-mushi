import type { MushiApiClient, MushiOfflineConfig, MushiReport } from './types';
import { createLogger } from './logger';
import {
  encryptJson,
  decryptJson,
  isEncryptedPayload,
  type EncryptedPayload,
} from './queue-crypto';

const queueLog = createLogger({ scope: 'mushi:queue', level: 'warn' });

// Wave S1 / D-16: opaque at-rest wrapper. Each queue row is either:
//   - a legacy plaintext `MushiReport` (pre-encryption; still readable)
//   - an `EncryptedRecord` with a bare `id` (so count / delete can operate
//     without decrypting every row) plus the encrypted payload blob.
interface EncryptedRecord {
  id: string;
  queuedAt: string;
  payload: EncryptedPayload;
}

type StoredRow = MushiReport | EncryptedRecord;

const DB_NAME = 'mushi-mushi';
const STORE_NAME = 'offline-reports';
const DB_VERSION = 1;
const LS_KEY = 'mushi_offline_queue';
const BATCH_SIZE = 10;
const MAX_BACKOFF_MS = 60_000;
const AUTO_FLUSH_INTERVAL_MS = 30_000;
// A queued report that can never be delivered (corrupt payload, a permanently
// offline host, or a network layer that keeps rejecting the POST) must not
// loop forever — otherwise it hammers the API and floods the console on every
// flush tick and page load. Two independent give-up gates bound the retry
// surface:
//   - MAX_DELIVERY_ATTEMPTS: drop a row after this many transient failures.
//   - MAX_QUEUE_AGE_MS: hard backstop — evict any row older than this on the
//     next flush regardless of attempt count (also clears legacy rows that
//     predate the per-row attempt counter so they stop re-flushing).
const MAX_DELIVERY_ATTEMPTS = 8;
const MAX_QUEUE_AGE_MS = 24 * 60 * 60 * 1000;

export interface OfflineQueue {
  enqueue(report: MushiReport): Promise<void>;
  flush(client: MushiApiClient): Promise<{ sent: number; failed: number }>;
  size(): Promise<number>;
  clear(): Promise<void>;
  startAutoSync(client: MushiApiClient): void;
  stopAutoSync(): void;
}

type StorageBackend = 'indexeddb' | 'localstorage' | 'none';

export function createOfflineQueue(config: MushiOfflineConfig = {}): OfflineQueue {
  const { enabled = true, maxQueueSize = 50, syncOnReconnect = true, encryptAtRest = true } = config;

  let syncCleanup: (() => void) | null = null;
  let flushInterval: ReturnType<typeof setInterval> | null = null;
  // A rejected key (401): wait this long before the next pass, doubling to 30 min (UW-KEY).
  let keyWait = 0;
  let keyRetryAt = 0;
  let backendType: StorageBackend | null = null;
  // C5: flush() re-entrancy latch. `inFlight` is the pass currently running;
  // `followUp` is the single pass queued behind it for callers that arrived
  // while it was running. See flush() for the full rationale.
  let inFlight: Promise<{ sent: number; failed: number }> | null = null;
  let followUp: Promise<{ sent: number; failed: number }> | null = null;

  async function wrapForStorage(report: MushiReport): Promise<StoredRow> {
    const queuedAt = new Date().toISOString();
    if (!encryptAtRest) {
      return { ...report, queuedAt } as MushiReport;
    }
    try {
      const payload = await encryptJson(report);
      return { id: report.id, queuedAt, payload } satisfies EncryptedRecord;
    } catch (err) {
      // Encryption failure is non-fatal — queue integrity matters more than
      // at-rest confidentiality. We fall back to plaintext and warn.
      queueLog.warn('Offline queue: encryption failed, storing plaintext', { err: String(err) });
      return { ...report, queuedAt } as MushiReport;
    }
  }

  async function unwrapForSend(row: StoredRow): Promise<MushiReport | null> {
    if (isEncryptedRecord(row)) {
      try {
        return await decryptJson<MushiReport>(row.payload);
      } catch (err) {
        queueLog.warn('Offline queue: decrypt failed, dropping row', { err: String(err), id: row.id });
        return null;
      }
    }
    return row;
  }

  function isEncryptedRecord(row: StoredRow): row is EncryptedRecord {
    return !!(row as EncryptedRecord).payload && isEncryptedPayload((row as EncryptedRecord).payload);
  }

  // The delivery-attempt counter lives on the OUTER row (alongside `id` /
  // `queuedAt`), so it can be read and bumped for an encrypted record without
  // decrypting the payload.
  function rowAttempts(row: StoredRow): number {
    const n = (row as { attempts?: number }).attempts;
    return typeof n === 'number' && Number.isFinite(n) ? n : 0;
  }

  // True when a row has outlived MAX_QUEUE_AGE_MS. Rows without a parseable
  // `queuedAt` are never age-evicted here — the attempt counter is their gate.
  function isExpired(row: StoredRow, now: number): boolean {
    const queuedAt = (row as { queuedAt?: string }).queuedAt;
    if (!queuedAt) return false;
    const ts = Date.parse(queuedAt);
    if (Number.isNaN(ts)) return false;
    return now - ts > MAX_QUEUE_AGE_MS;
  }

  function detectBackend(): StorageBackend {
    if (backendType) return backendType;
    if (typeof indexedDB !== 'undefined') {
      backendType = 'indexeddb';
    } else if (typeof localStorage !== 'undefined') {
      backendType = 'localstorage';
    } else {
      backendType = 'none';
    }
    return backendType;
  }

  // --- IndexedDB backend ---

  function openDb(): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        // Broken WebView IndexedDB (Facebook/Instagram in-app browsers on
        // iOS) can fire upgradeneeded with a null `result`, or with a
        // versionchange transaction that has already aborted — reading
        // `objectStoreNames` then throws a TypeError and `createObjectStore`
        // throws InvalidStateError, both escaping as UNCAUGHT global errors
        // because this callback runs from IDB machinery, not our promise
        // chain. Guard + swallow: a failed upgrade surfaces through
        // onerror/onsuccess below and flips the backend to localStorage.
        try {
          const db = request.result;
          if (!db) return;
          if (!db.objectStoreNames.contains(STORE_NAME)) {
            db.createObjectStore(STORE_NAME, { keyPath: 'id' });
          }
        } catch {
          // fall through — handled by onerror / the onsuccess store check
        }
      };
      request.onsuccess = () => {
        const db = request.result;
        // If the upgrade was skipped/failed, the store may be missing —
        // using this DB later would throw NotFoundError mid-transaction.
        if (!db || !db.objectStoreNames.contains(STORE_NAME)) {
          backendType = 'localstorage';
          try {
            db?.close();
          } catch {
            // ignore
          }
          reject(new Error('queue object store unavailable'));
          return;
        }
        resolve(db);
      };
      request.onerror = () => {
        backendType = 'localstorage';
        reject(request.error);
      };
    });
  }

  async function idbEnqueue(report: MushiReport): Promise<void> {
    const db = await openDb();
    const row = await wrapForStorage(report);
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(row);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  async function idbGetAll(): Promise<StoredRow[]> {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const request = tx.objectStore(STORE_NAME).getAll();
      request.onsuccess = () => resolve(request.result as StoredRow[]);
      request.onerror = () => reject(request.error);
    });
  }

  async function idbDelete(id: string): Promise<void> {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  // Overwrite an existing row in place (keyed by `id`) — used to persist the
  // incremented attempt counter after a transient failure.
  async function idbPutRow(row: StoredRow): Promise<void> {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(row);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  async function idbSize(): Promise<number> {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const request = tx.objectStore(STORE_NAME).count();
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  async function idbClear(): Promise<void> {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  // --- localStorage fallback ---

  function lsRead(): StoredRow[] {
    try {
      const raw = localStorage.getItem(LS_KEY);
      return raw ? (JSON.parse(raw) as StoredRow[]) : [];
    } catch {
      return [];
    }
  }

  function lsWrite(rows: StoredRow[]): void {
    try {
      localStorage.setItem(LS_KEY, JSON.stringify(rows));
    } catch {
      // localStorage full or unavailable
    }
  }

  // Upsert by `id` so this matches the IndexedDB backend, whose `put` against
  // a `keyPath: 'id'` store replaces an existing row. A bare push let one
  // report id occupy two localStorage rows; lsUpdateRow only advances the
  // first, so the duplicate stayed at attempts 0 and re-flushed forever.
  async function lsEnqueue(report: MushiReport): Promise<void> {
    const rows = lsRead();
    const row = await wrapForStorage(report);
    const idx = rows.findIndex((r) => (r as { id: string }).id === report.id);
    if (idx >= 0) rows[idx] = row;
    else rows.push(row);
    lsWrite(rows);
  }

  function lsDelete(id: string): void {
    const rows = lsRead().filter((r) => r.id !== id);
    lsWrite(rows);
  }

  // Replace an existing row in place (matched by `id`) — used to persist the
  // incremented attempt counter after a transient failure.
  function lsUpdateRow(row: StoredRow): void {
    const rows = lsRead();
    const idx = rows.findIndex((r) => (r as { id: string }).id === (row as { id: string }).id);
    if (idx >= 0) {
      rows[idx] = row;
      lsWrite(rows);
    }
  }

  // --- Backend-aware row mutators ---
  //
  // A queue row lives in exactly one backend (chosen once per session by
  // detectBackend). We must NOT cross-write to the other backend on failure: a
  // row read from IndexedDB does not exist in localStorage, so an `lsDelete` /
  // `lsUpdateRow` fallback is a guaranteed silent no-op. The earlier
  // `catch { lsUpdateRow(row) }` form meant a failed IndexedDB attempt-counter
  // write never persisted, so the row re-flushed forever (bypassing
  // MAX_DELIVERY_ATTEMPTS) until the 24h age sweep — see Sentry 14751132/0.

  // Remove a row from the active backend. A failure is non-fatal: the row
  // survives to the next flush, where the MAX_QUEUE_AGE_MS sweep is the
  // backstop. No cross-backend fallback (see note above).
  async function removeRow(backend: StorageBackend, rowId: string): Promise<void> {
    try {
      if (backend === 'indexeddb') await idbDelete(rowId);
      else lsDelete(rowId);
    } catch (err) {
      queueLog.debug('Offline queue: row removal failed (will age out)', {
        id: rowId,
        err: String(err),
      });
    }
  }

  // Persist a row in place to save its bumped attempt counter. Returns false
  // when the write could not land, so the caller can give up on the row rather
  // than loop forever on a counter that never advances. No cross-backend
  // fallback (see note above).
  async function persistRow(backend: StorageBackend, row: StoredRow): Promise<boolean> {
    try {
      if (backend === 'indexeddb') await idbPutRow(row);
      else lsUpdateRow(row);
      return true;
    } catch (err) {
      queueLog.debug('Offline queue: row persist failed', {
        id: (row as { id: string }).id,
        err: String(err),
      });
      return false;
    }
  }

  // --- Backend resolution (single source of truth) ---
  //
  // H24: enqueue and flush each decided independently which store they were
  // touching. When an IndexedDB call failed, enqueue flipped the session to
  // localStorage while flush kept the 'indexeddb' value it had captured — so
  // flush read its rows out of localStorage but issued the matching delete
  // against IndexedDB. The delete silently no-opped and the row was orphaned
  // in localStorage until the 24h age sweep. Both paths now go through these
  // two helpers, which return the backend that actually served the call so a
  // caller always mutates the store it read from.

  /** Read every queued row, reporting which store served the read. */
  async function readRows(): Promise<{ backend: StorageBackend; rows: StoredRow[] }> {
    const backend = detectBackend();
    if (backend === 'none') return { backend, rows: [] };
    if (backend === 'indexeddb') {
      try {
        return { backend, rows: await idbGetAll() };
      } catch {
        backendType = 'localstorage';
      }
    }
    return { backend: 'localstorage', rows: lsRead() };
  }

  /** Persist a new row, reporting which store accepted it. */
  async function writeRow(report: MushiReport): Promise<StorageBackend> {
    const backend = detectBackend();
    // No storage at all (SSR, a locked-down webview): there is nowhere to put
    // the row. Bail before the localStorage path, whose every step throws and
    // is swallowed — including at-rest encryption, which needs IndexedDB for
    // its key and so warns on each enqueue about falling back to plaintext.
    if (backend === 'none') {
      queueLog.debug('Offline queue: no storage backend, dropping report', { id: report.id });
      return backend;
    }
    if (backend === 'indexeddb') {
      try {
        await idbEnqueue(report);
        return backend;
      } catch {
        backendType = 'localstorage';
      }
    }
    await lsEnqueue(report);
    return 'localstorage';
  }

  // --- Unified interface ---

  async function enqueue(report: MushiReport): Promise<void> {
    if (!enabled) return;

    const currentSize = await size();
    if (currentSize >= maxQueueSize) {
      queueLog.warn('Offline queue full — dropping report', { maxQueueSize });
      return;
    }

    await writeRow(report);
  }

  function getBackoffDelay(attempt: number): number {
    return Math.min(1000 * 2 ** attempt + Math.random() * 500, MAX_BACKOFF_MS);
  }

  function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  // One delivery pass. Never call this directly — go through flush(), which
  // serialises passes so two of them can't drain the same rows (C5).
  async function runFlush(client: MushiApiClient): Promise<{ sent: number; failed: number }> {
    if (Date.now() < keyRetryAt) return { sent: 0, failed: 0 };
    const { backend, rows: storedRows } = await readRows();
    let rows = storedRows;

    // Backstop: evict any row that has outlived MAX_QUEUE_AGE_MS before we
    // spend a network attempt on it. This sweeps the whole queue (IndexedDB
    // getAll() is key-ordered, not FIFO, so a stale row may not be in the
    // batch window) and clears legacy rows that predate the attempt counter so
    // they can't re-flush forever on every page load.
    const now = Date.now();
    const fresh: StoredRow[] = [];
    for (const row of rows) {
      if (isExpired(row, now)) {
        const rowId = (row as { id: string }).id;
        await removeRow(backend, rowId);
        queueLog.debug('Offline queue: evicting stale report', { id: rowId });
      } else {
        fresh.push(row);
      }
    }
    rows = fresh;

    const batch = rows.slice(0, BATCH_SIZE);
    let sent = 0;
    let failed = 0;

    for (let i = 0; i < batch.length; i++) {
      const row = batch[i];
      const rowId = (row as { id: string }).id;
      const report = await unwrapForSend(row);

      if (!report) {
        // Undecryptable row — drop so it doesn't re-poison the queue forever.
        await removeRow(backend, rowId);
        failed++;
        continue;
      }

      const result = await client.submitReport(report);

      if (result.ok) {
        keyWait = 0;
        await removeRow(backend, rowId);
        sent++;
        continue;
      }

      failed++;

      // A circuit-breaker fast-fail never reached the network, so it must not
      // be charged against MAX_DELIVERY_ATTEMPTS — that would discard reports
      // with zero delivery attempts. Now that sustained rate limiting trips
      // the breaker (H17) this response is common, so the carve-out matters.
      // Stop the pass too: every remaining row would fast-fail identically,
      // and walking them only burns backoff sleeps against a known-down
      // endpoint.
      if (result.error?.code === 'CIRCUIT_OPEN') {
        queueLog.debug('Offline queue: circuit open, deferring the rest of the batch', {
          id: rowId,
          remaining: batch.length - i,
        });
        break;
      }

      // A revoked or changed key (401): every row fails the same way until the page has a valid
      // key, so keep them all (no attempt charged), stop the pass and wait longer each time. It
      // used to drop them: a key rotation silently lost every report sent meanwhile (UW-KEY).
      if (result.error?.status === 401 || result.error?.code === 'HTTP_401') {
        keyWait = Math.min(keyWait * 2 || 60_000, 1_800_000);
        keyRetryAt = Date.now() + keyWait;
        break;
      }

      // Permanent failures are dropped, never retried:
      // - 403: a mis-scoped key never succeeds on retry
      //   (api-client and the live submit paths already drop these instead of
      //   queueing). The server's code (INVALID_API_KEY, INSUFFICIENT_SCOPE, …)
      //   replaces HTTP_4xx, so match the status as well.
      // - PAYLOAD_TOO_LARGE: a payload over the size guard never shrinks on its
      //   own; retrying re-serialises the multi-MB body every sync tick and
      //   wedges the queue (it matches neither permanent nor transient
      //   otherwise). SERIALIZE_FAILED (circular ref) is likewise unrecoverable.
      // These notes sit above the statement, not inside the expression: the
      // unminified bundle keeps in-expression comments and ships them (size-limit).
      const permanent =
        result.error?.code === 'HTTP_400' ||
        result.error?.status === 403 ||
        result.error?.code === 'HTTP_403' ||
        result.error?.code === 'HTTP_413' ||
        result.error?.code === 'HTTP_422' ||
        result.error?.code === 'INGEST_ERROR' ||
        result.error?.code === 'VALIDATION_ERROR' ||
        result.error?.code === 'PAYLOAD_TOO_LARGE' ||
        result.error?.code === 'SERIALIZE_FAILED' ||
        (typeof result.error?.message === 'string' &&
          /invalid payload|description must be at least|validation/i.test(
            result.error.message,
          ));
      const transient =
        !permanent &&
        (result.error?.code === 'NETWORK_ERROR' ||
          result.error?.code === 'HTTP_429' ||
          result.error?.code === 'HTTP_502' ||
          result.error?.code === 'HTTP_503' ||
          result.error?.code === 'HTTP_504' ||
          (typeof result.error?.code === 'string' && result.error.code.startsWith('HTTP_5')));
      if (permanent) {
        await removeRow(backend, rowId);
      } else {
        // Every non-permanent outcome runs the attempt counter — the codes
        // we recognise as transient and the ones we don't, alike. An
        // unrecognised code used to match neither branch, so its row kept
        // its initial attempt count and retried forever, sailing past
        // MAX_DELIVERY_ATTEMPTS until the 24h age sweep caught it.
        //
        // Bump the per-row counter and give up once it crosses the ceiling,
        // so a report the network keeps rejecting eventually leaves the
        // queue instead of retrying on every flush + page load.
        const nextAttempts = rowAttempts(row) + 1;
        if (nextAttempts >= MAX_DELIVERY_ATTEMPTS) {
          await removeRow(backend, rowId);
          queueLog.warn('Offline queue: giving up on report after repeated failures', {
            id: rowId,
            attempts: nextAttempts,
            code: result.error?.code,
          });
        } else {
          (row as { attempts?: number }).attempts = nextAttempts;
          const persisted = await persistRow(backend, row);
          if (persisted) {
            queueLog.debug('Offline queue: delivery failed, will retry', {
              id: rowId,
              attempts: nextAttempts,
              code: result.error?.code,
              classified: transient ? 'transient' : 'unclassified',
            });
          } else {
            // The bumped counter could not be saved (e.g. an IndexedDB write
            // failure). Leaving the row would re-flush it forever with a
            // counter that never advances, defeating MAX_DELIVERY_ATTEMPTS —
            // so drop it now rather than wait 24h for the age sweep.
            await removeRow(backend, rowId);
            queueLog.warn('Offline queue: dropping report (attempt counter unpersistable)', {
              id: rowId,
              code: result.error?.code,
            });
          }
        }
      }

      if (i < batch.length - 1) {
        await sleep(getBackoffDelay(i));
      }
    }

    return { sent, failed };
  }

  // C5: flush() is triggered from several places that can overlap — the 30s
  // auto-sync timer, the `online` listener, the page-visibility handlers in
  // the web and react-native packages, and the SDK boot path. Two passes that
  // start before either has deleted its rows read the same batch and submit
  // every queued report twice. So passes are serialised: the first caller
  // starts one, and everyone who arrives while it runs shares a single
  // follow-up pass — enough for reports enqueued mid-flush to go out promptly,
  // without ever running two passes at once.
  function flush(client: MushiApiClient): Promise<{ sent: number; failed: number }> {
    if (!enabled) return Promise.resolve({ sent: 0, failed: 0 });

    if (inFlight) {
      if (!followUp) {
        followUp = inFlight
          // A rejected pass must not sink the follow-up — it has its own run.
          .catch(() => undefined)
          .then(() => {
            followUp = null;
            return flush(client);
          });
      }
      return followUp;
    }

    const pass = runFlush(client).finally(() => {
      if (inFlight === pass) inFlight = null;
    });
    inFlight = pass;
    return pass;
  }

  async function size(): Promise<number> {
    const backend = detectBackend();
    if (backend === 'indexeddb') {
      try {
        return await idbSize();
      } catch {
        // Same fallback as readRows: an IndexedDB failure moves the session to
        // localStorage so later reads and writes agree on where rows live.
        backendType = 'localstorage';
      }
    }
    return lsRead().length;
  }

  async function clear(): Promise<void> {
    const backend = detectBackend();
    if (backend === 'indexeddb') {
      try {
        await idbClear();
      } catch {
        // fall through
      }
    }
    try {
      localStorage.removeItem(LS_KEY);
    } catch {
      // unavailable
    }
  }

  function startAutoSync(client: MushiApiClient): void {
    if (!enabled || !syncOnReconnect || typeof window === 'undefined') return;
    // Re-entrancy guard: if already running, stop first to prevent leaking
    // the prior online listener and interval.
    if (syncCleanup) stopAutoSync();

    const tryFlush = () => {
      if (navigator.onLine) {
        flush(client).catch((err) => {
          queueLog.warn('Offline queue auto-flush failed', { err: String(err) });
        });
      }
    };

    window.addEventListener('online', tryFlush);
    flushInterval = setInterval(() => {
      void size().then((n) => {
        if (n > 0) tryFlush();
      });
    }, AUTO_FLUSH_INTERVAL_MS);
    syncCleanup = () => {
      window.removeEventListener('online', tryFlush);
      if (flushInterval) {
        clearInterval(flushInterval);
        flushInterval = null;
      }
    };
  }

  function stopAutoSync(): void {
    syncCleanup?.();
    syncCleanup = null;
  }

  return { enqueue, flush, size, clear, startAutoSync, stopAutoSync };
}
