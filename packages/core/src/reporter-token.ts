/**
 * FILE: reporter-token.ts
 * PURPOSE: Stable, project-scoped anonymous reporter identity for the My Reports inbox.
 *
 * OVERVIEW:
 * - Each Mushi project gets its own localStorage key so multi-project hosts on the
 *   same origin (e.g. kensaur.us/glot-it vs /other-app) never share a token.
 * - One-time migration copies the legacy global `mushi_reporter_token` into the
 *   first projectId requested, preserving existing inbox history for that project.
 * - The token opens the reporter's own reports, so it belongs to one person: it
 *   is replaced on sign-out and when another person signs in on this browser.
 *
 * - A run starts "not confirmed" while a mark of the last person is stored here.
 *   Until a sign-in names that person, every call gets a token for this run only,
 *   so a person who has not signed in never opens the last person's reports.
 *
 * USAGE:
 * - `getReporterToken(projectId)` is the one accessor: from web/RN/Capacitor SDK
 *   before submit or inbox calls. Nothing else reads the stored token.
 */

import { sha256Hex } from './digest';

const LEGACY_STORAGE_KEY = 'mushi_reporter_token';

function storageKey(projectId: string): string {
  return `mushi:reporter-token:${projectId}`;
}

function generateToken(): string {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) {
    return `mushi_${crypto.randomUUID()}`;
  }

  const bytes = new Uint8Array(16);
  if (typeof crypto !== 'undefined') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }

  const hex = Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  return `mushi_${hex}`;
}

function readStoredToken(key: string): string | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    const existing = localStorage.getItem(key);
    return existing && existing.length > 0 ? existing : null;
  } catch {
    return null;
  }
}

function writeStoredToken(key: string, token: string): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(key, token);
  } catch {
    // localStorage full or unavailable — token is ephemeral for this session
  }
}

/** How the app named the person: `i` identify()/setUser(), `t` identifyWithToken(). */
type Kind = 'i' | 't';

/** This run, per project: is the person the stored token belongs to confirmed? */
interface Run {
  confirmed: boolean;
  /** The id signed in this run, per kind (memory only, never stored). */
  who: Partial<Record<Kind, string>>;
  /** This run checked or wrote that kind's mark for `who`. */
  ok: Partial<Record<Kind, boolean>>;
  seq: Record<Kind, number>;
  /** Signed out by a null token: only the same id, named the same way, reopens. */
  out?: boolean;
  /** A report left while not confirmed. */
  sentUnconfirmed?: boolean;
  runToken?: string;
}
const runs = new Map<string, Run>();

function newRun(confirmed: boolean): Run {
  return { confirmed, who: {}, ok: {}, seq: { i: 0, t: 0 } };
}

function run(projectId: string): Run {
  let r = runs.get(projectId);
  if (!r) runs.set(projectId, (r = newRun(!hasStoredMark(projectId))));
  return r;
}

/**
 * The token for person-scoped calls (submit, inbox, replies, push, rewards).
 * The stored one once its person is confirmed; otherwise one for this run only.
 * Without a projectId: the legacy global token.
 */
export function getReporterToken(projectId?: string): string {
  if (!projectId) {
    const legacy = readStoredToken(LEGACY_STORAGE_KEY);
    if (legacy) return legacy;
    const token = generateToken();
    writeStoredToken(LEGACY_STORAGE_KEY, token);
    return token;
  }

  const r = run(projectId);
  return r.confirmed ? storedToken(projectId) : (r.runToken ??= generateToken());
}

/** False while a stored mark has not been matched by a sign-in in this run. */
export function reporterConfirmed(projectId: string): boolean {
  return run(projectId).confirmed;
}

/** A report was sent: counted when the same person signs in later in this run. */
export function noteReportSent(projectId: string): void {
  const r = run(projectId);
  if (!r.confirmed) r.sentUnconfirmed = true;
}

function storedToken(projectId: string): string {
  const key = storageKey(projectId);
  const scoped = readStoredToken(key);
  if (scoped) return scoped;

  // Migrate legacy global token into this project on first touch.
  const legacy = readStoredToken(LEGACY_STORAGE_KEY);
  const token = legacy ?? generateToken();
  writeStoredToken(key, token);
  return token;
}

/** Old marks, per way of naming a person (`i` identify, `t` token): djb2, still compared. */
function ownerKey(projectId: string, kind: string): string {
  return `mushi:reporter-owner:${projectId}:${kind}`;
}

/** Who last signed in here, per kind: `s2:` + SHA-256(this device's salt + id). */
function markKey(projectId: string, kind: Kind): string {
  return `mushi:reporter-mark:${projectId}:${kind}`;
}

const markKeys = (projectId: string, kind?: Kind): string[] =>
  kind ? [markKey(projectId, kind), ownerKey(projectId, kind)] : [...markKeys(projectId, 'i'), ...markKeys(projectId, 't')];

/** A mark is stored (of `kind`, or of either). Storage that can't be read counts as one: fail closed. */
function hasStoredMark(projectId: string, kind?: Kind): boolean {
  if (typeof localStorage === 'undefined') return false;
  try {
    return markKeys(projectId, kind).some((k) => !!localStorage.getItem(k));
  } catch {
    return true;
  }
}

function deviceSalt(): string {
  const key = 'mushi:reporter-salt';
  const salt = readStoredToken(key) ?? generateToken();
  writeStoredToken(key, salt);
  return salt;
}

