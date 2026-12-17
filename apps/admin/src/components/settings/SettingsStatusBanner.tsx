/**
 * FILE: apps/admin/src/components/settings/SettingsStatusBanner.tsx
 * PURPOSE: The one alert at the top of a Settings tab (ADR 0147): the most
 *          important thing to do, with its button, and nothing when nothing
 *          needs the person. General, where Settings opens, shows the most
 *          urgent of keys, the widget, the fix-branch pattern and Slack; SDK &
 *          connection shows the widget being off. The AI keys tab has its own,
 *          which names the key (ByokPanel), and the other tabs have none.
 *          An optional step, a key to test or a copy to tidy up is said by its
 *          row and the tab's count, never up here.
 *          Key problems are counted from the same saved-keys list the AI keys
 *          rows use (`keySummary`), so the alert and the rows always agree; the
 *          server's counts are only used when that list could not be read.
 *          Sentry counts as set up when a DSN is saved, or when the shared
 *          Integrations verdict is Working (auth token + org slug, issues
 *          coming in).
 */

import { Btn } from '../ui'
import { usePageCopy } from '../../lib/copy'
import { SettingsAlert } from './SettingsAlert'
import { keysNeedingAction, keysToTidy, type KeySummary } from './keyStatus'
import type { SettingsStats, SettingsTabId } from './types'
import { slackAlertsReady } from './slackAlertStatus'
import type { ConnectionView } from '../../lib/integrationConnection'

interface Props {
  stats: SettingsStats
  /** The tab it stands on; each tab shows only what it can fix, General what matters most. */
  tab?: SettingsTabId
  /** Counts from keyStatus.summarizeKeys; null when the key list is unavailable. */
  keySummary?: KeySummary | null
  /** A usable Anthropic key exists (pooled or legacy). */
  hasAnthropicKey?: boolean
  /**
   * The shared Integrations Sentry verdict (`useSentryConnection`). Null
   * while that read is still unknown. A Working verdict counts like a
   * saved DSN.
   */
  sentry?: ConnectionView | null
  onTab?: (tab: SettingsTabId) => void
  /**
   * The saved fix-branch pattern breaks the current rule (fixes fall back to
   * the default). It sat halfway down General; it now leads with the keys.
   */
  branchPatternInvalid?: boolean
  /** Scroll to the Fix branch names row. */
  onFixBranch?: () => void
}

const BRANCH_LINE = 'Your saved fix branch pattern is no longer allowed, so fixes use the default.'

