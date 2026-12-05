/**
 * FILE: apps/admin/src/components/mcp/McpOverviewPanel.tsx
 * PURPOSE: Editor agents → Overview (console journeys 2026-10-27): which
 *          editors talk to Mushi and when each last called, then a few things
 *          to paste into your editor, then key health in one line. The six
 *          key-scope tiles are gone; the endpoint details sit at the foot.
 */

import { Btn, Card, CopyButton, formatRelative } from '../ui'
import { consoleDate } from '../../lib/format'
import { McpEndpointReadout } from './McpEndpointReadout'
import { MCP_USE_CASES } from '../../lib/mcpPageHelpers'
import { connectedEditors, distinctCallPhrases, keyHealthLine } from './connectedEditors'
import type { McpKeyRow, McpStats } from './types'

export interface McpOverviewPanelProps {
  stats: McpStats
  /** The open app's keys; null while loading. */
  keys: McpKeyRow[] | null
  onOpenExamples: () => void
  onOpenSetup: () => void
  /** The page status above already says no editor has called: skip the empty card. */
  hideEmptyEditors?: boolean
  /** The banner above already gives the key mix: keep only the Manage keys link. */
  keyMixShown?: boolean
}

/** How many prompts to show before "See all": 5 repeated most of the Examples tab (round-3 review 2026-11-19). */
const PROMPTS_SHOWN = 3

export function McpOverviewPanel({
  stats,
  keys,
  onOpenExamples,
  onOpenSetup,
  hideEmptyEditors = false,
  keyMixShown = false,
}: McpOverviewPanelProps) {
  const editors = connectedEditors(keys ?? [])
  const heading = editors.length > 0 && editors.every((editor) => editor.connected) ? 'Connected editors' : 'Editors'
  const callPhrases = distinctCallPhrases(
    editors.map((e) => e.lastCallAt),
    formatRelative,
    (iso) => consoleDate(iso, { time: true }),
  )
  const showEditors = !(hideEmptyEditors && keys != null && editors.length === 0)
  return (
    <div className="space-y-4">
      {showEditors && (
      <Card className="p-0" data-testid="mcp-connected-editors">
        <h3 className="border-b border-edge-subtle px-3 py-2 text-xs font-semibold text-fg">{heading}</h3>
        {keys == null ? (
          <p className="px-3 py-3 text-xs text-fg-muted">Reading your keys…</p>
        ) : editors.length === 0 ? (
          // The page header carries the one "Connect an editor" button.
          <p className="px-3 py-3 text-xs text-fg-muted">No editor has called Mushi Mushi from this app yet.</p>
        ) : (
          <>
          {editors.every((editor) => !editor.connected) && (
            <p className="px-3 pt-2 text-xs text-fg-secondary">No editor has called in the last 7 days.</p>
          )}
          <ul aria-label={heading} className="divide-y divide-edge-subtle">
            {editors.map((e, i) => (
              <li key={e.id} className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5 px-3 py-2">
                <span aria-hidden="true" className={`h-2 w-2 shrink-0 rounded-full ${e.connected ? 'bg-ok' : 'bg-fg-faint'}`} />
                <span className="min-w-0 flex-1 truncate text-sm text-fg">{e.name}</span>
                <span className="shrink-0 text-2xs text-fg-muted">{e.canWrite ? 'Reads and fixes' : 'Reads only'}</span>
                <time dateTime={e.lastCallAt} className="shrink-0 text-2xs text-fg-secondary">
                  Last call {callPhrases[i]}
                </time>
              </li>
            ))}
          </ul>
          </>
        )}
      </Card>
      )}

      <Card className="px-4 py-3">
        <p className="mb-2 text-xs font-semibold text-fg">Paste one of these into your editor</p>
        <ul aria-label="Example prompts" className="space-y-1.5">
          {MCP_USE_CASES.slice(0, PROMPTS_SHOWN).map((uc) => (
            <li key={uc.title} className="flex min-w-0 items-start gap-2">
              <div className="min-w-0 flex-1">
                <p className="text-2xs font-semibold text-fg-muted">{uc.title}</p>
                <p className="text-sm leading-snug text-fg">&ldquo;{uc.ask}&rdquo;</p>
              </div>
              <CopyButton value={uc.ask} label={`Copy "${uc.ask}"`} className="mt-1 shrink-0" />
            </li>
          ))}
        </ul>
        <Btn type="button" size="sm" variant="ghost" onClick={onOpenExamples} className="mt-2">
          See all {MCP_USE_CASES.length} examples →
        </Btn>
      </Card>

      <p className="flex flex-wrap items-center gap-x-2 text-xs text-fg-muted" data-testid="mcp-key-health">
        {keyMixShown ? null : <span>{keyHealthLine(stats)}</span>}
        <Btn type="button" size="sm" variant="ghost" onClick={onOpenSetup}>
          Manage keys →
        </Btn>
      </p>

      <McpEndpointReadout stats={stats} />
    </div>
  )
}
