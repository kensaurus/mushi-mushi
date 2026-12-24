/**
 * TesterLearnPage: the guide, one folded topic after the other. Anyone signed in can read it; someone
 * who is not a tester yet can join right here.
 */
import { useEffect } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { TesterHowItWorks, TesterPointsWorth } from '../../components/tester/TesterVisuals'
import { TesterJoinForm } from '../../components/tester/TesterJoinForm'
import { TesterFold, TesterPageIntro } from '../../components/tester/tester-ui'
import { Btn, PageColumns, Section } from '../../components/ui'
import { useTesterStatus } from '../../lib/useTesterStatus'
import { PAGE_CONTENT_STACK } from '../../lib/pageLayout'
import { useToast } from '../../lib/toast'
import { pickedAppPath } from '../../lib/testerPickedApp'

interface GuideItem {
  id: string
  title: string
  summary: string
  bullets: string[]
  cta?: { label: string; to: string }
  defaultOpen?: boolean
}

const BROWSE_APPS = { label: 'Browse apps', to: '/tester/apps' }

const GUIDE: GuideItem[] = [
  {
    id: 'the-loop',
    title: 'The loop',
    summary: 'Browse → join → report → earn points.',
    defaultOpen: true,
    bullets: [
      'Developers list apps with a bounty schedule (points per severity).',
      'Join an app, use it like a real user, submit bugs with repro steps.',
      'Accepted reports credit your wallet instantly; duplicates show feedback.',
    ],
    cta: BROWSE_APPS,
  },
  {
    id: 'good-report',
    title: 'Write reports that get accepted',
    summary: 'Repro steps, evidence, and context — not vibes.',
    bullets: [
      'Numbered steps to reproduce (avoid “it crashed randomly”).',
      'Screenshot or short screen recording with the issue visible.',
      'Device, OS, browser, and app version.',
      'Expected vs actual behavior — be specific.',
      'Console or network errors if you have them.',
      'Spam lowers your reputation by 10. A duplicate earns no points and adds 2 to your reputation.',
    ],
    cta: { label: 'Submit a report', to: '/tester/submissions?new=1' },
  },
  {
    id: 'bounty-math',
    title: 'Points & redemption',
    summary: '1,000 pts = $10 gift card or $13 Pro credit.',
    bullets: [
      "Redeeming isn't open yet. Your points stay in your wallet.",
      'Per-app bounties vary — critical bugs can be 2,500+ pts.',
      'Free to join; you earn by contributing, not paying.',
      'Daily caps per app may apply (shown on each app card).',
    ],
    cta: { label: 'Open wallet', to: '/tester/wallet' },
  },
  {
    id: 'kyc',
    title: 'Gift-card KYC ($599/year)',
    summary: 'US tax rules — only for high gift-card volume.',
    bullets: [
      'Notice at ~$400 redeemed gift cards in a calendar year.',
      'Brief W-9 / W-8BEN form in Settings; TIN is HMAC-hashed, not stored raw.',
      'Mushi Mushi Pro credit redemptions skip this gate.',
    ],
    cta: { label: 'KYC in Settings', to: '/tester/settings#kyc' },
  },
  {
    id: 'ofac',
    title: 'Regions & sanctions',
    summary: 'Some countries block payouts, not testing.',
    bullets: [
      'OFAC-restricted regions cannot redeem gift cards or Pro credit.',
      'You can still browse and submit; appeals reviewed in ~5 business days.',
    ],
    cta: { label: 'Update country', to: '/tester/settings' },
  },
  {
    id: 'anti-fraud',
    title: 'Reputation & velocity',
    summary: 'Accepted reports raise your score. It decides which apps you can join.',
    bullets: [
      'Accepted +7, duplicate +2, informative 0, spam −10. An app can ask for a minimum score to join. The score does not change your points.',
      '>20 reports/day or >5 per app/day triggers review (not auto-delete).',
    ],
  },
  {
    id: 'conduct',
    title: 'Code of conduct',
    summary: 'Good-faith testing only — one human, one account.',
    bullets: [
      'No automated scanning without written developer consent.',
      'No reports on intentionally broken demo content.',
      'No account sharing or cross-app duplicate farming.',
      'Escalate bad-faith devs via Settings → feedback.',
    ],
    cta: { label: 'Send feedback', to: '/tester/settings#feedback' },
  },
  {
    id: 'penalties',
    title: 'Penalties (transparent)',
    summary: 'Know the consequences before you push limits.',
    bullets: [
      'Spam: −10 reputation and no points.',
      'Over the daily limit: the report still arrives, and earns points only when the developer accepts it.',
      'Account sharing or unauthorized probing → permanent ban.',
    ],
    cta: { label: 'Contact support', to: '/tester/settings#feedback' },
  },
]

export function TesterLearnPage() {
  const toast = useToast()
  const navigate = useNavigate()
  const { search, hash } = useLocation()
  const { data: status } = useTesterStatus()
  const canJoin = Boolean(status && !status.isTester)
  const picked = pickedAppPath(search)
  const browse = picked ? { label: 'Go to the app you picked', to: picked } : BROWSE_APPS
  const topic = hash.slice(1)

  // A link to one topic (#kyc) opens it and goes there; an in-app link does not scroll by itself.
  useEffect(() => {
    if (topic) document.getElementById(topic)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }, [topic])

  return (
    <div className={PAGE_CONTENT_STACK}>
      <TesterPageIntro title="How Bounties works" description="Open a topic to read more." />

      <PageColumns
        asideLabel="How it works and what points are worth"
        aside={
          <>
            <TesterHowItWorks />
            <TesterPointsWorth />
          </>
        }
      >
        {canJoin ? (
          <Section title="Activate your tester profile">
            <TesterJoinForm
              onJoined={() => {
                toast.success(picked ? 'Profile activated. Here is the app you picked.' : 'Profile activated. Open Apps to join your first one.')
                if (picked) navigate(picked)
              }}
            />
          </Section>
        ) : null}

        <Section title="Before you submit">
          <ul className="list-disc space-y-1 pl-5 text-sm text-fg">
            <li>Accepted reports need numbered repro steps, device or browser info, and expected vs actual behavior.</li>
            <li>Spam lowers your reputation, and duplicates earn no points. More under Reputation & velocity below.</li>
          </ul>
        </Section>

        <Section title="The guide">
          <div className="divide-y divide-rule-subtle">
            {GUIDE.map((s) => (s.cta === BROWSE_APPS ? { ...s, cta: browse } : s)).map((section) => (
              <TesterFold
                key={section.id}
                id={section.id}
                title={section.title}
                summary={section.summary}
                open={topic ? topic === section.id : section.defaultOpen}
              >
                <ul className="list-disc space-y-1 pl-5">
                  {section.bullets.map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
                {section.cta ? (
                  <Btn kind="open" variant="ghost" size="sm" to={section.cta.to}>
                    {section.cta.label}
                  </Btn>
                ) : null}
              </TesterFold>
            ))}
          </div>
        </Section>

        <Section title="Your first points are one app away">
          <p className="mb-3 text-sm text-fg">Pick an app you already use, join it, and send one clear bug report.</p>
          <Btn kind="open" variant={canJoin ? 'ghost' : 'primary'} to={browse.to}>
            {browse.label}
          </Btn>
        </Section>
      </PageColumns>
    </div>
  )
}
