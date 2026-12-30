/**
 * FILE: packages/server/supabase/functions/_shared/setup-settings.ts
 * PURPOSE: What an AI agent may propose for one app in a one prompt setup
 *          (ADR 0170), and how each setting reads from and writes to the app's
 *          project_settings row.
 *
 * All of them live in that ONE row, so a press writes everything or nothing.
 * A setting kept anywhere else needs a transaction before it may join.
 *
 * Never add one that signs in, holds a key or an address, spends (the assistant's
 * switch and its key), approves, deletes, decides who gets in, starts or merges a
 * fix, widens what a fix may touch, or takes the bug button or the screenshot
 * notice away. one-prompt-setup.test.ts holds the list.
 */

import { SHORT_FIX_BRANCH_TEMPLATE, validateFixBranchTemplate } from './fix-naming.ts'
import { SDK_WIDGET_POSITIONS, SDK_WIDGET_THEMES, parseAccentColour } from './sdk-config.ts'
import type { SetupSetting, SetupValue } from './setup-core.ts'

type Row = Record<string, unknown>

interface Stored extends SetupSetting {
  column: string
  read: (row: Row) => SetupValue
  /** The column's new value; `row` for a column that holds more than this setting. */
  write: (value: SetupValue, row: Row) => unknown
}

const orEmpty = (v: unknown): string => (typeof v === 'string' ? v : '')
const orNull = (v: SetupValue): unknown => (v === '' ? null : v)

/** An alert switch: absent means on, as every sender reads it (team-notify.ts, plugins.ts). */
function alert(key: string, id: string, what: string, does: string): Stored {
  return { id, group: 'alerts', type: 'switch', what, does, column: 'notification_prefs', read: (r) => prefs(r)[key] !== false, write: (v, r) => ({ ...prefs(r), [key]: v }) }
}
const prefs = (row: Row): Row => (row.notification_prefs && typeof row.notification_prefs === 'object' ? (row.notification_prefs as Row) : {})

/** The pattern Settings would save (settings-research.ts uses the same rule), or null. Empty means the standard one. */
function branchPattern(v: string): string | null {
  if (!v) return SHORT_FIX_BRANCH_TEMPLATE
  try {
    validateFixBranchTemplate(v)
    return v
  } catch {
    return null
  }
}

const SEVERITIES = ['low', 'medium', 'high', 'critical'] as const

const STORED: readonly Stored[] = [
  {
    id: 'button.colour', group: 'button', type: 'text', max: 20, what: 'Feedback button colour',
    does: 'A hex colour such as #3b5bdb, or "auto" to match the app. Black or white text is picked for it.',
    expects: 'a hex colour such as #3b5bdb, or "auto"',
    tidy: (v) => (v.toLowerCase() === 'auto' ? 'auto' : parseAccentColour(v)),
    column: 'sdk_widget_accent', read: (r) => orEmpty(r.sdk_widget_accent) || 'auto', write: (v) => (v === 'auto' ? null : v),
  },
  {
    id: 'button.corner', group: 'button', type: 'choice', choices: SDK_WIDGET_POSITIONS, what: 'Feedback button corner',
    does: 'The corner of the screen the button sits in.',
    column: 'sdk_widget_position', read: (r) => orEmpty(r.sdk_widget_position) || 'bottom-right', write: (v) => v,
  },
  {
    id: 'button.theme', group: 'button', type: 'choice', choices: SDK_WIDGET_THEMES, what: 'Light or dark',
    does: 'auto follows the device, inherit follows the page.',
    column: 'sdk_widget_theme', read: (r) => orEmpty(r.sdk_widget_theme) || 'auto', write: (v) => v,
  },
  {
    id: 'button.label', group: 'button', type: 'text', max: 24, what: 'Feedback button text',
    does: 'The words on the button. Empty shows the bug icon.',
    column: 'sdk_widget_trigger_text', read: (r) => orEmpty(r.sdk_widget_trigger_text), write: orNull,
  },
  {
    id: 'screenshot.notice', group: 'screenshot', type: 'text', max: 200, what: 'Notice under the screenshot',
    does: 'What people read before they send a screenshot. Empty shows the standard notice in their language. It cannot be hidden this way.',
    column: 'sdk_screenshot_sensitive_hint',
    // '' in the column means "hidden", null the standard text (coerceSdkConfigUpdate).
    read: (r) => (r.sdk_screenshot_sensitive_hint === '' ? false : orEmpty(r.sdk_screenshot_sensitive_hint)),
    write: (v) => (v === false ? '' : orNull(v)),
  },
  {
    id: 'assistant.name', group: 'assistant', type: 'text', max: 24, what: 'Assistant tab name',
    does: 'The name of the tab where people ask the in-app assistant. Empty shows "Ask".',
    column: 'assistant_label', read: (r) => orEmpty(r.assistant_label), write: orNull,
  },
  {
    id: 'assistant.greeting', group: 'assistant', type: 'text', max: 400, what: 'Assistant greeting',
    does: 'The first thing the assistant says. Empty shows the standard greeting.',
    column: 'assistant_greeting', read: (r) => orEmpty(r.assistant_greeting), write: orNull,
  },
  {
    id: 'assistant.questions', group: 'assistant', type: 'list', items: 6, max: 120, what: 'Questions to start with',
    does: 'Up to six questions people can press instead of typing. The whole list, with the ones to keep.',
    column: 'assistant_suggestions',
    read: (r) => (Array.isArray(r.assistant_suggestions) ? r.assistant_suggestions.filter((x): x is string => typeof x === 'string') : []),
    write: (v) => v,
  },
  {
    id: 'alerts.from', group: 'alerts', type: 'choice', choices: SEVERITIES, what: 'Alert from this severity',
    does: 'New bugs below this severity send no alert. They still show in the console.',
    column: 'notification_prefs',
    read: (r) => (SEVERITIES.includes(prefs(r).report_severity_min as never) ? (prefs(r).report_severity_min as string) : 'low'),
    write: (v, r) => ({ ...prefs(r), report_severity_min: v }),
  },
  alert('report.classified', 'alerts.bug', 'Alert: new bug sorted', 'Tell the team about each new bug, in the channels that are already connected.'),
  alert('fix.dispatched', 'alerts.fixStarted', 'Alert: fix started', 'Tell the team when an agent starts on a fix.'),
  alert('fix.pr_opened', 'alerts.fixReady', 'Alert: fix ready to look at', 'Tell the team when a fix has a pull request.'),
  alert('intelligence.report', 'alerts.weekly', 'Alert: weekly summary', 'Send the weekly summary of bugs and fixes.'),
  {
    id: 'fixes.branch', group: 'fixes', type: 'text', max: 200, what: 'Fix branch names',
    does: "The name of each branch Mushi Mushi's own fix agent opens. Cursor, GitHub and local agents keep their own names. " +
      'Standard: mushi/fix-{id6}. To match a repo: bugfix/, feature/, hotfix/, refactor/, chore/, docs/, test/ or ci/, then ' +
      'MUSHI-{reportId}-, then lowercase words, {category}, {date} or {shortId}. Empty goes back to the standard one.',
    expects: 'mushi/fix-{id6}, or a type and the report, such as bugfix/MUSHI-{reportId}-{category}',
    tidy: branchPattern,
    column: 'fix_branch_template',
    read: (r) => orEmpty(r.fix_branch_template).trim() || SHORT_FIX_BRANCH_TEMPLATE,
    write: (v) => (v === SHORT_FIX_BRANCH_TEMPLATE ? null : v),
  },
]

