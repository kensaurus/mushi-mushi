/**
 * FILE: apps/admin/src/components/inventory/inventoryView.ts
 * PURPOSE: Pure helpers for /inventory (User stories): its tabs and their addresses, the install snippet
 *          (the same package as Manage apps), and the code checks' findings, worst first, one group per
 *          check. Its actions are joined in mapActions.ts.
 */

import type { RunStatus } from '../signal/StatusMark'
import { ownServerAddress } from '../../lib/ownServer'

/** Where an app without a map starts: its live site, crawled and drafted. */
export const MAP_LIVE = '/inventory?tab=discovery&map=1#map-live'

/** The discovery switch on the current SDK package; the React provider takes the same block. */
export function discoverySnippet(projectId: string, endpoint?: string): string {
  const own = ownServerAddress(endpoint)
  return `import { Mushi } from 'mushi-mushi'

Mushi.init({
  projectId: '${projectId}',
  apiKey: 'mushi_<your-report-write-key>',${own ? `\n  apiEndpoint: '${own}',` : ''}
  capture: {
    discoverInventory: {
      enabled: true,
      // Optional: your framework's route templates, so
      // /practice/abc-123 counts as /practice/[id].
      routeTemplates: ['/practice/[id]', '/lessons/[lessonId]'],
    },
  },
})

// Using <MushiProvider> from 'mushi-mushi/react'? Put the same
// capture block in its config.`
}

const SEVERITY_RANK: Record<string, number> = { critical: 0, error: 0, high: 0, warn: 1, warning: 1, medium: 1, info: 2, low: 2 }

function rank(severity: string | undefined): number {
  return SEVERITY_RANK[(severity ?? 'info').toLowerCase()] ?? 2
}

export interface CodeCheckGroup<F> {
  gate: string
  /** The worst severity rank in the group (0 = error). */
  worst: number
  findings: F[]
}

/**
 * Findings grouped by the check that raised them, worst group first and worst finding first
 * inside it (2026-11-18: WARN led ERROR, and every card repeated its check's name).
 */
export function codeCheckGroups<F extends { severity?: string; gate?: string }>(findings: readonly F[]): CodeCheckGroup<F>[] {
  const by = new Map<string, F[]>()
  for (const f of findings) {
    const g = f.gate ?? 'other'
    by.set(g, [...(by.get(g) ?? []), f])
  }
  return [...by]
    .map(([gate, list]) => {
      const sorted = list.map((f, i) => ({ f, i })).sort((a, b) => rank(a.f.severity) - rank(b.f.severity) || a.i - b.i).map((x) => x.f)
      return { gate, worst: rank(sorted[0]?.severity), findings: sorted }
    })
    .sort((a, b) => a.worst - b.worst || b.findings.length - a.findings.length)
}

/** An open finding of a check, as the page reads it. */
export interface MapFinding {
  id: string
  message: string
  severity?: string
  /** `suspected`: inferred, never drawn red. Absent on an older server (then checked). */
  evidence?: 'checked' | 'suspected'
  rule_id?: string | null
  file_path?: string | null
  line?: number | null
  node_id?: string | null
  suggested_fix?: unknown
  created_at?: string | null
  gate?: string
  gate_run_id?: string
  /** Dismissed: the API sends it too, the page never lists or counts it. */
  allowlisted?: boolean | null
}

export function severityOf(severity: string | undefined): 'error' | 'warn' | 'info' {
  return (['error', 'warn', 'info'] as const)[rank(severity)]!
}

/** What the check says to do about it, when it says something a person can read. */
export function fixWords(suggested: unknown): string | null {
  if (suggested === null || typeof suggested !== 'object') return null
  const s = suggested as { explanation?: unknown; add_to_inventory?: { page_id?: unknown; testid?: unknown } }
  if (typeof s.explanation === 'string' && s.explanation.trim()) return s.explanation
  if (s.add_to_inventory?.testid) return `Add "${String(s.add_to_inventory.testid)}" to the page "${String(s.add_to_inventory.page_id)}" in the map file.`
  return null
}

/** How the newest run of a check ended. */
export function gateRunState(status: string): { mark: RunStatus; word: string } {
  switch (status) {
    case 'pass':
      return { mark: 'passed', word: 'Passed' }
    case 'fail':
      return { mark: 'failed', word: 'Found problems' }
    case 'running':
    case 'queued':
      return { mark: 'running', word: 'Running' }
    case 'warn':
      return { mark: 'waiting', word: 'Passed with warnings' }
    case 'skipped':
      return { mark: 'cancelled', word: 'Skipped' }
    case 'error':
      return { mark: 'failed', word: 'Could not run' }
    default:
      return { mark: 'idle', word: status }
  }
}

export type InventoryTab = 'stories' | 'tree' | 'gates' | 'discovery' | 'yaml'

export const INVENTORY_TABS: Array<{ id: InventoryTab; label: string }> = [
  { id: 'stories', label: 'User stories' },
  { id: 'tree', label: 'All actions' },
  { id: 'gates', label: 'Code checks' },
  { id: 'discovery', label: 'Discovery' },
  { id: 'yaml', label: 'Map file' },
]

/**
 * The tab an address opens. The live probes are in each action and the crawl's differences are one of the
 * code checks, so their old tabs lead there; a link to one action opens it on All actions.
 */
export function inventoryTab(params: URLSearchParams): InventoryTab {
  const raw = params.get('tab')
  if (raw === 'synthetic') return 'tree'
  if (raw === 'drift') return 'gates'
  if (raw === null && params.has('action')) return 'tree'
  return INVENTORY_TABS.find((t) => t.id === raw)?.id ?? 'stories'
}

/** The address of another tab: the thing that was open does not come along, the app does. */
export function tabSearch(from: URLSearchParams, tab: InventoryTab, open: Record<string, string> = {}): string {
  const next = new URLSearchParams(from)
  for (const key of ['tab', 'story', 'action', 'finding', 'map']) next.delete(key)
  if (tab !== 'stories') next.set('tab', tab)
  for (const [key, value] of Object.entries(open)) next.set(key, value)
  return next.toString()
}
