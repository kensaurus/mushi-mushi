/**
 * FILE: apps/admin/src/components/command-palette/useLiveSearch.ts
 * PURPOSE: The bugs and fixes that match a search, asked for once typing pauses. An answer counts only for the
 *          words it was asked for, so an old answer never stands under new words.
 */

import { useEffect, useState } from 'react'
import type { BugLookInput } from '../../lib/bugLook'
import { apiFetch } from '../../lib/supabase'

export interface LiveBug extends BugLookInput {
  id: string
  /** Title and summary are written at triage; null until the report is classified. */
  title?: string | null
  summary?: string | null
  description: string
  severity: string | null
  project_name?: string | null
}

export interface LiveFix {
  id: string
  status: string
  summary?: string | null
  pr_number?: number | null
  pr_state?: string | null
  merged_at?: string | null
}

interface Answer {
  asked: string
  bugs: LiveBug[]
  fixes: LiveFix[]
  /** Neither list could be read. */
  failed: boolean
}

const PAUSE_MS = 250
const LIMIT = 5

interface LiveSearch extends Omit<Answer, 'asked'> {
  /** `off`: these words are not looked up. */
  state: 'off' | 'looking' | 'done'
}

const NOTHING: Omit<Answer, 'asked'> = { bugs: [], fixes: [], failed: false }

export function useLiveSearch(words: string, on: boolean): LiveSearch {
  const [answer, setAnswer] = useState<Answer | null>(null)

  useEffect(() => {
    if (!on) return
    const controller = new AbortController()
    const timer = setTimeout(async () => {
      const q = encodeURIComponent(words)
      const [bugs, fixes] = await Promise.all([
        apiFetch<{ reports: LiveBug[] }>(`/v1/admin/reports?q=${q}&limit=${LIMIT}&sort=created_at&dir=desc`, { signal: controller.signal }),
        apiFetch<{ fixes: LiveFix[] }>(`/v1/admin/fixes?q=${q}&limit=${LIMIT}`, { signal: controller.signal }),
      ])
      if (controller.signal.aborted) return
      setAnswer({ asked: words, bugs: (bugs.ok && bugs.data?.reports) || [], fixes: (fixes.ok && fixes.data?.fixes) || [], failed: !bugs.ok && !fixes.ok })
    }, PAUSE_MS)
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [words, on])

  if (!on) return { state: 'off', ...NOTHING }
  if (answer?.asked !== words) return { state: 'looking', ...NOTHING }
  return { state: 'done', bugs: answer.bugs, fixes: answer.fixes, failed: answer.failed }
}
