/**
 * TesterHomePage: what a tester does next. How far the next tier is, then the apps they test, the ones
 * they could join, and what waits for an answer.
 */
import { Link } from 'react-router-dom'
import { useTesterStatus } from '../../lib/useTesterStatus'
import { usePageData } from '../../lib/usePageData'
import { TESTER_API_OPTS, normalizeListItems } from '../../lib/tester-page-data'
import { TesterPageName } from '../../components/tester/tester-ui'
import { TrustRuler, trustSentence } from '../../components/tester/TrustRuler'
import { Badge, Btn, ListRow, ListRows, PageColumns, Section } from '../../components/ui'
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
  { to: '/tester/learn#good-report', title: 'What makes a good report' },
  { to: '/tester/learn#bounty-math', title: 'What points are worth' },
  { to: '/tester/learn#kyc', title: 'Gift cards and tax details' },
] as const

/** Rows per list: the whole list stands on its own page. */
const ROWS = 4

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

  const reputation = status?.reputation ?? 0
  const joined = apps.filter((a) => a.joined)
  const recommended = apps
    .filter((a) => !a.joined && a.meetsReputationGate)
    .sort((a, b) => b.maxBountyPoints - a.maxBountyPoints)
    .slice(0, ROWS)

  const pendingSubmissions = submissions.filter((s) => s.status === 'pending').slice(0, ROWS)

  const ytd = wallet?.ytdGiftCardUsd ?? 0
  const kycThreshold = wallet?.kycThresholdUsd ?? 400
  const kycCleared = wallet?.kycCleared ?? false
  const pendingRedemptions = wallet?.pendingRedemptions ?? []

  const loadError = statusError ?? appsError ?? walletError ?? subsError

  if (statusLoading) return <PanelSkeleton rows={3} label="Loading your tester page" />

  if (loadError) {
    return (
      <div className={PAGE_CONTENT_STACK}>
        <TesterPageName>Home</TesterPageName>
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
      <TesterPageName>Home</TesterPageName>

      <div data-first-section="">
        <Section title="Where you stand">
          <p className="mb-4 text-sm text-fg">{trustSentence(reputation)}</p>
          <TrustRuler reputation={reputation} />
          {verify ? (
            <p className="mt-3 text-sm text-fg">
              Your gift cards reached ${kycThreshold} this year.{' '}
              <Link to="/tester/settings#kyc" className={LINK_ACCENT}>Add your tax details</Link>
            </p>
          ) : null}
        </Section>
      </div>

      <PageColumns
        asideLabel="Guide"
        aside={
          <Section title="Guide">
            <ul className="space-y-1.5 text-sm">
              {GUIDES.map((guide) => (
                <li key={guide.to}>
                  <Link to={guide.to} className={`${LINK_ACCENT} max-sm:flex max-sm:min-h-10 max-sm:items-center`}>
                    {guide.title}
                  </Link>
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
        }
      >
        {joined.length > 0 ? (
          <Section title="Apps you test" action={<Btn kind="open" glyph="plus" variant="primary" to="/tester/submissions?new=1">Report a bug</Btn>}>
            <ListRows aria-label="Apps you test">
              {joined.slice(0, ROWS).map((app) => (
                <ListRow
                  key={app.id}
                  className="relative"
                  title={<Link to={`/tester/apps?highlight=${encodeURIComponent(app.slug)}`} className={ROW_LINK}>{app.name}</Link>}
                  sub={app.mySubmissions > 0 ? `You sent ${app.mySubmissions}, ${app.myAccepted} accepted` : 'Nothing sent yet'}
                  meta={app.myPointsEarned > 0 ? <span className="text-sm tabular-nums">{app.myPointsEarned.toLocaleString()} pts earned</span> : undefined}
                />
              ))}
            </ListRows>
            {joined.length > ROWS ? (
              <Link to="/tester/apps" className={`mt-2 inline-block text-sm ${LINK_ACCENT}`}>All {joined.length} apps you test</Link>
            ) : null}
          </Section>
        ) : null}

        <Section
          title="Apps that fit you"
          action={
            joined.length > 0 ? (
              <Btn kind="open" variant="ghost" size="sm" to="/tester/apps">All apps</Btn>
            ) : (
              <Btn kind="open" variant="primary" to="/tester/apps">Find an app to test</Btn>
            )
          }
        >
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
            <p className="text-sm text-fg-secondary">No new app fits you right now.</p>
          )}
        </Section>

        {waiting ? (
          <Section title="Waiting for an answer">
            <ListRows aria-label="Waiting for an answer">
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
      </PageColumns>
    </div>
  )
}
