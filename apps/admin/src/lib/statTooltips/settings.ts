/**
 * FILE: apps/admin/src/lib/statTooltips/settings.ts
 * PURPOSE: Human-readable StatCard tooltips for the Settings snapshot strip.
 */

import type { MetricTooltipData } from '../../components/ui'
import type { SettingsStats } from '../../components/settings/types'
import { slackAlertsReady } from '../../components/settings/slackAlertStatus'
import { metricTip } from '../metricTooltipBuilder'
import { consoleDate } from '../format'

type Opts = { plainLanguage?: boolean }

export function byokTooltip(stats: SettingsStats, opts: Opts = {}): MetricTooltipData {
  const plain = opts.plainLanguage ?? false
  const takeaway =
    stats.byokKeysConfigured === 0
      ? plain
        ? 'No custom API keys yet — Mushi Mushi uses platform keys until you add Anthropic, OpenAI, or Firecrawl keys.'
        : 'No BYOK keys configured — agents use Mushi Mushi platform keys until you add Anthropic, OpenAI, or Firecrawl keys.'
      : `${stats.byokKeysPassing} passing, ${stats.byokKeysFailing} failing, ${stats.byokKeysUntested} untested of ${stats.byokKeysConfigured} configured key${stats.byokKeysConfigured === 1 ? '' : 's'}.`

  return metricTip(
    plain ? 'Your own API keys for LLM and web-research providers.' : 'Bring-your-own-key credentials stored for LLM and crawl providers.',
    'Counts configured refs on project_settings (Anthropic, OpenAI, Firecrawl) and their last test status — ok, error*, or untested.',
    takeaway,
    stats.byokKeysFailing > 0
      ? { tone: 'warn', text: `${stats.byokKeysFailing} key${stats.byokKeysFailing === 1 ? '' : 's'} failing probe — re-test in LLM keys tab.` }
      : stats.byokKeysUntested > 0
        ? { tone: 'info', text: `${stats.byokKeysUntested} key${stats.byokKeysUntested === 1 ? '' : 's'} never probed — run Test connection.` }
        : undefined,
  )
}

export function byokDetail(stats: SettingsStats): string {
  return `${stats.byokKeysPassing} passing · ${stats.byokKeysFailing} failing · ${stats.byokKeysUntested} untested`
}

export function sdkTooltip(stats: SettingsStats): MetricTooltipData {
  const takeaway = stats.sdkConfigEnabled
    ? `Reporter widget config is enabled${stats.sdkConfigUpdatedAt ? ` — last updated ${consoleDate(stats.sdkConfigUpdatedAt, { time: true })}.` : '.'}`
    : 'SDK widget config is off — enable to customize reporter capture chrome and defaults.'

  return metricTip(
    'Whether the in-app reporter widget configuration is enabled for this project.',
    'Reads project_settings.sdk_config_enabled and sdk_config_updated_at for the active project.',
    takeaway,
    !stats.sdkConfigEnabled
      ? { tone: 'info', text: 'Widget off — reporters can still send bugs via API key; styling uses defaults.' }
      : undefined,
  )
}

export function sdkDetail(stats: SettingsStats): string {
  return stats.sdkConfigUpdatedAt
    ? `Updated ${consoleDate(stats.sdkConfigUpdatedAt, { time: true })}`
    : 'Reporter capture + widget config'
}

export function routingTooltip(stats: SettingsStats, opts: Opts = {}): MetricTooltipData {
  const plain = opts.plainLanguage ?? false
  const partialSlack = stats.slackConfigured && stats.slackCanPost === false
  const configured = [slackAlertsReady(stats) && 'Slack', stats.sentryConfigured && 'Sentry'].filter(Boolean)
  const takeaway = partialSlack
    ? 'Slack is saved, but alerts cannot be sent until a bot and a channel, or a webhook, is set.'
    : configured.length > 0
      ? `${configured.join(' and ')} can receive alerts. Full setup lives under Integrations.`
      : plain
        ? 'No Slack or Sentry routing on General tab — add webhooks for new-bug notifications.'
        : 'No Slack or Sentry routing on General tab — add webhooks for triage notifications.'

  return metricTip(
    'Whether bug alerts can be sent to Slack, and whether a Sentry DSN is saved.',
    'Slack can send when a webhook is saved, or a channel is saved and a bot can post. Sentry is the DSN on project settings.',
    takeaway,
    partialSlack
      ? { tone: 'warn', text: 'Finish Slack under Integrations, or paste a webhook on General.' }
      : undefined,
  )
}

export function routingDetail(): string {
  return 'General tab — full integrations live under Integrations'
}

export function classifierTooltip(stats: SettingsStats, opts: Opts = {}): MetricTooltipData {
  const plain = opts.plainLanguage ?? false
  const model = stats.stage2Model?.replace('claude-', '') ?? 'default'
  const takeaway = stats.autofixEnabled
    ? plain
      ? `Classification uses ${model}; auto-fix is on — Mushi Mushi can open PRs when GitHub is connected.`
      : `Stage-2 classifier uses ${model}; autofix is enabled — started fixes can open PRs when repo is connected.`
    : plain
      ? `Classification uses ${model}; auto-fix is off — reports get a plain-English read but no draft PR.`
      : `Stage-2 classifier uses ${model}; autofix is off — triage runs but fixes do not start on their own.`

  return metricTip(
    plain
      ? 'Which LLM writes plain-English reads and whether auto-fix draft PRs are enabled.'
      : 'LLM model used for stage-2 classification and whether automatic fixes are on.',
    'Reads project_settings.stage2_model and autofix_enabled. Default model applies when stage2_model is null.',
    takeaway,
    !stats.autofixEnabled
      ? { tone: 'info', text: 'Autofix off — enable in General tab once repo integration is ready.' }
      : !stats.githubRepoConfigured
        ? { tone: 'info', text: 'Autofix enabled but no GitHub repo — connect under Integrations.' }
        : undefined,
  )
}

export function classifierDetail(stats: SettingsStats): string {
  return stats.autofixEnabled ? 'Autofix enabled' : 'Autofix off · repo optional'
}
