/**
 * FILE: apps/admin/src/components/explore/useRetryIndexing.tsx
 * PURPOSE: "Retry indexing now" on the Code map: start a new read of the repo, and say in place how
 *          it ended (ADR 0166 §9).
 *
 * The server keeps the error of the read before until a new one ends, and moves "last attempt" at the
 * start. So neither names an end. Two things do: the time of the last finished read moved, or the
 * error became another one. The same error again cannot be told from the old one: the line then says
 * that no answer came, not that it worked or failed.
 */

import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { apiFetch } from '../../lib/supabase'
import { apiErrorMessage } from '../../lib/humanizeApiError'
import { codeFilesCount } from '../../lib/exploreCounts'
import { plainIndexError } from '../../lib/githubAccess'
import { repoFullName } from '../../lib/githubConnect'
import { useFollowRun } from '../../lib/useFollowRun'
import { RunLine } from '../signal/RunLine'
import type { ExploreStats } from './ExploreStatsTypes'

/** A big repo is read in parts; most reads end well inside this. */
const READ_LIMIT_MS = 5 * 60_000

type Known = Pick<ExploreStats, 'lastIndexedAt' | 'lastIndexError'>

/** The starter's own message, not the reader's. */
const STARTER = /^initial sweep kick failed/i
/** The starter got an answer: the reader stopped with an error. A gateway that gave up waiting (504) is no answer. */
const READER_STOPPED = /^initial sweep kick failed: HTTP (?!504\b)\d{3}\b/i
const noAnswer = (error: string) => STARTER.test(error) && !READER_STOPPED.test(error)

/** Why the read stopped, in words. The starter's message holds a raw reply, and its 401 or 404 is not GitHub's. */
function whyStopped(error: string, repo: string | null): string {
  return STARTER.test(error) ? 'The part of Mushi Mushi that reads code stopped with an error. Try again in a few minutes.' : plainIndexError(error, repo).text
}

/** @internal Exported for tests. How the read started at `before` ended, or null while the server reports no end. */
export function readEnd(before: Known, now: Known): 'read' | 'failed' | null {
  const error = now.lastIndexError && !noAnswer(now.lastIndexError) ? now.lastIndexError : null
  if (now.lastIndexedAt && now.lastIndexedAt !== before.lastIndexedAt) return error ? 'failed' : 'read'
  return error && error !== before.lastIndexError ? 'failed' : null
}

export function useRetryIndexing({ projectId, stats, reload }: { projectId: string; stats: ExploreStats; reload: () => void }): {
  retry: () => void
  busy: boolean
  line: ReactNode
} {
  const [starting, setStarting] = useState(false)
  const [refused, setRefused] = useState<{ status: 'failed' | 'idle'; text: string } | null>(null)
  const [before, setBefore] = useState<Known | null>(null)
  const end = before ? readEnd(before, stats) : null
  const { state, start, clear } = useFollowRun({ mark: end, read: reload, limitMs: READ_LIMIT_MS })

  // Another app: its read was not started here.
  useEffect(() => {
    setRefused(null)
    setBefore(null)
    clear()
  }, [projectId, clear])

  const retry = useCallback(async () => {
    if (!projectId) return
    const known: Known = { lastIndexedAt: stats.lastIndexedAt, lastIndexError: stats.lastIndexError }
    setStarting(true)
    setRefused(null)
    const res = await apiFetch(`/v1/admin/projects/${projectId}/codebase/sweep`, { method: 'POST' })
    setStarting(false)
    if (!res.ok) {
      setRefused(
        // Not a failure: the server starts one read every 2 minutes at most, and does not say if the last one is over.
        res.error?.code === 'ALREADY_INDEXING'
          ? { status: 'idle', text: 'No new read was started, because one started or ended less than 2 minutes ago. Wait 2 minutes, then press Re-fetch stats.' }
          : { status: 'failed', text: `The read did not start. ${apiErrorMessage(res.error, 'Try again in a moment.')}` },
      )
      return
    }
    setBefore(known)
    start(null)
    reload()
  }, [projectId, stats.lastIndexedAt, stats.lastIndexError, reload, start])

  const files = codeFilesCount(stats).value
  const line = (
    <RunLine
      testId="index-run"
      state={refused ? 'ended' : state}
      running="Mushi Mushi is reading your code from GitHub. This can take a few minutes."
      ended={
        refused ??
        (end === 'failed'
          ? { status: 'failed', text: `The code was not read to the end. ${whyStopped(stats.lastIndexError ?? '', repoFullName(stats.repoUrl))}` }
          : end === null
            ? null // The error that ended it was cleared since: nothing here says how the code was read.
            : { status: stats.indexNote ? 'idle' : 'passed', text: `The code was read again: ${files.toLocaleString('en-US')} ${files === 1 ? 'file' : 'files'}.${stats.indexNote ? ` ${stats.indexNote}` : ''}` })
      }
      late="No answer yet after 5 minutes. It may still come. If the error above stays the same, press the button again."
    />
  )
  return { retry: () => void retry(), busy: starting || state === 'running', line }
}
