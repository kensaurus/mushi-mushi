/**
 * FILE: apps/admin/src/components/mcp/mcpLead.ts
 * PURPOSE: What the line at the top of Editor agents says: is an editor connected, since when, and the one
 *          thing in the way. The page's first action is Connect an editor in the bar, so this offers a step
 *          only when Connect does not settle it.
 */

import { formatRelative } from '../ui'
import { pluralizeWithCount } from '../../lib/format'
import { editorCallIsConnected } from './connectedEditors'
import type { McpStats } from './types'

export interface McpLead {
  sentence: string
  tone: 'ok' | 'warn' | 'neutral'
  /** Keys made and never used: said with a link to the key list. */
  unused: number
  next: { label: string; to: 'setup' | 'account-key' } | null
}

export interface McpLeadInput {
  stats: McpStats
  /** An account key that already reaches this app (lib/mcpSetupView.ts accountKeyForProject). */
  accountKey?: { label: string | null } | null
  /** False for a member or viewer: this app's keys are not theirs to make, their own account key is. */
  mayMakeKey?: boolean
}

const PASTE = { label: 'Copy the block', to: 'setup' as const }

export function mcpLead({ stats, accountKey = null, mayMakeKey = true }: McpLeadInput, now = Date.now()): McpLead {
  const say = (sentence: string, tone: McpLead['tone'], next: McpLead['next'] = null, unused = 0): McpLead => ({ sentence, tone, next, unused })
  if (stats.endpointMismatch) {
    return say(`Your editor last called ${stats.lastSeenEndpointHost ?? 'another address'}, not ${stats.expectedEndpointHost ?? 'this console’s'}. Paste the block again.`, 'warn', PASTE)
  }
  const live = stats.connectedKeyCount > 0 && (!stats.lastSeenAt || editorCallIsConnected(stats.lastSeenAt, now))
  if (live) {
    const last = stats.lastSeenAt ? `, last call ${formatRelative(stats.lastSeenAt)}` : ''
    return say(`${pluralizeWithCount(stats.connectedKeyCount, 'editor')} connected${last}`, 'ok', null, stats.neverConnectedCount)
  }
  if (stats.lastSeenAt) return say(`No editor has called in the last 7 days. Last call ${formatRelative(stats.lastSeenAt)}.`, 'neutral')
  // Before the count of unused keys: an account key is one an editor can use now (round-2 review 2026-11-18).
  if (stats.mcpReadKeyCount === 0 && accountKey) {
    return say(`Your account key ${accountKey.label ?? ''} reaches this app. Paste it into your editor.`.replace('  ', ' '), 'neutral', PASTE)
  }
  if (stats.neverConnectedCount > 0) {
    return say(`${pluralizeWithCount(stats.neverConnectedCount, 'editor key')} made, not used yet. Paste the block, then restart your editor.`, 'neutral', PASTE)
  }
  return say(
    stats.reportOnlyKeyCount > 0
      ? 'No editor is connected yet. Your app’s key only sends bug reports; an editor needs its own.'
      : 'No editor is connected yet.',
    'neutral',
    mayMakeKey ? null : { label: 'Use an account key', to: 'account-key' },
  )
}