/** A short one-way mark of a person's id (the old djb2 form, still compared). */
export function personMark(id: string): string {
  let h = 5381;
  for (let i = 0; i < id.length; i++) h = (Math.imul(h, 33) ^ id.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

/** Start a new token: the next person on this browser must not open the last one's reports. */
const dropped = new Map<string, (token: string) => void>();

/** Hear each stored token of `projectId` as it is replaced (to end its push subscription). */
export function onReporterTokenDropped(projectId: string, fn: (token: string) => void): void {
  dropped.set(projectId, fn);
}

export function resetReporterToken(projectId: string): string {
  const old = readStoredToken(storageKey(projectId));
  if (old) dropped.get(projectId)?.(old);
  runs.set(projectId, newRun(true));
  for (const key of [storageKey(projectId), ...markKeys(projectId)]) {
    try {
      localStorage.removeItem(key);
    } catch {
      /* unavailable: the token was never stored */
    }
  }
  const token = generateToken();
  writeStoredToken(storageKey(projectId), token);
  return token;
}

/** What `settled` hears once a sign-in is checked against the stored mark. */
export interface ReporterClaimResult {
  /** The token that replaced the last person's, when the stored mark was someone else's. */
  token: string | null;
  /** The run sent a report before this same person signed in. */
  sameAfterReport: boolean;
}

/**
 * Record that `id` signed in. The same kind naming another id during this run
 * is another person: the token is replaced at once and the new one returned;
 * otherwise null. A stored mark (from an earlier run) is compared once hashed:
 * until then the run is not confirmed, and `settled` hears the outcome.
 * A visitor who signs in for the first time keeps the token, so their reports
 * stay theirs. Each kind keeps its own mark (an app may name one person both
 * ways, with different ids), and a kind with no mark of its own never confirms
 * a device whose other kind is marked and not yet matched in this run.
 */
export function claimReporterToken(
  projectId: string,
  kind: Kind,
  id: string,
  settled?: (result: ReporterClaimResult) => void,
): string | null {
  const other: Kind = kind === 'i' ? 't' : 'i';
  const prev = run(projectId);
  if (prev.who[kind] === id) {
    if (prev.ok[kind]) prev.confirmed = !(prev.out = false);
    return null;
  }
  const fresh = prev.who[kind] === undefined ? null : resetReporterToken(projectId);
  const r = run(projectId);
  const seq = ++r.seq[kind];
  const own = hasStoredMark(projectId, kind);
  r.who[kind] = id;
  r.ok[kind] = false;
  // The other way matched this run (and nobody signed out since): the same person.
  const sameRun = r.ok[other] && !r.out;
  if (own) r.confirmed = false;
  else if (!sameRun && hasStoredMark(projectId, other)) {
    r.confirmed = false; // checked once the other kind's mark is matched
    return fresh;
  } else if (!sameRun) r.confirmed = true;
  void sha256Hex(deviceSalt() + id)
    .then((hex) => {
      if (runs.get(projectId) !== r || r.seq[kind] !== seq) return;
      const mark = 's2:' + hex;
      const same = !own || isMark(projectId, kind, mark, id);
      // A mark that can't be read: stay closed, change nothing (never forget on a read error).
      if (same === undefined) return;
      const token = same ? null : resetReporterToken(projectId);
      const now = run(projectId);
      now.who[kind] = id;
      try {
        for (const k of markKeys(projectId, kind)) localStorage.removeItem(k);
        localStorage.setItem(markKey(projectId, kind), mark);
        now.ok[kind] = now.confirmed = true;
        now.out = false;
      } catch {
        now.confirmed = false; // a mark that can't be kept can't be checked next time
      }
      settled?.({ token, sameAfterReport: own && same && !!r.sentUnconfirmed });
      // The other kind waited for this one: now it is this person's too.
      const o = now.who[other];
      if (now.ok[kind] && o !== undefined && !now.ok[other] && !hasStoredMark(projectId, other)) {
        delete now.who[other];
        claimReporterToken(projectId, other, o);
      }
    })
    .catch(() => {
      /* no hash: the run stays not confirmed */
    });
  return fresh;
}

/** The stored mark of `kind` is this person's; undefined when it can't be read. */
function isMark(projectId: string, kind: Kind, mark: string, id: string): boolean | undefined {
  try {
    const stored = localStorage.getItem(markKey(projectId, kind));
    return stored ? stored === mark : localStorage.getItem(ownerKey(projectId, kind)) === personMark(id);
  } catch {
    return undefined;
  }
}

/** The app signed out of its identity token: stop opening the stored token's reports, forget nothing. */
export function unconfirmReporter(projectId: string): void {
  const r = run(projectId);
  // A visitor nobody signed in as keeps their own reports.
  if (r.who.i === undefined && r.who.t === undefined && !hasStoredMark(projectId)) return;
  r.confirmed = false;
  r.out = true;
  for (const k of ['i', 't'] as const) {
    r.seq[k]++; // a check still running no longer confirms
    if (!r.ok[k]) delete r.who[k];
  }
}

/**
 * Test-only helper — clears both legacy and scoped keys.
 * @internal Exported for tests only.
 */
export function clearReporterTokensForTests(projectId?: string): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.removeItem(LEGACY_STORAGE_KEY);
    localStorage.removeItem('mushi:reporter-salt');
    if (projectId) {
      runs.delete(projectId);
      for (const k of [storageKey(projectId), ...markKeys(projectId)]) localStorage.removeItem(k);
    }
  } catch {
    /* noop */
  }
}
