/**
 * FILE: apps/admin/src/components/mcp/McpOverviewPanel.tsx
 * PURPOSE: Editor agents → Summary: a line per editor key from the day it was made to its last call, or
 *          "Not used yet"; then a few things to ask your editor. The endpoint details sit at the foot.
 */

import { useState } from 'react'
import { MCP_CLIENTS } from '@mushi-mushi/mcp/clients'
import { renderConnectClientIcon } from '@mushi-mushi/marketing-ui'
import { Btn, CopyButton, formatRelative, Section } from '../ui'
import { consoleDate } from '../../lib/format'
import { appKeysHref } from '../../lib/projectKeys'
import { spanScale } from '../../lib/spanScale'
import { PanelGroup } from '../ui/page-layout'
import { SpanBar } from '../signal/SpanBar'
import { StatusGlyph } from '../signal/StatusGlyph'
import { McpEndpointReadout } from './McpEndpointReadout'
import { MCP_USE_CASES } from '../../lib/mcpPageHelpers'
import { connectedEditors, distinctCallPhrases, keyHealthLine } from './connectedEditors'
import type { McpKeyRow, McpStats } from './types'

interface McpOverviewPanelProps {
  stats: McpStats
  /** The open app's keys; null while loading. */
  keys: McpKeyRow[] | null
  onOpenExamples: () => void
}

/** How many prompts to show before "See all": 5 repeated most of the Examples tab (round-3 review 2026-11-19). */
const PROMPTS_SHOWN = 3
const EDITORS_SHOWN = 10

/** The editor a key was named after, for its logo. "VS Code laptop" is VS Code; "cli-login" is none of them. */
function clientOf(name: string) {
  const n = name.toLowerCase()
  return MCP_CLIENTS.filter((c) => c.id !== 'any' && n.includes(c.label.replace(/ \(.*/, '').toLowerCase())).sort((a, b) => b.label.length - a.label.length)[0]
}

export function McpOverviewPanel({ stats, keys, onOpenExamples }: McpOverviewPanelProps) {
  const [all, setAll] = useState(false)
  const editors = connectedEditors(keys ?? [])
  const shown = all ? editors : editors.slice(0, EDITORS_SHOWN)
  const used = editors.filter((e) => e.lastCallAt != null)
  const phrases = distinctCallPhrases(used.map((e) => e.lastCallAt!), formatRelative, (iso) => consoleDate(iso, { time: true }))
  const phraseOf = new Map(used.map((e, i) => [e.id, phrases[i]!]))
  const scale = spanScale(editors.map((e) => ({ first: e.madeAt, last: e.lastCallAt ?? e.madeAt })), Date.now())
  return (
    <PanelGroup>
      {editors.length > 0 && (
        <Section
          title="When did each editor last call?"
          action={stats.projectId ? <Btn kind="open" size="sm" variant="ghost" to={appKeysHref(stats.projectId)}>Manage keys</Btn> : undefined}
        >
          {scale && (
            <p className="mb-1 hidden justify-between text-xs text-fg-secondary lg:ml-72 lg:mr-83 lg:flex" aria-hidden="true">
              <span>{consoleDate(new Date(scale.from))}</span>
              <span>Today</span>
            </p>
          )}
          <ul aria-label="Editors" data-testid="mcp-connected-editors" className="divide-y divide-edge-subtle border-t border-edge-subtle">
            {shown.map((e) => {
              const client = clientOf(e.name)
              const call = phraseOf.get(e.id)
              return (
                <li key={e.id} className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5 py-2 text-sm">
                  <span className="flex min-w-0 flex-1 items-center gap-2 lg:w-69 lg:flex-none">
                    <StatusGlyph tone={e.connected ? 'ok' : 'off'} />
                    {client && <span aria-hidden="true" className="inline-flex shrink-0">{renderConnectClientIcon(client.id, 16)}</span>}
                    <span className="min-w-0 truncate text-fg" title={e.name}>{e.name}</span>
                  </span>
                  <span className="hidden min-w-0 flex-1 lg:block">
                    {scale && e.lastCallAt && (
                      <SpanBar span={{ first: e.madeAt, last: e.lastCallAt }} scale={scale} label={`${e.name}: made ${consoleDate(e.madeAt)}, last call ${call}`} />
                    )}
                  </span>
                  <span className="flex shrink-0 justify-end gap-x-3 text-fg-secondary max-lg:w-full max-lg:flex-wrap max-lg:justify-between whitespace-nowrap lg:w-80">
                    <span>{e.canWrite ? 'Reads and fixes' : 'Reads only'}</span>
                    {e.lastCallAt ? <time dateTime={e.lastCallAt} className="text-fg">{call}</time> : <span>Not used yet</span>}
                  </span>
                </li>
              )
            })}
          </ul>
          {editors.length > EDITORS_SHOWN && (
            <Btn kind="open" size="sm" variant="link" className="mt-2" onClick={() => setAll((v) => !v)}>
              {all ? `Show ${EDITORS_SHOWN}` : `Show all ${editors.length}`}
            </Btn>
          )}
          <p className="mt-2 text-sm text-fg-secondary" data-testid="mcp-key-health">{keyHealthLine(stats)}</p>
        </Section>
      )}

      <Section title="Ask your editor one of these">
        <ul aria-label="Example prompts" className="divide-y divide-edge-subtle border-t border-edge-subtle">
          {MCP_USE_CASES.slice(0, PROMPTS_SHOWN).map((uc) => (
            <li key={uc.title} className="flex min-w-0 items-center gap-3 py-1.5 text-sm">
              <span className="min-w-0 flex-1 sm:flex sm:gap-3">
                <span className="block text-fg-secondary sm:w-40 sm:shrink-0">{uc.title}</span>
                <span className="block text-fg">&ldquo;{uc.ask}&rdquo;</span>
              </span>
              <CopyButton value={uc.ask} label={`Copy "${uc.ask}"`} className="shrink-0" />
            </li>
          ))}
        </ul>
        <Btn kind="open" type="button" size="sm" variant="link" onClick={onOpenExamples} className="mt-2">
          See all {MCP_USE_CASES.length} examples
        </Btn>
      </Section>

      <McpEndpointReadout stats={stats} />
    </PanelGroup>
  )
}
