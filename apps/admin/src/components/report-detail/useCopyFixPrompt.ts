/**
 * FILE: apps/admin/src/components/report-detail/useCopyFixPrompt.ts
 * PURPOSE: Copy a report's fix prompt (or its MCP prompt) to the clipboard,
 *          with the funnel event and the toast. One copy path for the "Fix it
 *          with your coding agent" card and the bug page's header button
 *          (BugStateBar, ADR 0075 §4), so both count and say the same thing.
 */

import { useCallback, useMemo, useState } from 'react'
import { copyTextFrom } from '../../lib/copyText'
import { apiFetch } from '../../lib/supabase'
import { useToast } from '../../lib/toast'
import { trackSelf } from '../../lib/track'
import { buildFixPrompt, buildMcpFixPrompt } from './fixPrompt'
import type { ReportDetail } from './types'

const PASTE_IT = 'Paste it into your coding agent (Claude Code, Cursor, Codex, Windsurf). No setup needed.'

export function useCopyFixPrompt(report: ReportDetail) {
  const toast = useToast()
  const [copied, setCopied] = useState<'fix' | 'mcp' | null>(null)
  // The page re-renders every second while a fix runs; build the prompts once per report.
  const prompts = useMemo(() => ({ fix: buildFixPrompt(report), mcp: buildMcpFixPrompt(report) }), [report])

  const copy = useCallback(
    async (which: 'fix' | 'mcp') => {
      try {
        await navigator.clipboard.writeText(prompts[which])
        trackSelf('fix_context_pulled', { report_id: report.id, via: which === 'fix' ? 'copy_fix_prompt' : 'copy_mcp_prompt' })
        setCopied(which)
        toast.success(
          which === 'fix' ? 'Fix prompt copied' : 'MCP prompt copied',
          which === 'fix'
            ? PASTE_IT
            : 'Paste it into an agent that has the Mushi Mushi MCP server connected.',
        )
        setTimeout(() => setCopied(null), 1500)
      } catch {
        toast.error('Copy failed', 'Your browser blocked clipboard access. Open "View the prompt" and select the text.')
      }
    },
    [prompts, report.id, toast],
  )

  return { copy, copied, fixPrompt: prompts.fix, mcpPrompt: prompts.mcp }
}

/**
 * The same prompt from the list, whose rows don't carry what it needs: the click reads the whole report
 * (or takes the one an open preview has), so it is word for word the one on the bug's own page.
 */
export function useCopyFixPromptOf(reportId: string, loaded: ReportDetail | null) {
  const toast = useToast()
  const [state, setState] = useState<'idle' | 'reading' | 'copied'>('idle')
  const copy = async () => {
    if (state === 'reading') return
    setState('reading')
    try {
      await copyTextFrom(async () => {
        const report = loaded ?? (await readReport(reportId))
        // Kept out of the list's own code: only a click needs it.
        const { buildFixPrompt: build } = await import('./fixPrompt')
        return build(report)
      })
      trackSelf('fix_context_pulled', { report_id: reportId, via: 'copy_fix_prompt' })
      toast.success('Fix prompt copied', PASTE_IT)
      setState('copied')
      setTimeout(() => setState('idle'), 1500)
    } catch (err) {
      setState('idle')
      toast.error("Couldn't copy the fix prompt", err instanceof UnreadReport ? err.message : 'Your browser blocked the clipboard. Open the full report and copy it there.')
    }
  }
  return { copy, state }
}

class UnreadReport extends Error {}

async function readReport(id: string): Promise<ReportDetail> {
  // seen=0: a copy shows nobody the reporter's answer, so "New reply" stays on the bug.
  const res = await apiFetch<ReportDetail>(`/v1/admin/reports/${id}?seen=0`, { cache: 'no-store' })
  if (!res.ok || !res.data) throw new UnreadReport(res.error?.message ?? 'The report could not be read. Try again.')
  return res.data
}
