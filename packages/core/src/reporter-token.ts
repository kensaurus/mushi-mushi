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
 * USAGE:
 * - `getReporterToken(projectId)` from web/RN/Capacitor SDK before submit or inbox calls.
 */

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

/**
 * Return a stable reporter token scoped to `projectId`.
 * Legacy callers without a projectId still work but should migrate — the global
 * key is read once and re-homed into the namespaced slot.
 */
export function getReporterToken(projectId?: string): string {
  if (!projectId) {
    const legacy = readStoredToken(LEGACY_STORAGE_KEY);
    if (legacy) return legacy;
    const token = generateToken();
    writeStoredToken(LEGACY_STORAGE_KEY, token);
    return token;
  }

  const key = storageKey(projectId);
  const scoped = readStoredToken(key);
  if (scoped) return scoped;

  // Migrate legacy global token into this project on first touch.
  const legacy = readStoredToken(LEGACY_STORAGE_KEY);
  const token = legacy ?? generateToken();
  writeStoredToken(key, token);
  return token;
}

/** Who last signed in here, per way of naming them (`i` identify, `t` token), as a short hash. */
function ownerKey(projectId: string, kind: string): string {
  return `mushi:reporter-owner:${projectId}:${kind}`;
}

/** A short one-way mark of a person's id, to see a change of person without storing who it was. */
export function personMark(id: string): string {
  let h = 5381;
  for (let i = 0; i < id.length; i++) h = (Math.imul(h, 33) ^ id.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

/** Start a new token: the next person on this browser must not open the last one's reports. */
export function resetReporterToken(projectId: string): string {
  for (const key of [storageKey(projectId), ownerKey(projectId, 'i'), ownerKey(projectId, 't')]) {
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

/**
 * Record that `id` signed in. When the token was another person's (also before a
 * page reload), it is replaced and the new one returned; otherwise null. A visitor
 * who signs in for the first time keeps the token, so their reports stay theirs.
 * The two ways of naming a person are kept apart: an app may use both, with
 * different ids for the same person.
 */
export function claimReporterToken(projectId: string, kind: 'i' | 't', id: string): string | null {
  const key = ownerKey(projectId, kind);
  const owner = personMark(id);
  const before = readStoredToken(key);
  const fresh = before && before !== owner ? resetReporterToken(projectId) : null;
  writeStoredToken(key, owner);
  return fresh;
}

/**
 * Test-only helper — clears both legacy and scoped keys.
 * @internal Exported for tests only.
 */
export function clearReporterTokensForTests(projectId?: string): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.removeItem(LEGACY_STORAGE_KEY);
    if (projectId) localStorage.removeItem(storageKey(projectId));
  } catch {
    /* noop */
  }
}
