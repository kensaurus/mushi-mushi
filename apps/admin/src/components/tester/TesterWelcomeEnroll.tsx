/**
 * FILE: apps/admin/src/components/tester/TesterWelcomeEnroll.tsx
 * PURPOSE: The tester portal for someone who is signed in and not a tester yet: what this is, the
 *          form to join, and beside it how it works and what points are worth.
 */

import { useLocation } from 'react-router-dom'
import { Btn, PageColumns, Section } from '../ui'
import { RESOLVED_PUBLIC_ORIGIN } from '../../lib/env'
import { PAGE_CONTENT_STACK } from '../../lib/pageLayout'
import { useToast } from '../../lib/toast'
import { guidePathFrom } from '../../lib/testerPickedApp'
import { TesterJoinForm } from './TesterJoinForm'
import { TesterHowItWorks, TesterPointsWorth } from './TesterVisuals'
import { TesterPageIntro } from './tester-ui'

// The public site, not the console's own origin (ADR 0091).
const MARKETPLACE_URL = `${RESOLVED_PUBLIC_ORIGIN}/mushi-mushi/testers/`

export function TesterWelcomeEnroll() {
  const toast = useToast()
  const { pathname } = useLocation()

  return (
    <div className={PAGE_CONTENT_STACK}>
      <TesterPageIntro
        inBar={false}
        title="Turn real bugs into mushi-points"
        description="Report what breaks in other people's apps. Redeeming isn't open yet. Your points stay in your wallet."
        actions={
          <Btn kind="open" variant="ghost" to={guidePathFrom(pathname)}>
            See how it works first
          </Btn>
        }
      />
      <PageColumns
        asideLabel="How it works"
        aside={
          <>
            <TesterHowItWorks />
            <TesterPointsWorth />
          </>
        }
      >
        <Section title="Activate your tester profile">
          <p className="mb-4 text-sm text-fg-secondary">You are signed in already. After this you can join apps and send reports.</p>
          <TesterJoinForm askTips onJoined={() => toast.success('Welcome to Mushi Mushi Bounties. Pick an app and start testing.')} />
          <p className="mt-3 text-sm text-fg-secondary">Free to join · No credit card · You can delete your data anytime in Settings</p>
        </Section>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <Btn kind="open" variant="link" href={MARKETPLACE_URL}>
            See the public list of apps
          </Btn>
          <Btn kind="open" variant="link" to="/dashboard">
            Back to the console
          </Btn>
        </div>
      </PageColumns>
    </div>
  )
}
