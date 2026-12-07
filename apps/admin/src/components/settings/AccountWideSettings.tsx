/**
 * FILE: apps/admin/src/components/settings/AccountWideSettings.tsx
 * PURPOSE: Settings › General is about one app, but it also held tools for the
 *          whole account: onboarding emails and the team Slack bot (live walk
 *          2026-12-01). They sit together at the foot of the tab under one
 *          label, "For every app", so nobody changes them thinking it only
 *          touches the open app. The console help index is not an app setting
 *          at all: it serves every workspace, so it moved to Health › Mushi
 *          Mushi's AI & jobs beside the server doctor (re-check 2026-12-01, U13).
 */

import { SlackBotCard } from '../ops/SlackBotCard'
import { SETTINGS_SECTION_IDS } from '../../lib/settingsTabs'
import { CloseAccountCard } from './CloseAccountCard'
import { LifecycleEmailsToggle } from './LifecycleEmailsToggle'
import { TwoStepSignInCard } from '../security/TwoStepSignInCard'
import { SlackLinksCard } from '../security/SlackLinksCard'

/** @internal Exported for tests. */
export const ACCOUNT_WIDE_HEADING = 'For every app'
const ACCOUNT_WIDE_LINE = 'For your whole account, not only the app you have open.'

export function AccountWideSettings() {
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
      {/* Your own sign-in: an authenticator app as a second step (ADR 0093). */}
      <TwoStepSignInCard id={SETTINGS_SECTION_IDS.twoStep} />
      {/* The Slack accounts whose button presses act as you (ADR 0093). */}
      <SlackLinksCard id={SETTINGS_SECTION_IDS.slackLinks} />
      {/* Account-scoped; saves on toggle, independent of the app's form above. */}
      <LifecycleEmailsToggle />
      {/* The team's own Slack bot for Ops; one per team, not per app. */}
      <SlackBotCard id={SETTINGS_SECTION_IDS.opsSlackBot} />
      {/* Last on the page: it cannot be undone. */}
      <CloseAccountCard id={SETTINGS_SECTION_IDS.closeAccount} />
    </section>
  )
}
