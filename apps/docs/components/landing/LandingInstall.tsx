/**
 * The landing's second action, "add the report button": the install box under
 * its lead line. It sat in the hero until 2026-12-20, where it kept the
 * diagnosis three screens down on a phone; now it follows the diagnosis card
 * (ADR 0150, amending ADR 0056). `#install` is this row, not the box, so a jump
 * shows the lead line too. The box itself is LandingInstallStrip, whose
 * `hero-install` analytics location is kept so the sign-up funnel has one history.
 */
import { landingCopy, type LandingLang } from '../../lib/landing-copy-ja'
import { LandingLangProvider } from './landing-lang'
import { LandingInstallStrip } from './LandingInstallStrip'

export function LandingInstall({ lang = 'en' }: { lang?: LandingLang } = {}) {
  const { LANDING_INSTALL_LEAD } = landingCopy(lang)
  return (
    <LandingLangProvider lang={lang}>
      <div id="install" className="landing-install-row not-prose" data-consent-waits="">
        <p className="landing-install-lead">{LANDING_INSTALL_LEAD}</p>
        <LandingInstallStrip />
      </div>
    </LandingLangProvider>
  )
}