/** The list as the core and an agent read it. */
export const SETUP_SETTINGS: readonly SetupSetting[] = STORED

/** Where alerts go, as notifyTeamChannels reads it (team-notify.ts). Only the names leave the server, never an address. */
const CHANNELS = { slack_channel_id: 'Slack', slack_webhook_url: 'Slack', discord_webhook_url: 'Discord', teams_webhook_url: 'Teams' } as const

/** The project_settings columns a setup reads. */
export const SETUP_COLUMNS = [...new Set(STORED.map((s) => s.column)), 'sdk_config_enabled', 'assistant_enabled', ...Object.keys(CHANNELS)].join(', ')

/** The chats that get this app's alerts now. */
export function setupChannels(row: Row | null): string[] {
  return [...new Set(Object.entries(CHANNELS).filter(([column]) => row?.[column]).map(([, name]) => name))]
}

export function setupValues(row: Row | null): Record<string, SetupValue> {
  return Object.fromEntries(STORED.map((s) => [s.id, s.read(row ?? {})]))
}

/** The columns to save for these values. */
export function setupUpdate(write: Record<string, SetupValue>, row: Row | null): Row {
  const update: Row = {}
  // Several settings share notification_prefs: each builds on what the one before it wrote.
  for (const s of STORED) if (s.id in write) update[s.column] = s.write(write[s.id]!, { ...(row ?? {}), ...update })
  // Installed SDKs read this as the config's version.
  if (Object.keys(update).length > 0) update.sdk_config_updated_at = new Date().toISOString()
  return update
}

/** What would keep a change from having an effect, in plain words. */
export function setupNotes(ids: readonly string[], row: Row | null): string[] {
  const groups = new Set(STORED.filter((s) => ids.includes(s.id)).map((s) => s.group))
  const inApp = groups.has('button') || groups.has('screenshot') || groups.has('assistant')
  const notes: string[] = []
  if (inApp && row?.sdk_config_enabled === false) {
    notes.push('Your app keeps its own settings right now, so changes to the button, the notice and the assistant do not show until you turn on "Serve runtime config" (Connect, Customize the report button).')
  } else if (groups.has('button') || groups.has('screenshot')) {
    notes.push("If your app's own code sets one of these, your code's value wins.")
  }
  if (groups.has('assistant') && row?.assistant_enabled !== true) notes.push('The in-app assistant is off, so nobody sees its texts yet.')
  if (groups.has('alerts') && setupChannels(row).length === 0) notes.push('Slack, Discord and Teams are not connected, so no chat gets these alerts yet.')
  if (groups.has('fixes')) notes.push("This names the branches of Mushi Mushi's own fix agent. Cursor, GitHub and local agents keep their own branch names.")
  return notes
}

/** The app's settings pages that stay with the person: an agent has nothing to propose there. */
export const SETUP_YOURS: readonly string[] = [
  'Turning the in-app assistant on, and whose AI key pays for it',
  'Connecting GitHub, Linear, Slack, Discord or Teams',
  'API keys, members, plan and spending',
  'Approving merges and starting fixes',
]
