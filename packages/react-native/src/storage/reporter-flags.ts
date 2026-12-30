/**
 * FILE: storage/reporter-flags.ts
 * PURPOSE: Tiny per-project flags in AsyncStorage (optional peer):
 * - `has_reports`: set after the first successful report, so a device that
 *   never reported anything never checks for updates (Plan 018 §4.4). A time
 *   instead of '1': a signed-in person's list was empty then.
 * - `toast_shown_at`: the next-visit toast shows at most once a day (§4.2).
 * - `toast_answer_at`: the `at` of the newest answer from a person whose toast was opened or closed.
 * - `visit_draw`: this device's number for sampled visit recording ('on-demand').
 * Without AsyncStorage every read is null and every write a no-op.
 */

import { loadAsyncStorageModule } from './secure-storage'

export type ReporterFlag = 'has_reports' | 'toast_shown_at' | 'toast_answer_at' | 'owner_i' | 'owner_t' | 'salt' | 'marks' | 'rewards' | 'visit_draw'

/** Null when unset (or without AsyncStorage); undefined when it is there and can't be read. */
export async function readReporterFlag(projectId: string, flag: ReporterFlag): Promise<string | null | undefined> {
  const store = await loadAsyncStorageModule()
  if (!store) return null
  try {
    return (await store.getItem(`@mushi:${flag}:${projectId}`)) || null
  } catch {
    return undefined
  }
}

export async function writeReporterFlag(projectId: string, flag: ReporterFlag, value: string): Promise<void> {
  try {
    await (await loadAsyncStorageModule())?.setItem(`@mushi:${flag}:${projectId}`, value)
  } catch {
    /* best effort */
  }
}
