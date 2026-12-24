/**
 * TesterHomePage: where a tester stands and what to do next. What is waiting comes first, then apps
 * that fit; the next tier, this year's gift cards and the guide stand beside them.
 */
import { Link } from 'react-router-dom'
import { useTesterStatus, reputationTier, REP_TIERS } from '../../lib/useTesterStatus'
import { usePageData } from '../../lib/usePageData'
import { TESTER_API_OPTS, normalizeListItems } from '../../lib/tester-page-data'
import { TesterBar, TesterPageIntro, TesterTierBadge } from '../../components/tester/tester-ui'
import { Badge, Btn, ListRow, ListRows, PageColumns, Section, StatLineSection } from '../../components/ui'
import { PageLoadError } from '../../components/PageLoadError'
import { PanelSkeleton } from '../../components/skeletons/PanelSkeleton'
import { LINK_ACCENT } from '../../lib/chipTone'
import { PAGE_CONTENT_STACK } from '../../lib/pageLayout'
import { consoleDate } from '../../lib/format'

/** On a phone the whole row opens what its title names. */
const ROW_LINK = 'phone:after:absolute phone:after:inset-0'

interface TesterApp {
  id: string
  slug: string
  name: string
  tagline: string | null
  heroUrl: string | null
  platforms: string[]
  maxBountyPoints: number
  joined: boolean
  meetsReputationGate: boolean
  accepted30d: number
  lastAcceptedAt: string | null
  mySubmissions: number
  myAccepted: number
  myPointsEarned: number
  bountySchedule: Array<{ action: string; points_per_event: number }>
  targetCountries: string[] | null
}

interface WalletData {
  balance: number
  totalEarned: number
  totalRedeemed: number
  ytdGiftCardUsd: number
  kycRequired: boolean
  kycCleared: boolean
  kycThresholdUsd: number
  kycCapUsd: number
  pendingRedemptions: Array<{ id: string; kind: string; pointsSpent: number; faceValueUsd: number | null; status: string; requestedAt: string }>
}

interface Submission {
  id: string
  appName: string
  title: string
  status: string
  submittedAt: string
  pointsAwarded: number | null
}

/** How lately a report was accepted there: whether anybody is reading them. */
function lastAccepted(at: string | null): string {
  if (!at) return 'No report accepted yet'
  const days = Math.floor((Date.now() - new Date(at).getTime()) / 86_400_000)
  return days < 1 ? 'Last report accepted today' : `Last report accepted ${days} ${days === 1 ? 'day' : 'days'} ago`
}

const GUIDES = [
  { to: '/tester/learn#good-report', title: 'What makes a good report', note: null },
  { to: '/tester/learn#bounty-math', title: 'The bounty math', note: "1,000 pts = $10 gift card or $13 Mushi Mushi Pro credit. Redeeming isn't open yet. Your points stay in your wallet." },
  { to: '/tester/learn#kyc', title: 'KYC & gift card cap', note: '$400 threshold, W-9 / W-8BEN, what your TIN is used for, and how to clear verification.' },
] as const

