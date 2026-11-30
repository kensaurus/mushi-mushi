/**
 * FILE: apps/admin/src/components/report-detail/useCopyFixPrompt.ts
 * PURPOSE: Copy a report's fix prompt (or its MCP prompt) to the clipboard,
 *          with the funnel event and the toast. One copy path for the "Fix it
 *          with your coding agent" card and the bug page's header button
 *          (BugStateBar, ADR 0075 §4), so both count and say the same thing.
 */

import { useCallback, useMemo, useState } from 'react'
import { useToast } from '../../lib/toast'
import { trackSelf } from '../../lib/track'
import { buildFixPrompt, buildMcpFixPrompt } from './fixPrompt'
import type { ReportDetail } from './types'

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
            ? 'Paste it into your coding agent (Claude Code, Cursor, Codex, Windsurf). No setup needed.'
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
