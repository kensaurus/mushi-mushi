/**
 * FILE: packages/server/supabase/functions/api/routes/ask-mushi-state.ts
 * PURPOSE: What an ordinary question in Ask Mushi knows about the setup of the
 *          app on screen, so that "Why do I get no alerts?" is answered from how
 *          the app is really set up.
 *
 * Facts only, in our own words: steps, dates, names of chats, switches, console
 * pages. Never an address, a key, a key's name, a repo, or a text somebody wrote.
 * A read that failed or took too long is "not known", never "off" or "not done".
 * Everything is read from our own database; nothing here asks GitHub or Slack.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { effectiveAutofixMode } from '../../_shared/autofix-mode.ts'
import { isAgentAccount } from '../../_shared/fix-decisions.ts'
import { log } from '../../_shared/logger.ts'
import { errorForLog } from '../../_shared/log-error.ts'
import { revokedKeyInUse } from '../../_shared/revoked-key.ts'
import { SETUP_COLUMNS, SETUP_SETTINGS, setupChannels, setupValues } from '../../_shared/setup-settings.ts'
import { loadProjectSetupSignals, type ProjectSetupSignals, type SetupRead } from '../../_shared/setup-signals.ts'
import { evaluateSetupSteps, type SetupStepId } from '../../_shared/setup-steps.ts'
import { canManageProjectSdkConfig } from '../helpers.ts'
import { knownSetupGaps, type ProjectGaps } from './setup-gaps.ts'

type Row = Record<string, unknown>

/** The longest any of these reads may hold up an answer. They run at once, beside the turn's own reads. */
const READ_MS = 1_200

const NOT_KNOWN = 'not known (it could not be read just now)'
const CHATS_PAGE = '[Connect Slack, Discord or Teams](/integrations/config#integrations-slack)'
const ALERTS_PAGE = '[Alerts](/integrations/config)'
const AUTOFIX_PAGE = '[Automatic fixes](/integrations/config)'
const BUTTON_PAGE = '[Bug button settings](/projects)'

/** The reads each step's answer rests on. A step without an entry needs none. */
const STEP_READS: Partial<Record<SetupStepId, readonly SetupRead[]>> = {
  api_key_generated: ['project_api_keys'],
  sdk_installed: ['project_api_keys'],
  first_report_received: ['project_api_keys', 'counts'],
  github_connected: ['project_settings', 'project_repos', 'projects', 'organization_integration_settings'],
  sentry_connected: ['project_settings', 'projects', 'organization_integration_settings'],
  first_fix_dispatched: ['counts'],
  first_qa_story_passing: ['qa_stories'],
}

/** What was checked, and what an open gap means, by its id: a gap's own text can hold a repo, a key's name or a provider's message. */
const GAPS: Record<string, { name: string; open: string }> = {
  github_access: { name: 'GitHub access', open: 'Mushi Mushi does not have all the GitHub access it needs, so fixes or CI re-runs can fail.' },
  review_followup_key: { name: 'review changes', open: 'Review changes do not start, because of their Cursor key or its credits.' },
  autofix_agent_key: { name: 'automatic fixes', open: 'Automatic fixes do not start, because of the Cursor key or its credits.' },
  deploy_events: { name: 'deploys', open: 'Mushi Mushi saw no recent deploy, so reporters are not told when their fix is live.' },
  slack_bot_token: { name: 'Slack', open: 'Slack does not let Mushi Mushi post, so alerts to Slack do not arrive.' },
  llm_budget: { name: 'the AI budget', open: 'The monthly AI budget is used up, so new bugs are not explained or fixed.' },
}

/** The value, or null when it failed or was too slow. Never rejects. */
async function known<T>(what: string, read: PromiseLike<T>): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('too slow')), READ_MS) })
  try {
    return await Promise.race([read, late])
  } catch (err) {
    log.warn('ask-mushi answers without a part of the setup', { what, error: errorForLog(err) })
    return null
  } finally {
    clearTimeout(timer)
  }
}

