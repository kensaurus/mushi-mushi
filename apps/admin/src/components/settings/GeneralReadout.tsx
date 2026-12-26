/**
 * FILE: apps/admin/src/components/settings/GeneralReadout.tsx
 * PURPOSE: Settings → General for someone who may not change it: the same topics as GeneralPanel's
 *          form, in the same order, with what is saved in words. The server takes these settings from
 *          an owner or admin only, so no field stands here (ADR 0147). What Advanced holds needs no
 *          second click to unfold: a value is one line where its form was several.
 */

import type { ReactNode } from 'react'
import { effectiveModelId, modelLabel } from '../../lib/claudeModels'
import { SettingsFold } from '../ui/DeveloperDetails'
import { GENERAL_DEFAULTS } from './generalDefaults'
import { Readout, SettingsList, SettingsRow, SettingValue, type RowStatusValue } from './SettingsRow'

interface SavedGeneral {
  crawler_base_url?: string | null
  slack_channel_id?: string
  slack_webhook_url_set?: boolean
  sentry_dsn?: string
  sentry_webhook_secret_set?: boolean
  sentry_consume_user_feedback?: boolean
  supabase_project_ref?: string | null
  stage1_model?: string
  stage2_model?: string
  judge_model?: string
  claude_default_model?: string
  stage1_confidence_threshold?: number
  dedup_threshold?: number
  crawl_max_pages_per_day?: number
  crawl_max_runs_per_day?: number
  tdd_max_gens_per_day?: number
}

interface Props {
  saved: SavedGeneral
  /** The Slack row's state, and its test button for who may press it. */
  slack: { status: RowStatusValue; action: ReactNode; result: ReactNode }
  sentryStatus: RowStatusValue
  supabaseStatus: RowStatusValue
  branchPattern: string
  widgetLine: string
  advanced: { open: boolean; onToggle: () => void }
  /** The app's settings that save on their own (GeneralPanel's children). */
  children?: ReactNode
  /** Closing your own account: yours whatever your role. */
  closeAccount: ReactNode
}

const percent = (v: number) => `${Math.round(v * 100)}%`

