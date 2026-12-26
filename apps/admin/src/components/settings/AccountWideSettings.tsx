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
import { isCloudMode } from '../../lib/env'
import { SETTINGS_SECTION_IDS } from '../../lib/settingsTabs'
import { LifecycleEmailsToggle } from './LifecycleEmailsToggle'
import { SettingsList } from './SettingsRow'
import { PanelErrorBoundary } from '../PanelErrorBoundary'
import { TwoStepSignInCard } from '../security/TwoStepSignInCard'
import { SlackLinksCard } from '../security/SlackLinksCard'

/** @internal Exported for tests. */
export const ACCOUNT_WIDE_HEADING = 'For every app'
const ACCOUNT_WIDE_LINE = 'For your whole account, not only the app you have open.'

export function AccountWideSettings() {
  return (
    <section id={SETTINGS_SECTION_IDS.accountWide} aria-label={ACCOUNT_WIDE_HEADING} className="scroll-mt-6 space-y-4" data-testid="settings-account-wide">
      <SettingsList title={ACCOUNT_WIDE_HEADING} description={<>{ACCOUNT_WIDE_LINE}</>}>
        {/* Your own sign-in: an authenticator app as a second step (ADR 0093). */}
        <TwoStepSignInCard id={SETTINGS_SECTION_IDS.twoStep} />
        {/* The Slack accounts whose button presses act as you (ADR 0093). */}
        <SlackLinksCard id={SETTINGS_SECTION_IDS.slackLinks} />
        {/* Account-scoped; saves on toggle, independent of the app's form above. Only Mushi Mushi Cloud sends these. */}
        {isCloudMode() && <LifecycleEmailsToggle />}
      </SettingsList>
      {/* The team's own Slack bot for Ops; one per team, not per app. */}
      <PanelErrorBoundary label="the Team Slack bot">
        <SlackBotCard id={SETTINGS_SECTION_IDS.opsSlackBot} />
      </PanelErrorBoundary>
    </section>
  )
}