async function readSettings(db: SupabaseClient, projectId: string): Promise<{ row: Row | null }> {
  const { data, error } = await db
    .from('project_settings')
    .select(`${SETUP_COLUMNS}, sdk_widget_launcher, autofix_mode, autofix_enabled`)
    .eq('project_id', projectId)
    .maybeSingle()
  if (error) throw new Error(error.message)
  return { row: (data as Row | null) ?? null }
}

async function readSignals(db: SupabaseClient, projectId: string) {
  const failed = new Set<SetupRead>()
  const signals = (await loadProjectSetupSignals(db, [projectId], { failed })).get(projectId)
  if (!signals) throw new Error('no signals')
  return { signals, failed }
}

function day(iso: string, now: number): string {
  const days = Math.max(0, Math.floor((now - Date.parse(iso)) / 86_400_000))
  return `${iso.slice(0, 10)} (${days === 0 ? 'less than a day ago' : days === 1 ? '1 day ago' : `${days} days ago`})`
}

type Signals = { signals: ProjectSetupSignals; failed: ReadonlySet<SetupRead> } | null

function stepLines(read: Signals): string[] {
  if (!read) return [`The setup steps: ${NOT_KNOWN}.`]
  const { signals, failed } = read
  const steps = evaluateSetupSteps(signals)
  const waitsFor = steps.find((s) => s.required && !s.complete)
  const lines = steps.flatMap((s) => {
    // The chats have a line of their own (Discord and Teams count too), and an own AI key is never missing.
    if (s.id === 'slack_connected' || (s.id === 'byok_anthropic' && !s.complete)) return []
    if (s.complete) return [`- ${s.label}: done.`]
    if (STEP_READS[s.id]?.some((r) => failed.has(r))) return [`- ${s.label}: ${NOT_KNOWN}.`]
    const arrived = s.id === 'first_report_received' && signals.reportCount > 0 && waitsFor && waitsFor.id !== s.id
    return [`- ${s.label}: ${arrived ? `not done: bugs arrived, but "${waitsFor.label}" comes first` : 'not done'}. Page: [${s.cta_label}](${s.cta_to})`]
  })
  return ['The setup steps, in order:', ...lines]
}

/** When the app last sent a key that was turned off, by the rule Home and the checklist use. */
const oldKeyAt = ({ signals: s }: NonNullable<Signals>, now: number) => revokedKeyInUse({ revokedSeenAt: s.revokedKeySeenAt, lastSeenAt: s.heartbeat?.last_seen_at, now })

function sdkLines(read: Signals, now: number): string[] {
  if (!read || read.failed.has('project_api_keys')) return [`Mushi Mushi in the app was last seen: ${NOT_KNOWN}.`]
  const { heartbeat } = read.signals
  const revokedAt = oldKeyAt(read, now)
  return [
    `Mushi Mushi in the app was last seen: ${heartbeat ? day(heartbeat.last_seen_at, now) : 'never'}.`,
    ...(revokedAt ? [`The app still sends an API key that was turned off, last on ${day(revokedAt, now)}. Its bugs are refused until it uses a new key. Page: [Generate API key](/onboarding?tab=verify)`] : []),
  ]
}

function buttonLine(row: Row | null, read: Signals, now: number): string {
  // A setting shows nothing in an app that Mushi Mushi is not in.
  if (!read || read.failed.has('project_api_keys')) return `Bug button: whether people see it is ${NOT_KNOWN}.`
  if (!read.signals.hasSdk && !oldKeyAt(read, now)) return 'Bug button: not in the app yet, because Mushi Mushi in the app never checked in.'
  if (row?.sdk_config_enabled === false) return "Bug button: the app's own code decides, the settings here do not reach it."
  const launcher = row?.sdk_widget_launcher
  if (launcher === 'hidden') return `Bug button: hidden. Page: ${BUTTON_PAGE}`
  if (launcher === 'manual' || launcher === 'attach') return "Bug button: opens from a button of the app's own."
  return `Bug button: shown, ${String(setupValues(row)['button.corner'])} of the screen unless the app's own code says otherwise. Page: ${BUTTON_PAGE}`
}

