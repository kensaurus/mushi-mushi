/**
 * FILE: apps/admin/src/components/settings/SettingsStatusBanner.tsx
 * PURPOSE: The one alert at the top of a Settings tab (ADR 0147), with its button, and nothing when
 *          nothing needs the person. A tab shows only what can be fixed on that tab (lead, 2026-12-18):
 *            General           the saved fix-branch pattern is refused; Slack is half set up
 *            SDK & connection  the bug widget is off
 *            AI keys           its own, which names the key (ByokPanel)
 *          What another tab needs is the count on that tab (`settingsTabCounts`), never a notice here.
 *          An optional step, a key to test or a copy to tidy up is said by its row.
 */

import { Btn } from '../ui'
import { StatusBannerShell } from '../StatusBannerShell'
import { keysNeedingAction, type KeySummary } from './keyStatus'
import type { SettingsStats, SettingsTabId } from './types'

interface Props {
  stats: SettingsStats
  tab: SettingsTabId
  /** The saved fix-branch pattern breaks the current rule (fixes fall back to the default). */
  branchPatternInvalid?: boolean
  /** Scroll to the Fix branch names row. */
  onFixBranch?: () => void
}

/** A Slack setting is saved, but nothing can post: a channel id with no bot (slackCanPost is the send check). */
function slackHalfSet(stats: SettingsStats): boolean {
  return stats.slackConfigured && stats.slackCanPost === false
}

/**
 * How many things on each tab need the person, shown beside its name. Keys are counted from the same
 * saved-keys list the rows use (every row that asks for something, tidy-up included); the server's
 * counts only when that list could not be read.
 */
export function settingsTabCounts(stats: SettingsStats, keySummary: KeySummary | null | undefined, branchPatternInvalid = false): Partial<Record<SettingsTabId, number>> {
  const keys = keySummary ? keysNeedingAction(keySummary) : stats.byokKeysFailing + (stats.byokKeysExpiring ?? 0) + stats.byokKeysUntested
  const general = (branchPatternInvalid ? 1 : 0) + (slackHalfSet(stats) ? 1 : 0)
  return {
    ...(general > 0 ? { general } : {}),
    ...(keys > 0 ? { byok: keys } : {}),
    ...(stats.sdkConfigEnabled ? {} : { sdk: 1 }),
  }
}

export function SettingsStatusBanner({ stats, tab, branchPatternInvalid = false, onFixBranch }: Props) {
  if (tab === 'sdk' && !stats.sdkConfigEnabled) {
    return (
      <StatusBannerShell
        tone="warn"
        title="The bug widget is off"
        subtitle={`People using ${stats.projectName ?? 'this project'} can't send bug reports.`}
        action={
          <Btn kind="open" size="sm" variant="ghost" to="/connect#connect-sdk">
            Turn it on in Connect
          </Btn>
        }
      />
    )
  }
  if (tab !== 'general') return null
  // One alert: the pattern first (every fix uses the default meanwhile); Slack's own row says the rest.
  if (branchPatternInvalid) {
    return (
      <StatusBannerShell
        tone="warn"
        title="Fix branch pattern no longer allowed"
        subtitle="Fixes use the default pattern until you reset or edit it."
        action={
          onFixBranch ? (
            <Btn kind="open" size="sm" variant="ghost" onClick={onFixBranch} className="whitespace-nowrap" data-testid="settings-banner-fix-branch">
              Fix pattern
            </Btn>
          ) : null
        }
      />
    )
  }
  if (slackHalfSet(stats)) {
    return (
      <StatusBannerShell
        tone="warn"
        title="Slack alerts cannot be sent yet"
        subtitle="Add Mushi Mushi to Slack and pick a channel, or paste a webhook."
        action={
          <Btn kind="open" size="sm" variant="ghost" to="/integrations/config#slack">
            Finish Slack setup
          </Btn>
        }
      />
    )
  }
  return null
}
