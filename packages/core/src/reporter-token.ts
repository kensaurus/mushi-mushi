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
 * - A run (one page load, memory only) starts "not confirmed" while a mark of
 *   the last person is stored here. Until a sign-in names that person, every
 *   call gets a token for this run only. Anyone else who signs in gets the
 *   stored token and marks removed first, then a fresh token of their own.
 * - Marks: one set per device, `s2:` + SHA-256(device salt + id), whichever way
 *   the app named the person. An id of the other way is linked to the set only
 *   within 30 s (monotonic clock) of the call that confirmed this run, once.
 *
 * USAGE:
 * - `getReporterToken(projectId)` is the one accessor: from web/RN/Capacitor SDK
 *   before submit or inbox calls. Nothing else reads the stored token.
 */

import { sha256Hex } from './digest';
import { createLogger } from './logger';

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

/** Linking a second name to the person is allowed this long after the confirming call. */
const LINK_WINDOW_MS = 30_000;

/** This run, per project (memory only: a reload is a new run). */
interface Run {
  confirmed: boolean;
  /** The id signed in this run, per kind (never stored). */
  who: Partial<Record<Kind, string>>;
  /** When the confirming call was made (monotonic), once confirmed. */
  at?: number;
  /** The one link of this run is used. */
  linked?: boolean;
  /** reset() or a change of person: its pending checks change nothing. */
  dead?: boolean;
  runToken?: string;
}
const runs = new Map<string, Run>();
/** Checks run one after another per project, across runs. */
const chains = new Map<string, Promise<void>>();

/** A monotonic clock, or none: without one, nothing is ever linked. */
function now(): number | undefined {
  const p = (globalThis as { performance?: { now?: () => number } }).performance;
  return typeof p?.now === 'function' ? p.now() : undefined;
}

