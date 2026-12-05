// SPDX-License-Identifier: MIT
// Copyright (c) 2024–2026 kensaurus LLC — Mushi Mushi
/**
 * FILE: packages/web/src/widget-pause.ts
 * PURPOSE: The widget switch (ADR 0122). The app's owner, or the Mushi
 *          operator during an incident, can turn the widget off from the
 *          console. GET /v1/sdk/config then carries `paused` (every version,
 *          or the listed ones). This SDK obeys it:
 *            - a fresh config that pauses this version unmounts the widget
 *              and remembers the pause on this device for up to 24 hours,
 *              so the next page load does not mount it at all;
 *            - while paused, each page load re-reads the config, and a
 *              config without the pause clears it (the next load mounts);
 *            - it fails open: a config that cannot be read never pauses
 *              anything, and a remembered pause expires after 24 hours.
 */

/**
 * How long a remembered pause holds without a fresh config confirming it.
 * @internal Exported for tests.
 */
export const WIDGET_PAUSE_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/** True when the config's `paused` covers this SDK version (no list = every version). */
export function pausedForVersion(
  paused: { versions?: readonly string[] | null } | null | undefined,
  version: string,
): boolean {
  if (!paused || typeof paused !== 'object') return false;
  const versions = paused.versions;
  if (!Array.isArray(versions) || versions.length === 0) return true;
  return versions.includes(version);
}

function pauseKey(projectId: string): string {
  return `mushi:widget-paused:${projectId}`;
}

/** A pause remembered on this device in the last 24 hours. Unreadable storage = not paused. */
export function readWidgetPause(projectId: string, now: number = Date.now()): boolean {
  if (typeof localStorage === 'undefined') return false;
  try {
    const raw = localStorage.getItem(pauseKey(projectId));
    if (!raw) return false;
    const at = Number((JSON.parse(raw) as { at?: unknown }).at);
    if (!Number.isFinite(at) || now - at > WIDGET_PAUSE_MAX_AGE_MS || at > now + 60_000) {
      localStorage.removeItem(pauseKey(projectId));
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

export function writeWidgetPause(projectId: string, now: number = Date.now()): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(pauseKey(projectId), JSON.stringify({ at: now }));
  } catch {
    // Storage can be unavailable in private or restricted contexts.
  }
}

export function clearWidgetPause(projectId: string): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.removeItem(pauseKey(projectId));
  } catch {
    // Storage can be unavailable in private or restricted contexts.
  }
}
