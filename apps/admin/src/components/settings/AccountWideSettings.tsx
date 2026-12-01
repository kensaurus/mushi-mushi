/**
 * FILE: apps/admin/src/components/settings/AccountWideSettings.tsx
 * PURPOSE: Settings › General is about one app, but it also held tools for the
 *          whole account: onboarding emails, the team Slack bot and (for Mushi
 *          staff) the console help index (live walk 2026-12-01). They now sit
 *          together at the foot of the tab under one label, "For every app",
 *          so nobody changes them thinking it only touches the open app.
 */

import { ConsoleHelpPanel } from '../ConsoleHelpPanel'
import { SlackBotCard } from '../ops/SlackBotCard'
import { useEntitlements } from '../../lib/useEntitlements'
import { SETTINGS_SECTION_IDS } from '../../lib/settingsTabs'
import { LifecycleEmailsToggle } from './LifecycleEmailsToggle'

/** @internal Exported for tests. */
export const ACCOUNT_WIDE_HEADING = 'For every app'
const ACCOUNT_WIDE_LINE = 'For your whole account, not only the app you have open.'

export function AccountWideSettings() {
  const entitlements = useEntitlements()
  return (
    <section
      id={SETTINGS_SECTION_IDS.accountWide}
      aria-labelledby="settings-account-wide-heading"
      className="scroll-mt-6 space-y-3 border-t border-edge-subtle pt-4"
      data-testid="settings-account-wide"
    >
      <div>
        <h2 id="settings-account-wide-heading" className="text-sm font-semibold text-fg">
          {ACCOUNT_WIDE_HEADING}
        </h2>
        <p className="max-w-prose text-xs text-fg-muted">{ACCOUNT_WIDE_LINE}</p>
      </div>
      {/* Account-scoped; saves on toggle, independent of the app's form above. */}
      <LifecycleEmailsToggle />
      {/* The team's own Slack bot for Ops; one per team, not per app. */}
      <SlackBotCard id={SETTINGS_SECTION_IDS.opsSlackBot} />
      {/* Only Mushi staff can rebuild the shared help index; everyone else saw
          a card ending "Nothing to do here" (first-time user test, 2026-10-28). */}
      {entitlements.isSuperAdmin ? <ConsoleHelpPanel /> : null}
    </section>
  )
}