function newRun(confirmed: boolean): Run {
  return { confirmed, who: {} };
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

/** Resolves once every sign-in so far is checked: await it before sending a report. */
export function reporterSettled(projectId: string): Promise<void> {
  return chains.get(projectId) ?? Promise.resolve();
}

/** The token for a person-scoped read or write, once every sign-in so far is checked. */
export async function personReporterToken(projectId: string): Promise<string> {
  await reporterSettled(projectId);
  return getReporterToken(projectId);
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

/** Old marks, per way of naming a person: djb2, still compared, then rewritten. */
function ownerKey(projectId: string, kind: Kind): string {
  return `mushi:reporter-owner:${projectId}:${kind}`;
}

/** The set of marks of the person this device's token belongs to. */
function marksKey(projectId: string): string {
  return `mushi:reporter-marks:${projectId}`;
}

const markKeys = (projectId: string) => [marksKey(projectId), ownerKey(projectId, 'i'), ownerKey(projectId, 't')];

/** A mark is stored. Storage that can't be read counts as one: fail closed. */
function hasStoredMark(projectId: string): boolean {
  if (typeof localStorage === 'undefined') return false;
  try {
    return markKeys(projectId).some((k) => !!localStorage.getItem(k));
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

let salt: string | undefined;

/** The version of the text an app showed, tidied. A yes needs one: without it this warns. */
export function consentTextVersion(yes: boolean, textVersion?: string): string | undefined {
  const version = textVersion?.trim().slice(0, 64) || undefined;
  if (yes && !version) {
    createLogger({ scope: 'mushi', level: 'warn', format: 'pretty' }).warn("setRewardsConsent('granted') needs { textVersion }, the version of the text your app showed. Nothing changed.");
  }
  return version;
}

/**
 * A person's id as a key for what stays on this device after they sign out
 * (their "no" to rewards). Salted per device, so it matches nothing elsewhere.
 */
export function personKey(id: string): string {
  return personMark((salt ??= deviceSalt()) + id);
}

const dropped = new Map<string, (token: string) => void>();

/** Hear each stored token of `projectId` as it is replaced (to end its push subscription). */
export function onReporterTokenDropped(projectId: string, fn: (token: string) => void): void {
  dropped.set(projectId, fn);
}

/** Remove the stored token and marks, and store a fresh token. */
function dropStored(projectId: string): string {
  const old = readStoredToken(storageKey(projectId));
  if (old) dropped.get(projectId)?.(old);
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

/** Start a new token and a new run: the next person must not open the last one's reports. */
export function resetReporterToken(projectId: string): string {
  const old = runs.get(projectId);
  if (old) old.dead = true;
  runs.set(projectId, newRun(true));
  return dropStored(projectId);
}

/** What `settled` hears once a sign-in is checked against the stored marks. */
export interface ReporterClaimResult {
  /** The token that replaced the last person's, when the stored marks were someone else's. */
  token: string | null;
}

/**
 * Record that `id` signed in. A new id of the same kind is another person: the
 * token is replaced at once and the new one returned; otherwise null.
 * Then, checked in order once hashed (`settled` hears the outcome):
 * - an id in the stored set confirms, whichever kind;
 * - with nothing stored, the first person keeps the token;
 * - the other kind's id within 30 s of this run's confirming call is linked, once;
 * - any other id: the stored token and marks go, and this person claims a fresh one.
 * A mark that can't be read keeps the run closed and changes nothing.
 */
export function claimReporterToken(
  projectId: string,
  kind: Kind,
  id: string,
  settled?: (result: ReporterClaimResult) => void,
): string | null {
  const calledAt = now();
  if (run(projectId).who[kind] === id) return null;
  const fresh = run(projectId).who[kind] === undefined ? null : resetReporterToken(projectId);
  const r = run(projectId);
  r.who[kind] = id;
  // Closed until the check below names this person: a read in between never gets the last one's token.
  r.confirmed = false;
  const other: Kind = kind === 'i' ? 't' : 'i';
  const chain = reporterSettled(projectId).then(async () => {
    const mark = 's2:' + (await sha256Hex(deviceSalt() + id));
    // A run that merely ended (destroy, a null token) still records who signed in.
    if (r.dead || r.who[kind] !== id) return;
    let marks: string[];
    let old: boolean;
    try {
      marks = (localStorage.getItem(marksKey(projectId)) ?? '').split(' ').filter(Boolean);
      const o = personMark(id);
      old = localStorage.getItem(ownerKey(projectId, 'i')) === o || localStorage.getItem(ownerKey(projectId, 't')) === o;
    } catch {
      return; // can't tell who the stored token is: stay closed, forget nothing
    }
    const empty = !marks.length && !hasStoredMark(projectId);
    const linkable =
      !r.linked && r.who[other] !== undefined && r.at !== undefined &&
      calledAt !== undefined && calledAt - r.at <= LINK_WINDOW_MS;
    let token: string | null = null;
    if (marks.includes(mark) || old || empty) {
      r.at ??= calledAt; // the confirming call opens the link window
    } else if (linkable) {
      r.linked = true;
    } else {
      token = dropStored(projectId);
      marks = [];
      r.who = { [kind]: id };
      r.linked = false;
      r.at = calledAt;
      r.runToken = undefined;
    }
    try {
      for (const k of markKeys(projectId)) localStorage.removeItem(k);
      localStorage.setItem(marksKey(projectId), [...new Set([...marks, mark])].slice(-4).join(' '));
      r.confirmed = true;
    } catch {
      r.confirmed = false; // a mark that can't be kept can't be checked next time
    }
    settled?.({ token });
  }).catch(() => {
    /* no hash: the run stays as it was */
  });
  chains.set(projectId, chain);
  return fresh;
}

/**
 * identifyWithToken(null): the run ends and the reports close until an id in
 * the stored set signs in again. Nothing is forgotten. On a device where nobody
 * was ever marked, the visitor keeps their own reports.
 */
export function unconfirmReporter(projectId: string): void {
  endReporterRun(projectId);
}

/**
 * The run ends (the SDK torn down, or identifyWithToken(null)), as on a reload:
 * stored marks stay, and a check still pending finishes recording who signed in.
 * If someone signed in during the run, the next one starts closed.
 */
export function endReporterRun(projectId: string): void {
  const signedIn = Object.keys(runs.get(projectId)?.who ?? {}).length > 0;
  runs.delete(projectId);
  if (signedIn) runs.set(projectId, newRun(false));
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
      chains.delete(projectId);
      for (const k of [storageKey(projectId), ...markKeys(projectId)]) localStorage.removeItem(k);
    }
  } catch {
    /* noop */
  }
}