export function GeneralReadout({ saved, slack, sentryStatus, supabaseStatus, branchPattern, widgetLine, advanced, children, closeAccount }: Props) {
  return (
    <>
      <SettingsList title="Your app">
        <SettingsRow
          id="web-address"
          title="Web address"
          purpose="Screens and acceptance checks use it."
          action={<SettingValue>{saved.crawler_base_url || 'Not set'}</SettingValue>}
        />
        <SettingsRow
          id="slack"
          title="Bug alerts in Slack"
          purpose="Posts each new bug with Review and Fix buttons. Not the team Slack bot."
          status={slack.status}
          action={slack.action}
          below={
            <>
              <Readout items={[['Channel ID', saved.slack_channel_id]]} />
              {slack.result}
            </>
          }
        />
      </SettingsList>

      {children}

      <SettingsFold
        id="settings-advanced"
        title="Advanced"
        holds={['Sentry', 'Slack webhook', 'Supabase link', 'Bug sorting', 'Daily limits', 'Widget line', 'Close account']}
        open={advanced.open}
        onToggle={advanced.onToggle}
        bodyId="settings-advanced-body"
        toggleTestId="settings-advanced-toggle"
      />
      {advanced.open ? (
        <div id="settings-advanced-body" className="space-y-4">
          <SettingsList title="Connections">
            <SettingsRow
              id="slack-webhook"
              title="Older Slack webhook"
              tag="Older Slack alerts"
              purpose="A simpler way to post alerts, without threads or buttons."
              action={<SettingValue>{saved.slack_webhook_url_set ? 'Saved' : 'Not set'}</SettingValue>}
            />
            <SettingsRow
              id="error-tracking"
              title="Sentry"
              purpose="Turns production errors and Sentry user feedback into Mushi Mushi reports."
              status={sentryStatus}
              below={
                <Readout
                  items={[
                    ['Sentry DSN', saved.sentry_dsn ? 'Saved' : ''],
                    ['Webhook secret', saved.sentry_webhook_secret_set ? 'Saved' : ''],
                    ['User feedback becomes reports', (saved.sentry_consume_user_feedback ?? true) ? 'On' : 'Off'],
                  ]}
                />
              }
            />
            <SettingsRow
              id="supabase"
              title="Supabase project"
              tag="Read-only database link"
              purpose="Diagnoses can read its schema, advisors, edge functions and logs. Mushi Mushi never writes to it."
              status={supabaseStatus}
              action={<SettingValue>{saved.supabase_project_ref || 'Not set'}</SettingValue>}
            />
          </SettingsList>

          <SettingsList id="bug-sorting" title="Bug sorting" description="How the AI scores, groups and fixes incoming bugs.">
            <SettingsRow
              title="AI models"
              purpose="Mushi Mushi picks a model for each job."
              below={
                <Readout
                  items={[
                    ['Diagnosis model', modelLabel(effectiveModelId(saved.stage2_model, 'diagnosis'))],
                    ['Quick check model', modelLabel(effectiveModelId(saved.stage1_model, 'quick_check'))],
                    ['Review model', modelLabel(effectiveModelId(saved.judge_model, 'judge'))],
                    ['Fix model', modelLabel(effectiveModelId(saved.claude_default_model, 'fix'))],
                  ]}
                />
              }
            />
            <SettingsRow
              title="Quick check confidence"
              tag="Second-opinion threshold"
              purpose="A fast first pass sorts the easy bugs. Below this confidence, the diagnosis model above takes a second look."
              action={<SettingValue>{percent(saved.stage1_confidence_threshold ?? GENERAL_DEFAULTS.stage1_confidence_threshold)}</SettingValue>}
            />
            <SettingsRow
              title="Grouping similar bugs"
              tag="How alike duplicates must be"
              purpose="Higher: only near-identical reports merge. Lower: fewer duplicates, but unrelated bugs may end up together."
              action={<SettingValue>{percent(saved.dedup_threshold ?? GENERAL_DEFAULTS.dedup_threshold)}</SettingValue>}
            />
            <SettingsRow
              id="fix-branch"
              title="Fix branch names"
              purpose="The name of each branch Mushi Mushi opens for a fix, one per bug."
              action={
                <SettingValue>
                  <code className="wrap-anywhere">{branchPattern}</code>
                </SettingValue>
              }
            />
          </SettingsList>

          <SettingsList
            id="daily-limits"
            title="Daily limits"
            description="Caps on automatic work each day. When one is reached, new runs wait until midnight UTC instead of running up a bill."
          >
            <SettingsRow title="Web pages read per day" purpose="Pages Firecrawl may read across all crawls." action={<SettingValue>{saved.crawl_max_pages_per_day ?? GENERAL_DEFAULTS.crawl_max_pages_per_day}</SettingValue>} />
            <SettingsRow title="Crawls per day" purpose="How many separate crawls of your app may start." action={<SettingValue>{saved.crawl_max_runs_per_day ?? GENERAL_DEFAULTS.crawl_max_runs_per_day}</SettingValue>} />
            <SettingsRow title="Tests written per day" purpose="How many browser tests Mushi Mushi may write from your user stories." action={<SettingValue>{saved.tdd_max_gens_per_day ?? GENERAL_DEFAULTS.tdd_max_gens_per_day}</SettingValue>} />
          </SettingsList>

          <SettingsList title="Feedback widget" description="The bug-report button inside your app.">
            <SettingsRow
              id="widget"
              title="“Bug reports by Mushi Mushi” line"
              tag="On for Free, off for paid"
              purpose="A small line at the foot of the widget that links to Mushi Mushi. On by default for Free, off for paid and self-hosted."
              action={<SettingValue>{widgetLine}</SettingValue>}
            />
          </SettingsList>
          {closeAccount}
        </div>
      ) : null}
    </>
  )
}