type BannerPriority =
  | 'keys_attention'
  | 'keys_expiring'
  | 'no_anthropic'
  | 'sdk_off'
  | 'keys_unchecked'
  | 'keys_tidy'
  | 'routing_optional'
  | 'slack_incomplete'
  | 'healthy'

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`
}

/** @internal Exported for tests only. Pure: which banner to show. */
export function settingsBannerPriority(
  stats: SettingsStats,
  keySummary: KeySummary | null | undefined,
  hasAnthropicKey: boolean,
  sentry?: ConnectionView | null,
): BannerPriority {
  const attention = keySummary ? keySummary.attention : stats.byokKeysFailing
  const unchecked = keySummary ? keySummary.checking : stats.byokKeysUntested
  if (attention > 0) return 'keys_attention'
  if ((keySummary ? keySummary.expiring : (stats.byokKeysExpiring ?? 0)) > 0) return 'keys_expiring'
  if (!hasAnthropicKey) return 'no_anthropic'
  if (!stats.sdkConfigEnabled) return 'sdk_off'
  if (unchecked > 0) return 'keys_unchecked'
  if (keySummary && keysToTidy(keySummary) > 0) return 'keys_tidy'
  // slackConfigured is "any Slack field is saved". That includes a channel
  // id with no bot, which cannot send. slackCanPost is the send check.
  if (stats.slackConfigured && stats.slackCanPost === false) return 'slack_incomplete'
  // A saved DSN counts. So does the same Working verdict the Integrations
  // card shows (token + org slug, issues imported) — otherwise this banner
  // stays on the connect-Sentry nudge while that row says Working. Null
  // (still loading, or the read failed) and any other state do not count.
  const sentryReady = stats.sentryConfigured || sentry?.state === 'working'
  if (!slackAlertsReady(stats) && !sentryReady) return 'routing_optional'
  return 'healthy'
}

export function SettingsStatusBanner({
  stats,
  tab = 'general',
  keySummary = null,
  hasAnthropicKey = stats.byokAnthropicConfigured,
  sentry = null,
  onTab,
  branchPatternInvalid = false,
  onFixBranch,
}: Props) {
  const copy = usePageCopy('/settings')
  const actions = copy?.actionLabels ?? {}
  const projectLabel = stats.projectName ?? 'this project'
  const go = (to: SettingsTabId, label: string) =>
    onTab ? (
      <Btn kind="open" size="sm" variant="ghost" onClick={() => onTab(to)}>
        {label}
      </Btn>
    ) : null
  const fixBranch = onFixBranch ? (
    <Btn kind="open" size="sm" variant="ghost" onClick={onFixBranch} className="whitespace-nowrap" data-testid="settings-banner-fix-branch">
      Fix pattern
    </Btn>
  ) : null

  if (tab === 'sdk') {
    if (stats.sdkConfigEnabled) return null
    return (
      <SettingsAlert
        tone="warn"
        title="The bug widget is off."
        action={
          <Btn kind="open" size="sm" variant="ghost" to="/connect#connect-sdk">
            Turn it on in Connect
          </Btn>
        }
      >
        {`People using ${projectLabel} can't send bug reports.`}
      </SettingsAlert>
    )
  }
  if (tab !== 'general') return null

  const priority = settingsBannerPriority(stats, keySummary, hasAnthropicKey, sentry)
  // Problems first. A broken pattern only falls back to the default, so a
  // bigger problem (keys, the widget off) keeps the alert and the pattern
  // rides along; below those, the pattern leads.
  const carried = branchPatternInvalid ? (
    <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1" data-testid="settings-banner-branch">
      <span>{BRANCH_LINE}</span>
      {fixBranch}
    </span>
  ) : null

  switch (priority) {
    case 'keys_attention': {
      // The same count as the AI keys tab badge: every key whose row asks
      // for something, tidy-up included (round-3 review 2026-11-19).
      const n = keySummary ? keysNeedingAction(keySummary) : stats.byokKeysFailing
      const broken = keySummary ? keySummary.attention : n
      const tidy = keySummary ? keysToTidy(keySummary) : 0
      const rest = n - broken - tidy
      const parts = [
        `${broken} not working`,
        tidy > 0 ? `${tidy} to tidy up` : null,
        rest > 0 ? `${rest} to check or replace` : null,
      ].filter(Boolean)
      return (
        <SettingsAlert
          tone="danger"
          // The title counts every problem the alert lists: the keys, plus the
          // branch pattern when it rides along (round-2 review 2026-11-18).
          title={
            branchPatternInvalid
              ? `${plural(n, 'key')} and the fix branch pattern need your attention.`
              : `${plural(n, 'key')} ${n === 1 ? 'needs' : 'need'} your attention.`
          }
          action={go('byok', actions.byok ?? 'Fix keys')}
        >
          {parts.length > 1 ? `${parts.join(', ')}.` : null}
          {carried}
        </SettingsAlert>
      )
    }
    case 'keys_expiring': {
      const n = keySummary ? keySummary.expiring : (stats.byokKeysExpiring ?? 0)
      return (
        <SettingsAlert tone="warn" title={`${plural(n, 'key')} ${n === 1 ? 'expires' : 'expire'} within a week.`} action={go('byok', 'Replace keys')}>
          Add a new key before the old one stops.
          {carried}
        </SettingsAlert>
      )
    }
    case 'sdk_off':
      return (
        <SettingsAlert tone="warn" title="The bug widget is off." action={go('sdk', actions.sdk ?? 'Open SDK & connection')}>
          {`People using ${projectLabel} can't send bug reports.`}
          {carried}
        </SettingsAlert>
      )
    default:
  }
  if (branchPatternInvalid) {
    return (
      <SettingsAlert tone="warn" title="Fix branch pattern no longer allowed." action={fixBranch}>
        Fixes use the default pattern until you reset or edit it.
      </SettingsAlert>
    )
  }
  if (priority === 'slack_incomplete') {
    return (
      <SettingsAlert
        tone="warn"
        title="Slack alerts cannot be sent yet."
        action={
          <Btn kind="open" size="sm" variant="ghost" to="/integrations/config#slack">
            Finish Slack setup
          </Btn>
        }
      >
        Add Mushi Mushi to Slack and pick a channel, or paste a webhook.
      </SettingsAlert>
    )
  }
  return null
}
