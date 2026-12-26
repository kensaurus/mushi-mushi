/**
 * FILE: apps/admin/src/lib/waitingReports.ts
 * PURPOSE: Reports that wait on the phone because the server could not be reached (installed app only,
 *          onDevice.ts). They go when the app is open and has a connection: at the start, when the
 *          connection comes back, and when the app comes to the front. Nothing is sent while it is
 *          closed.
 *
 *          Only reports wait. A decision never does: the bug may have changed since.
 *
 *          Kept by person, so one person's report never goes out under another's name. A report the
 *          server refuses stays, with the server's words, until the person sends it again or removes it.
 */
import { useEffect, useState } from 'react'
import { fileReport, type ReportToFile } from './fileReport'
import { WAITING_CACHE, keepsOnDevice, onWiped, putOnDevice } from './onDevice'

export interface WaitingReport extends ReportToFile {
  id: string
  userId: string
  appName: string
  /** When the person pressed File report. */
  at: number
  /** See fileReport. New after every answer, so an old refusal is not repeated to us. */
  key: string
  /** The server's words when it did not take it. */
  refused?: string
}

/** Not a word about the report itself: it goes again by itself, with nothing to decide. */
const LATER: ReadonlySet<string> = new Set([
  'NETWORK_ERROR', 'TIMEOUT', 'HTTP_ERROR', 'DB_ERROR', 'INTERNAL', 'INTERNAL_ERROR', 'RATE_LIMITED', 'RATE_LIMIT_UNAVAILABLE',
  'PICTURE_NOT_STORED', 'MISSING_AUTH', 'INVALID_TOKEN', 'MFA_REQUIRED', 'MFA_CHECK_UNAVAILABLE',
])
/** No answer reached us, so it may be there already. */
const UNHEARD: ReadonlySet<string> = new Set(['NETWORK_ERROR', 'TIMEOUT', 'HTTP_ERROR'])
/** The next one would hear the same, so the rest waits too. After anything else the next one has its turn. */
const STOPS: ReadonlySet<string> = new Set([
  'NETWORK_ERROR', 'TIMEOUT', 'MISSING_AUTH', 'INVALID_TOKEN', 'MFA_REQUIRED', 'MFA_CHECK_UNAVAILABLE', 'RATE_LIMITED', 'RATE_LIMIT_UNAVAILABLE',
])

export function wasUnheard(code: string): boolean {
  return UNHEARD.has(code)
}

const listeners = new Set<() => void>()
function changed(): void {
  for (const listener of listeners) listener()
}
onWiped(changed)

function folder(userId: string): string {
  return `/__mushi_waiting/${userId}/`
}

async function write(report: WaitingReport): Promise<boolean> {
  return putOnDevice(WAITING_CACHE, folder(report.userId) + report.id, new Response(JSON.stringify(report)))
}

/** Its id, or null when the phone has no room or this is not the installed app. */
export async function keepWaiting(report: Omit<WaitingReport, 'id' | 'at'>): Promise<string | null> {
  if (!keepsOnDevice()) return null
  try {
    const id = crypto.randomUUID()
    const saved = await write({ ...report, id, at: Date.now() })
    changed()
    return saved ? id : null
  } catch {
    return null
  }
}

/** @public Exported for tests. Oldest first. */
export async function listWaiting(userId: string): Promise<WaitingReport[]> {
  if (!keepsOnDevice()) return []
  try {
    if (!(await window.caches.has(WAITING_CACHE))) return []
    const cache = await window.caches.open(WAITING_CACHE)
    const own = (await cache.keys()).filter((r) => new URL(r.url).pathname.startsWith(folder(userId)))
    const found = await Promise.all(own.map(async (r) => (await (await cache.match(r))?.json()) as WaitingReport | undefined))
    return found.filter((r): r is WaitingReport => r !== undefined).sort((a, b) => a.at - b.at)
  } catch {
    return []
  }
}

export async function removeWaiting(report: Pick<WaitingReport, 'userId' | 'id'>): Promise<void> {
  if (!keepsOnDevice()) return
  await (await window.caches.open(WAITING_CACHE)).delete(folder(report.userId) + report.id)
  changed()
}

/** Refused before; the person wants it sent once more. */
export async function tryWaitingAgain(report: WaitingReport): Promise<void> {
  await write({ ...report, refused: undefined })
  changed()
}

export interface SentReport {
  title: string
  reportId: string
  projectId: string
  note: string | null
}

async function sendAll(userId: string): Promise<SentReport[]> {
  const sent: SentReport[] = []
  for (const report of await listWaiting(userId)) {
    if (report.refused) continue
    const res = await fileReport(report, report.key)
    if (res.ok) {
      await removeWaiting(report)
      sent.push({ title: report.body.title, reportId: res.reportId, projectId: report.projectId, note: res.note })
      continue
    }
    if (!UNHEARD.has(res.code)) {
      await write({ ...report, key: crypto.randomUUID(), ...(LATER.has(res.code) ? {} : { refused: res.message }) })
      changed()
    }
    if (STOPS.has(res.code)) break
  }
  return sent
}

/** Sends what waits for this person, one after the other; one open window of the app at a time. */
export async function sendWaiting(userId: string): Promise<SentReport[]> {
  if (!keepsOnDevice()) return []
  if (!navigator.locks) return sendAll(userId)
  return navigator.locks.request('mushi-waiting-reports', { ifAvailable: true }, (lock) => (lock ? sendAll(userId) : []))
}

/** What waits for this person, kept current. */
export function useWaitingReports(userId: string | null): WaitingReport[] {
  const [reports, setReports] = useState<WaitingReport[]>([])
  useEffect(() => {
    if (!userId || !keepsOnDevice()) {
      setReports([])
      return
    }
    let gone = false
    const read = () => void listWaiting(userId).then((r) => !gone && setReports(r))
    read()
    listeners.add(read)
    return () => {
      gone = true
      listeners.delete(read)
    }
  }, [userId])
  return reports
}