function alertLines(row: Row | null, read: Signals): string[] {
  const values = setupValues(row)
  const slackKnown = read && !read.failed.has('project_settings') && !read.failed.has('projects')
  const slackCannotPost = slackKnown && !read.signals.hasSlack
  const chosen = setupChannels(row)
  const chats = chosen.filter((name) => name !== 'Slack' || !slackCannotPost)
  const off = SETUP_SETTINGS.filter((s) => s.group === 'alerts' && s.type === 'switch' && values[s.id] === false).map((s) => s.what.replace(/^Alert: /, ''))
  const from = values['alerts.from']
  return [
    chats.length ? `Chats that get alerts: ${chats.join(', ')}.` : `Chats that get alerts: none, so no alert reaches a chat. Page: ${CHATS_PAGE}`,
    ...(chosen.length > chats.length ? [`A Slack channel is chosen, but Slack is not connected, so nothing is posted there. Page: ${CHATS_PAGE}`] : []),
    off.length ? `Alerts that are off: ${off.join(', ')}. Page: ${ALERTS_PAGE}` : 'Alerts that are off: none.',
    from === 'low' ? 'New bugs alert from every severity.' : `New bugs alert from severity "${String(from)}"; lower ones send no alert. Page: ${ALERTS_PAGE}`,
  ]
}

function autofixLine(row: Row | null): string {
  const mode = effectiveAutofixMode(row)
  if (mode === 'diagnose_only') return `Auto-fix: off. Page: ${AUTOFIX_PAGE}`
  return mode === 'on_request' ? 'Auto-fix: on, and a fix starts only when a person asks for it.' : 'Auto-fix: on, and fixes can start by themselves.'
}

function gapLines(last: ProjectGaps | null, now: number): string[] {
  if (!last) return ['Other problems with the connections: not known (there is no result from the last day).']
  const read = last.gaps.map((g) => ({ ...g, meaning: GAPS[g.id.split(':')[0]!] })).filter((g) => g.meaning)
  const open = [...new Set(read.filter((g) => g.status === 'gap').map((g) => `- ${g.meaning!.open} Page: [Open the page for it](${g.fixHref})`))]
  const unread = [...new Set(read.filter((g) => g.status === 'unknown').map((g) => g.meaning!.name))]
  return [
    `Problems the last check found, ${day(last.checkedAt, now)}:${open.length ? '' : unread.length ? ' none in what it could read.' : ' none.'}`,
    ...open,
    ...(unread.length ? [`Not known, because the last check could not read it: ${unread.join(', ')}.`] : []),
  ]
}

/**
 * The block for one app. The caller has checked that this person may read it.
 * Answers within {@link READ_MS} whatever the database does.
 */
export async function setupStateBlock(db: SupabaseClient, projectId: string, userId: string): Promise<string> {
  const now = Date.now()
  const [signals, settings, gaps, manages] = await Promise.all([
    known('steps', readSignals(db, projectId)),
    known('settings', readSettings(db, projectId)),
    known('gaps', knownSetupGaps(db, projectId, now)),
    known('role', canManageProjectSdkConfig(db, projectId, userId)),
  ])
  return [
    'How this app is set up (the app open on the page, read by Mushi Mushi for this question):',
    ...stepLines(signals),
    ...sdkLines(signals, now),
    ...(settings
      ? [buttonLine(settings.row, signals, now), ...alertLines(settings.row, signals), autofixLine(settings.row)]
      : [`Bug button, chats that get alerts, alerts and auto-fix: ${NOT_KNOWN}.`]),
    ...gapLines(gaps, now),
    // Only for a person who can press the plan that comes out of it.
    ...(manages && !isAgentAccount(userId) ? ['This person may change the setup: [Set up or fix with one prompt](/onboarding?tab=prompt)'] : []),
  ].join('\n')
}
