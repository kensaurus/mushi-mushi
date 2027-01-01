import type { MushiApiClient, MushiOfflineConfig, MushiReport } from './types';
import { createLogger } from './logger';
import { scrubReport } from './report-scrub';
import {
  encryptJson,
  decryptJson,
  getOfflineQueueKey,
  isEncryptedPayload,
  inStore,
  openStore,
  type EncryptedPayload,
} from './queue-crypto';

const queueLog = createLogger({ scope: 'mushi:queue', level: 'warn' });

// Wave S1 / D-16: opaque at-rest wrapper. Each queue row is either:
//   - a legacy plaintext `MushiReport` (pre-encryption; still readable)
//   - an `EncryptedRecord` with a bare `id` (so count / delete can operate
//     without decrypting every row) plus the encrypted payload blob.
interface EncryptedRecord {
  id: string;
  /** Missing on rows an older version saved: the project is then read from the report. */
  projectId?: string;
  queuedAt: string;
  payload: EncryptedPayload;
}

type StoredRow = MushiReport | EncryptedRecord;

/** What the queue notes on a row: failed tries, the time it must not be tried before, and the last wait after an outage. */
interface Waiting {
  attempts?: number;
  queuedAt?: string;
  waitUntil?: number;
  wait?: number;
}

const DB_NAME = 'mushi-mushi';
const STORE_NAME = 'offline-reports';
const LS_KEY = 'mushi_offline_queue';
const BATCH_SIZE = 10;
const MAX_BACKOFF_MS = 60_000;
const AUTO_FLUSH_INTERVAL_MS = 30_000;
// A report must not be tried forever, and must not be lost because the server had
// a bad hour. So what ends a row depends on what went wrong:
//   - The server was down or busy, or nothing answered: only
//     MAX_QUEUE_AGE_MS ends it. The tries get further apart (nextWait), so an
//     open page neither floods its console nor holds a returning server down.
//   - An answer nobody planned for: MAX_DELIVERY_ATTEMPTS of them.
//   - The server will never take it: dropped at once (`permanent`, in runFlush).
const MAX_DELIVERY_ATTEMPTS = 8;
const MAX_QUEUE_AGE_MS = 24 * 60 * 60 * 1000;
// A report that was not accepted on the way to the API: wait this long before the next try.
const HOST_REFUSED_WAIT_MS = 10 * 60 * 1000;

export interface OfflineQueue {
  /** False when the report was not stored: the queue is off or full, there is no storage, or it could not be encrypted. */
  enqueue(report: MushiReport): Promise<boolean>;
  flush(client: MushiApiClient): Promise<{ sent: number; failed: number }>;
  size(): Promise<number>;
  clear(): Promise<void>;
  startAutoSync(client: MushiApiClient): void;
  stopAutoSync(): void;
}

type StorageBackend = 'indexeddb' | 'localstorage' | 'none';

/** One minute, then twice the last wait, up to half an hour. */
const nextWait = (last = 0) => Math.min(last * 2 || 60_000, 1_800_000);
/** Between half the wait and all of it, so that all the open pages don't come back at the same moment. */
const spread = (wait: number) => wait * (0.5 + Math.random() / 2);