export function TesterHomePage() {
  const { data: status, loading: statusLoading, error: statusError, reload: reloadStatus } = useTesterStatus()
  const { data: appsRaw, error: appsError, reload: reloadApps } = usePageData<{ data?: TesterApp[] } | TesterApp[]>('/v1/tester/apps', TESTER_API_OPTS)
  const { data: walletRaw, error: walletError, reload: reloadWallet } = usePageData<{ data?: WalletData } | WalletData>('/v1/tester/wallet', TESTER_API_OPTS)
  const { data: subsRaw, error: subsError, reload: reloadSubs } = usePageData<{ items: Submission[]; total: number }>('/v1/tester/submissions', TESTER_API_OPTS)

  const apps: TesterApp[] = Array.isArray(appsRaw)
    ? appsRaw
    : (appsRaw as { data?: TesterApp[] } | null)?.data ?? []
  const wallet: WalletData | null = walletRaw && 'data' in walletRaw && walletRaw.data
    ? (walletRaw as { data: WalletData }).data
    : walletRaw as unknown as WalletData | null
  const submissions: Submission[] = normalizeListItems<Submission>(subsRaw)

  const handle = status?.handle ?? 'Tester'
  const reputation = status?.reputation ?? 0
  const tier = reputationTier(reputation)

  const currentTierIdx = REP_TIERS.findIndex((t) => t.name === tier.name)
  const nextTier = currentTierIdx > 0 ? REP_TIERS[currentTierIdx - 1] : null

  const recommended = apps
    .filter((a) => !a.joined && a.meetsReputationGate)
    .sort((a, b) => b.maxBountyPoints - a.maxBountyPoints)
    .slice(0, 3)

  const pendingSubmissions = submissions.filter((s) => s.status === 'pending').slice(0, 3)

  const ytd = wallet?.ytdGiftCardUsd ?? 0
  const kycThreshold = wallet?.kycThresholdUsd ?? 400
  const kycCleared = wallet?.kycCleared ?? false
  const kycCap = wallet?.kycCapUsd ?? 599
  const pendingRedemptions = wallet?.pendingRedemptions ?? []

  const loadError = statusError ?? appsError ?? walletError ?? subsError

  if (statusLoading) return <PanelSkeleton rows={3} label="Loading your tester page" />

  if (loadError) {
    return (
      <div className={PAGE_CONTENT_STACK}>
        <TesterPageIntro title="Home" />
        <PageLoadError
          error={loadError}
          resource="your tester page"
          onRetry={() => {
            reloadStatus()
            void reloadApps()
            void reloadWallet()
            void reloadSubs()
          }}
        />
      </div>
    )
  }

  const waiting = pendingSubmissions.length > 0 || pendingRedemptions.length > 0
  const verify = ytd >= kycThreshold && !kycCleared

  return (
    <div className={PAGE_CONTENT_STACK}>
      <TesterPageIntro
        title={`Welcome back, ${handle}`}
        description="Join an app, report what breaks, and earn mushi-points."
        meta={
          <>
            <TesterTierBadge tier={tier} />
            <span>{reputation} reputation</span>
          </>
        }
        actions={
          <Btn kind="open" variant="primary" to="/tester/apps">
            Browse apps
          </Btn>
        }
      />

      <StatLineSection
        title="So far"
        items={[
          { key: 'balance', label: 'Balance', value: `${(status?.balance ?? 0).toLocaleString()} pts`, to: '/tester/wallet', linkText: 'Open the wallet' },
          { key: 'earned', label: 'Total earned', value: `${(status?.totalEarned ?? 0).toLocaleString()} pts`, to: '/tester/wallet', linkText: 'Open the wallet' },
          { key: 'apps', label: 'Apps joined', value: String(status?.joinedApps ?? 0), to: '/tester/apps', linkText: 'Open the apps' },
          { key: 'accepted', label: 'Reports accepted', value: String(status?.acceptedSubmissions ?? 0), to: '/tester/submissions', linkText: 'Open your reports' },
        ]}
      />

      <PageColumns
        asideLabel="Tier, gift cards and guide"
        aside={
          <>
            <Section title="Next tier">
              {nextTier ? (
                <div className="space-y-2 text-sm">
                  <p className="font-medium text-fg">
                    {nextTier.name}: {nextTier.min - reputation} more reputation
                  </p>
                  <TesterBar value={reputation - tier.min} max={nextTier.min - tier.min} />
                  <p className="text-fg-secondary">
                    You have {reputation} of {nextTier.min}. It grows when developers accept your reports.
                  </p>
                </div>
              ) : (
                <p className="text-sm text-fg">You are in the top tier, Platinum, with {reputation} reputation.</p>
              )}
            </Section>

            <Section title="YTD gift cards">
              <div className="space-y-2 text-sm">
                <TesterBar value={ytd} max={kycCap} mark={{ at: kycThreshold, title: `KYC required at $${kycThreshold}` }} needsYou={verify} />
                <div className="flex justify-between gap-2 text-fg-secondary">
                  <span>${ytd.toFixed(0)}</span>
                  <span>${kycThreshold} KYC</span>
                  <span>${kycCap} cap</span>
                </div>
                {verify ? (
                  <Link to="/tester/settings#kyc" className={LINK_ACCENT}>
                    Verify identity to continue →
                  </Link>
                ) : (
                  <p className="text-fg">${(kycCap - ytd).toFixed(0)} remaining</p>
                )}
              </div>
            </Section>

            <Section title="Guide">
              <ul className="space-y-1.5 text-sm">
                {GUIDES.map((guide) => (
                  <li key={guide.to}>
                    <Link to={guide.to} className={`${LINK_ACCENT} max-sm:flex max-sm:min-h-10 max-sm:items-center`}>
                      {guide.title}
                    </Link>
                    {guide.note ? <p className="text-sm text-fg-secondary">{guide.note}</p> : null}
                  </li>
                ))}
              </ul>
              <p className="mt-3 text-sm text-fg-secondary">
                Bounties is in beta. Questions about your points?{' '}
                <Link to="/tester/settings#feedback" className={LINK_ACCENT}>
                  Send feedback
                </Link>
              </p>
            </Section>
          </>
        }
      >
        {waiting ? (
          <Section title="Waiting">
            <ListRows aria-label="Waiting">
              {pendingSubmissions.map((s) => (
                <ListRow
                  key={s.id}
                  className="relative"
                  mark={<Badge tone="warn">Pending review</Badge>}
                  title={<Link to="/tester/submissions" title={s.title} className={ROW_LINK}>{s.title}</Link>}
                  sub={`${s.appName} · sent ${consoleDate(s.submittedAt)}`}
                />
              ))}
              {pendingRedemptions.map((r) => (
                <ListRow
                  key={r.id}
                  className="relative"
                  mark={<Badge tone="info">{r.status === 'processing' ? 'Processing' : 'Pending'}</Badge>}
                  title={
                    <Link to="/tester/wallet" className={ROW_LINK}>
                      {r.kind === 'mushi_pro_credit' ? 'Mushi Mushi Pro credit' : `Gift card — $${r.faceValueUsd?.toFixed(0) ?? '?'}`}
                    </Link>
                  }
                  sub={`${r.pointsSpent.toLocaleString()} pts · ${consoleDate(r.requestedAt)}`}
                />
              ))}
            </ListRows>
          </Section>
        ) : null}

        <Section title="Apps that fit you">
          {recommended.length > 0 ? (
            <ListRows aria-label="Apps that fit you">
              {recommended.map((app) => (
                <ListRow
                  key={app.id}
                  className="relative"
                  title={<Link to={`/tester/apps?highlight=${encodeURIComponent(app.slug)}`} className={ROW_LINK}>{app.name}</Link>}
                  sub={[lastAccepted(app.lastAcceptedAt), app.tagline].filter(Boolean).join(' · ')}
                  meta={<span className="text-xs tabular-nums">Up to {app.maxBountyPoints.toLocaleString()} pts</span>}
                  actions={
                    <Btn kind="open" variant="ghost" size="sm" to={`/tester/apps?highlight=${encodeURIComponent(app.slug)}`} aria-label={`Open ${app.name}`} className="phone:hidden">
                      Open
                    </Btn>
                  }
                />
              ))}
            </ListRows>
          ) : (
            <p className="text-sm text-fg-secondary">
              No new app fits you right now.{' '}
              <Link to="/tester/apps" className={LINK_ACCENT}>
                See all apps
              </Link>
            </p>
          )}
        </Section>
      </PageColumns>
    </div>
  )
}