/** @param projectId The app's own project: two apps on one origin share the store, never their reports. */
export function createOfflineQueue(config: MushiOfflineConfig = {}, projectId?: string): OfflineQueue {
  const { enabled = true, maxQueueSize = 50, syncOnReconnect = true, encryptAtRest = true } = config;

  let syncCleanup: (() => void) | null = null;
  let flushInterval: ReturnType<typeof setInterval> | null = null;
  // A rejected key (401, 403; UW-KEY) or an outage: wait this long before the next pass, longer each time.
  let passWait = 0;
  let nextPassAt = 0;
  const lost = new Set<string>();
  let backendType: StorageBackend | null = null;
  // C5: flush() re-entrancy latch. `inFlight` is the pass currently running;
  // `followUp` is the single pass queued behind it for callers that arrived
  // while it was running. See flush() for the full rationale.
  let inFlight: Promise<{ sent: number; failed: number }> | null = null;
  let followUp: Promise<{ sent: number; failed: number }> | null = null;

  /**
   * The row to store, or null when it must not be stored. A report that cannot
   * be encrypted is not kept in plain text: the caller says it was not sent, and
   * the person still has their text. Plain storage happens only when the host
   * turned encryption off itself (`offline.encryptAtRest: false`).
   */
  async function wrapForStorage(report: MushiReport): Promise<StoredRow | null> {
    const queuedAt = new Date().toISOString();
    if (!encryptAtRest) {
      return { ...report, queuedAt } as MushiReport;
    }
    try {
      const payload = await encryptJson(report);
      return { id: report.id, projectId: report.projectId, queuedAt, payload } satisfies EncryptedRecord;
    } catch (err) {
      queueLog.warn('Offline queue: the report could not be encrypted, so it was not stored', { err: String(err) });
      return null;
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

  function isOwn(row: { projectId?: string }): boolean {
    return !projectId || !row.projectId || row.projectId === projectId;
  }

  // True when a row has outlived MAX_QUEUE_AGE_MS. Rows without a parseable
  // `queuedAt` are never age-evicted here — the attempt counter is their gate.
  function isExpired(row: StoredRow, now: number): boolean {
    // Not a date: NaN, and nothing is greater than that.
    return now - Date.parse((row as { queuedAt?: string }).queuedAt ?? '') > MAX_QUEUE_AGE_MS;
  }

  function detectBackend(): StorageBackend {
    if (backendType) return backendType;
    return (backendType =
      typeof indexedDB !== 'undefined' ? 'indexeddb' : typeof localStorage !== 'undefined' ? 'localstorage' : 'none');
  }

  // --- IndexedDB backend ---

  function openDb(): Promise<IDBDatabase> {
    return openStore(DB_NAME, STORE_NAME, { keyPath: 'id' }).catch((err) => {
      backendType = 'localstorage';
      throw err;
    });
  }

  async function idb<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
    return inStore(await openDb(), STORE_NAME, mode, work);
  }

  // --- localStorage fallback ---

  function lsRead(): StoredRow[] {
    try {
      return JSON.parse(localStorage.getItem(LS_KEY) || '[]') as StoredRow[];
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
  async function lsEnqueue(report: MushiReport): Promise<boolean> {
    const rows = lsRead();
    const row = await wrapForStorage(report);
    if (!row) return false;
    const idx = rows.findIndex((r) => (r as { id: string }).id === report.id);
    if (idx >= 0) rows[idx] = row;
    else rows.push(row);
    lsWrite(rows);
    return true;
  }

  function lsDelete(id: string): void {
    lsWrite(lsRead().filter((r) => r.id !== id));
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
      if (backend === 'indexeddb') await idb('readwrite', (store) => store.delete(rowId));
      else lsDelete(rowId);
    } catch (err) {
      queueLog.debug('Offline queue: row removal failed (will age out)', { id: rowId, err: String(err) });
    }
  }

  // Persist a row in place to save its bumped attempt counter. Returns false
  // when the write could not land, so the caller can give up on the row rather
  // than loop forever on a counter that never advances. No cross-backend
  // fallback (see note above).
  async function persistRow(backend: StorageBackend, row: StoredRow): Promise<boolean> {
    try {
      if (backend === 'indexeddb') await idb('readwrite', (store) => store.put(row));
      else lsUpdateRow(row);
      return true;
    } catch (err) {
      queueLog.debug('Offline queue: row persist failed', { id: row.id, err: String(err) });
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
        return { backend, rows: await idb<StoredRow[]>('readonly', (store) => store.getAll()) };
      } catch {
        backendType = 'localstorage';
      }
    }
    return { backend: 'localstorage', rows: lsRead() };
  }

  /** Persist a new row. False when nothing was stored. */
  async function writeRow(report: MushiReport): Promise<boolean> {
    const backend = detectBackend();
    // No storage at all (SSR, a locked-down webview): there is nowhere to put
    // the row. Bail before the localStorage path, whose every step throws and
    // is swallowed — including at-rest encryption, which needs IndexedDB for
    // its key and so warns on each enqueue about falling back to plaintext.
    if (backend === 'none') {
      queueLog.debug('Offline queue: no storage backend, dropping report', { id: report.id });
      return false;
    }
    if (backend === 'indexeddb') {
      const row = await wrapForStorage(report);
      // Not encryptable here means not encryptable in localStorage either.
      if (!row) return false;
      try {
        await idb('readwrite', (store) => store.put(row));
        return true;
      } catch {
        backendType = 'localstorage';
      }
    }
    return lsEnqueue(report);
  }

  // --- Unified interface ---

  async function enqueue(report: MushiReport): Promise<boolean> {
    if (!enabled) return false;

    if ((await size()) >= maxQueueSize) {
      queueLog.warn('Offline queue full — dropping report', { maxQueueSize });
      return false;
    }

    // Scrubbed before it is stored, also when stored encrypted (report-scrub.ts).
    return writeRow(scrubReport(report));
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
    if (Date.now() < nextPassAt) return { sent: 0, failed: 0 };
    const { backend, rows } = await readRows();

    // Backstop: evict any row that has outlived MAX_QUEUE_AGE_MS before we
    // spend a network attempt on it. This sweeps the whole queue (IndexedDB
    // getAll() is key-ordered, not FIFO, so a stale row may not be in the
    // batch window) and clears legacy rows that predate the attempt counter so
    // they can't re-flush forever on every page load.
    const now = Date.now();
    for (const row of rows.filter((row) => isExpired(row, now))) {
      const { id } = row as { id: string };
      await removeRow(backend, id);
      // Said out loud: this report is lost. Once: a store that cannot delete shows the row in every pass.
      if (!lost.has(id)) queueLog.warn('Offline queue: giving up on report after 24 hours', { id });
      lost.add(id);
    }

    // Sorted, because an outage ends the pass: if one report alone causes it, the others must come before it next time.
    const batch = rows
      .filter((row) => isOwn(row) && !isExpired(row, now) && !((row as Waiting).waitUntil! > now))
      .sort((a, b) => ((a as Waiting).wait ?? 0) - ((b as Waiting).wait ?? 0))
      .slice(0, BATCH_SIZE);
    let sent = 0;
    let failed = 0;

    // The key cannot be read just now: every row would look broken and be deleted. Next time.
    if (batch.some(isEncryptedRecord) && !(await getOfflineQueueKey().catch(() => null))) return { sent, failed };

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

      // Another app's row, saved by an older version: label it, and its own queue sends it.
      if (!isOwn(report)) {
        (row as EncryptedRecord).projectId = report.projectId;
        await persistRow(backend, row);
        continue;
      }

      let result = await client.submitReport(report, true);
      // Too large with its picture or recording: the words alone. One saved offline was never measured.
      if (
        (report.screenshotDataUrl || report.replayEvents) &&
        /413|TOO_LARGE/.test(`${result.error?.status} ${result.error?.code}`)
      ) {
        result = await client.submitReport({ ...report, screenshotDataUrl: undefined, replayEvents: undefined }, true);
      }
      const { code = '', status, message } = result.error ?? {};
      // The HTTP status, also when only the code names it (HTTP_503). NaN, equal to nothing: there was none.
      const http = status ?? Number(code.slice(5));

      if (result.ok) {
        passWait = 0;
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
      if (code === 'CIRCUIT_OPEN') {
        queueLog.debug('Offline queue: circuit open, deferring the rest of the batch', {
          id: rowId,
          remaining: batch.length - i,
        });
        break;
      }

      // Not accepted on the way (ADR 0155), or a key that may not send reports (403): the report
      // is fine, and both can be put right. Not charged as a try, and this one waits, also on the
      // next page; only MAX_QUEUE_AGE_MS ends it.
      const mayNotSend = http === 403;
      if (mayNotSend || code === 'HOST_REFUSED') {
        (row as Waiting).waitUntil = Date.now() + HOST_REFUSED_WAIT_MS;
        await persistRow(backend, row);
        // Refused on the way: that may be about this report alone, so the others go on.
        if (!mayNotSend) continue;
      }

      // A revoked or changed key (401), or one that may not send (403): every row fails the same
      // way until that is put right, and each try uploads the whole report. So keep them all (no
      // attempt charged), stop the pass and wait longer each time. It used to drop them: a key
      // rotation silently lost every report sent meanwhile (UW-KEY).
      if (mayNotSend || http === 401) {
        passWait = nextWait(passWait);
        nextPassAt = Date.now() + passWait;
        break;
      }

      // The server's trouble, not the report's: 5xx, too slow (408), too busy (429), or no answer at
      // all. Before `permanent`: a 5xx says nothing about the report, whatever code came with it.
      if (http >= 500 || http === 408 || http === 429 || code === 'NETWORK_ERROR') {
        const waiting = row as Waiting;
        waiting.wait = nextWait(waiting.wait);
        // An answer: this report waits on the next page too. No answer may have been this person's
        // own connection, so the next page tries it again at once.
        if (code !== 'NETWORK_ERROR') waiting.waitUntil = Date.now() + spread(waiting.wait);
        // Only its age ends it, so it must have one.
        waiting.queuedAt ||= new Date().toISOString();
        await persistRow(backend, row);
        passWait = nextWait(passWait);
        nextPassAt = Date.now() + spread(passWait);
        break;
      }

      // Permanent failures are dropped, never retried:
      // - PAYLOAD_TOO_LARGE: a payload over the size guard never shrinks on its
      //   own; retrying re-serialises the multi-MB body every sync tick and
      //   wedges the queue (it matches neither permanent nor transient
      //   otherwise). SERIALIZE_FAILED (circular ref) is likewise unrecoverable.
      // These notes sit above the statement, not inside the expression: the
      // unminified bundle keeps in-expression comments and ships them (size-limit).
      const permanent =
        [400, 413, 422].includes(http) ||
        /^((INGEST|VALIDATION)_ERROR|PAYLOAD_TOO_LARGE|SERIALIZE_FAILED)$/.test(code) ||
        /invalid payload|description must be at least|validation/i.test(message ?? '');
      if (permanent) {
        await removeRow(backend, rowId);
      } else {
        // An answer none of the cases above knows. Bump the per-row counter
        // and give up once it crosses the ceiling, so the report leaves the
        // queue instead of retrying on every flush + page load. The same when
        // the bumped counter cannot be saved (e.g. an IndexedDB write failure):
        // the row would re-flush forever with a counter that never advances.
        // The counter lives on the outer row, so an encrypted one is counted without decrypting it.
        const attempts = (Number((row as Waiting).attempts) || 0) + 1;
        (row as Waiting).attempts = attempts;
        if (attempts >= MAX_DELIVERY_ATTEMPTS || !(await persistRow(backend, row))) {
          await removeRow(backend, rowId);
          queueLog.warn('Offline queue: giving up on report after repeated failures', { id: rowId, attempts, code });
        } else {
          queueLog.debug('Offline queue: delivery failed, will retry', { id: rowId, attempts, code });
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
    return (await readRows()).rows.filter(isOwn).length;
  }

  async function clear(): Promise<void> {
    const { backend, rows } = await readRows();
    for (const row of rows.filter(isOwn)) await removeRow(backend, (row as { id: string }).id);
  }

  function startAutoSync(client: MushiApiClient): void {
    if (!enabled || !syncOnReconnect || typeof window === 'undefined') return;
    // Re-entrancy guard: if already running, stop first to prevent leaking
    // the prior online listener and interval.
    if (syncCleanup) stopAutoSync();

    // Back online: don't sit out a wait that came from having no connection.
    const onOnline = () => {
      passWait = nextPassAt = 0;
      tryFlush();
    };
    const tryFlush = () => {
      if (navigator.onLine) {
        flush(client).catch((err) => {
          queueLog.warn('Offline queue auto-flush failed', { err: String(err) });
        });
      }
    };

    window.addEventListener('online', onOnline);
    flushInterval = setInterval(() => {
      void size().then((n) => {
        if (n > 0) tryFlush();
      });
    }, AUTO_FLUSH_INTERVAL_MS);
    syncCleanup = () => {
      window.removeEventListener('online', onOnline);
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
