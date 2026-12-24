/**
 * TesterAppsPage: every app that is open for testing. One panel per app: what it is, what it pays,
 * how quickly reports are answered, who can join, and the button.
 */
import { useState, useMemo, useEffect, type ReactNode } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { usePageData } from '../../lib/usePageData'
import { TESTER_API_OPTS } from '../../lib/tester-page-data'
import { apiFetch } from '../../lib/supabase'
import { useToast } from '../../lib/toast'
import { plainApiError } from '../../lib/humanizeApiError'
import { Btn, Badge, Callout, Card, Input, PageEmpty, SegmentedControl } from '../../components/ui'
import { PageLoadError } from '../../components/PageLoadError'
import { PanelSkeleton } from '../../components/skeletons/PanelSkeleton'
import { TesterFold, TesterPageIntro } from '../../components/tester/tester-ui'
import { LINK_ACCENT } from '../../lib/chipTone'
import { RESOLVED_PUBLIC_ORIGIN } from '../../lib/env'
import { PAGE_CONTENT_STACK } from '../../lib/pageLayout'
import { platformLabel } from '@mushi-mushi/brand/platforms'

interface BountyTier {
  action: string
  points_per_event: number
  daily_cap: number | null
  lifetime_cap_per_tester: number | null
}

interface TesterApp {
  id: string
  slug: string
  name: string
  tagline: string | null
  description: string | null
  heroUrl: string | null
  screenshotsUrls: string[]
  platforms: string[]
  webUrl: string | null
  appStoreUrl: string | null
  playStoreUrl: string | null
  publishedAt: string
  // bounty
  maxBountyPoints: number
  bountySchedule: BountyTier[]
  // targeting
  reputationMin: number
  targetCountries: string[] | null
  languages: string[]
  expertiseTags: string[]
  // subscription
  joined: boolean
  joinedAt: string | null
  // activity signals
  accepted30d: number
  submitted30d: number
  acceptRate30d: number | null
  lastAcceptedAt: string | null
  avgResponseHours: number | null
  // personal stats
  mySubmissions: number
  myAccepted: number
  myPointsEarned: number
  // fit
  meetsReputationGate: boolean
  myReputationScore: number
}

interface AppsResponse {
  ok: boolean
  data: TesterApp[]
}

function actionLabel(action: string) {
  const map: Record<string, string> = {
    bug_critical: 'Critical bug', bug_high: 'High bug',
    bug_medium: 'Medium bug', bug_low: 'Low bug', enhancement: 'Enhancement',
  }
  return map[action] ?? action.replace(/_/g, ' ')
}

/** The middle of what an app pays: half of its kinds pay less, half pay more. Null without any. */
function medianPoints(schedule: readonly BountyTier[]): number | null {
  const points = schedule.map((tier) => tier.points_per_event).sort((x, y) => x - y)
  const half = Math.floor(points.length / 2)
  const upper = points[half]
  if (upper === undefined) return null
  const lower = points.length % 2 === 0 ? (points[half - 1] ?? upper) : upper
  return Math.round((lower + upper) / 2)
}

/** How long ago the last report was accepted there. */
function lastAccepted(at: string | null): string {
  if (!at) return 'No report accepted yet'
  const hours = Math.floor((Date.now() - new Date(at).getTime()) / 3_600_000)
  return hours < 48 ? `Last report accepted ${hours}h ago` : `Last report accepted ${Math.floor(hours / 24)} days ago`
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-fg-secondary">{label}</dt>
      <dd className="space-y-0.5 text-fg">{children}</dd>
    </div>
  )
}

function AppCard({ app, picked, onJoin, onLeave, acting }: {
  app: TesterApp
  /** The app a link named. An outline, not a ring: page cards draw no shadow (components.css). */
  picked: boolean
  onJoin: (slug: string) => void
  onLeave: (slug: string) => void
  acting: string | null
}) {
  const median = medianPoints(app.bountySchedule)
  const countries = app.targetCountries ?? []
  const links = [
    { label: 'Open web', url: app.webUrl },
    { label: 'App Store', url: app.appStoreUrl },
    { label: 'Play Store', url: app.playStoreUrl },
    { label: 'Public listing', url: `${RESOLVED_PUBLIC_ORIGIN}/mushi-mushi/testers/apps/${app.slug}/` },
  ].filter((link): link is { label: string; url: string } => Boolean(link.url))

  return (
    <Card id={`tester-app-${app.slug}`} className={`scroll-mt-4 ${picked ? 'outline outline-2 -outline-offset-2 outline-brand' : ''}`}>
      <div className="flex flex-col gap-3 py-1">
        <div className="flex flex-wrap items-start gap-3">
          <span aria-hidden="true" className="flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-md bg-surface-overlay text-base font-semibold text-fg-secondary">
            {app.heroUrl ? <img src={app.heroUrl} alt="" className="size-full object-cover" /> : app.name.slice(0, 1)}
          </span>
          <div className="min-w-0 flex-1 basis-48">
            <h2 className="flex flex-wrap items-center gap-x-2 gap-y-1 text-base font-semibold text-fg">
              <span className="min-w-0 wrap-anywhere">{app.name}</span>
              {picked ? <Badge tone="accent">You picked this</Badge> : null}
              {app.joined ? <Badge tone="ok">Joined</Badge> : null}
              {app.meetsReputationGate ? null : <Badge tone="warn">Needs {app.reputationMin} reputation</Badge>}
            </h2>
            {app.tagline ? <p className="text-sm text-fg">{app.tagline}</p> : null}
            <p className="text-sm text-fg-secondary" data-testid="tester-app-platforms">
              {app.platforms.map((name) => platformLabel(name)).join(' · ')}
            </p>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            {app.joined ? (
              <>
                <Btn kind="open" glyph="plus" variant="ghost" size="sm" to={`/tester/submissions?appId=${encodeURIComponent(app.id)}&new=1`}>
                  Report a bug
                </Btn>
                <Btn kind="destructive" glyph="stop" variant="ghost" size="sm" loading={acting === app.slug} onClick={() => onLeave(app.slug)}>
                  Leave
                </Btn>
              </>
            ) : (
              <Btn kind="save" variant="primary" size="sm" loading={acting === app.slug} disabled={!app.meetsReputationGate} onClick={() => onJoin(app.slug)}>
                Join
              </Btn>
            )}
          </div>
        </div>

        {app.description ? <p className="line-clamp-3 max-w-reading text-sm text-fg-secondary">{app.description}</p> : null}

        <dl className="grid grid-cols-1 gap-x-6 gap-y-3 border-t border-rule-subtle pt-3 text-sm sm:grid-cols-3">
          <Fact label="Pays">
            <p className="font-medium tabular-nums">Up to {app.maxBountyPoints.toLocaleString()} pts</p>
            {median !== null ? <p className="tabular-nums text-fg-secondary">median {median.toLocaleString()} pts</p> : null}
          </Fact>
          <Fact label="Answers, last 30 days">
            <p>{lastAccepted(app.lastAcceptedAt)}</p>
            {app.submitted30d > 0 ? (
              <p className="tabular-nums text-fg-secondary">
                {app.accepted30d} of {app.submitted30d} reports accepted
                {app.acceptRate30d !== null ? ` (${app.acceptRate30d}%)` : ''}
              </p>
            ) : null}
            {app.avgResponseHours !== null ? <p className="tabular-nums text-fg-secondary">median {app.avgResponseHours}h to an answer</p> : null}
          </Fact>
          {app.joined ? (
            <Fact label="Your reports">
              <p className="tabular-nums">
                {app.mySubmissions} sent · {app.myAccepted} accepted
              </p>
              <p className="tabular-nums text-fg-secondary">{app.myPointsEarned.toLocaleString()} pts earned</p>
            </Fact>
          ) : (
            <Fact label="Who can join">
              {app.reputationMin > 0 ? (
                <p>
                  {app.meetsReputationGate
                    ? `You qualify: ${app.reputationMin} reputation is enough`
                    : `From ${app.reputationMin} reputation. You have ${app.myReputationScore}; accepted reports add to it.`}
                </p>
              ) : countries.length === 0 ? (
                <p>Open to all</p>
              ) : null}
              {countries.length > 0 ? (
                <p className="text-fg-secondary">
                  {countries.slice(0, 4).join(' · ')}
                  {countries.length > 4 ? ` and ${countries.length - 4} more` : ''}
                </p>
              ) : null}
            </Fact>
          )}
        </dl>

        {app.bountySchedule.length > 0 ? (
          <div className="border-t border-rule-subtle">
            <TesterFold title={`What each bug pays (${app.bountySchedule.length})`}>
              <dl className="max-w-md divide-y divide-rule-subtle">
                {app.bountySchedule.map((tier, i) => (
                  <div key={tier.action + i} className="flex items-baseline justify-between gap-4 py-1.5">
                    <dt className="text-fg">{actionLabel(tier.action)}</dt>
                    <dd className="tabular-nums text-fg-secondary">
                      {tier.daily_cap !== null ? `max ${tier.daily_cap}/day · ` : ''}
                      <span className="font-medium text-fg">{tier.points_per_event.toLocaleString()} pts</span>
                    </dd>
                  </div>
                ))}
              </dl>
              <p>Points awarded after developer review. 1,000 pts = $10 gift card or $13 Mushi Mushi Pro credit.</p>
              <p>Redeeming isn&apos;t open yet. Your points stay in your wallet.</p>
            </TesterFold>
          </div>
        ) : null}

        <p className="flex flex-wrap gap-x-4 gap-y-2 border-t border-rule-subtle pt-3 text-sm">
          {links.map((link) => (
            <a key={link.label} href={link.url} target="_blank" rel="noreferrer" className={LINK_ACCENT}>
              {link.label} ↗
            </a>
          ))}
        </p>
      </div>
    </Card>
  )
}

type FilterChip = 'all' | 'joined' | 'eligible'

export function TesterAppsPage() {
  const toast = useToast()
  const [searchParams] = useSearchParams()
  const highlightSlug = searchParams.get('highlight')
  const { data: raw, loading, error, reload } = usePageData<AppsResponse | TesterApp[]>('/v1/tester/apps', TESTER_API_OPTS)
  const [acting, setActing] = useState<string | null>(null)
  const [search, setSearch] = useState('')
  const [chip, setChip] = useState<FilterChip>('all')

  // normalise nested .data wrapper from the API
  const allApps: TesterApp[] = useMemo(() => {
    if (!raw) return []
    if (Array.isArray(raw)) return raw
    if ('data' in raw && Array.isArray((raw as AppsResponse).data)) return (raw as AppsResponse).data
    return []
  }, [raw])

  // The list holds every app that is open for testing, so a slug that is not in it is closed or wrong.
  const linkedAppMissing = Boolean(highlightSlug) && raw != null && !loading && !error && !allApps.some(a => a.slug === highlightSlug)

  const filtered = useMemo(() => {
    let apps = allApps
    if (search.trim()) {
      const q = search.toLowerCase()
      apps = apps.filter(a =>
        a.name.toLowerCase().includes(q) ||
        (a.tagline ?? '').toLowerCase().includes(q) ||
        (a.description ?? '').toLowerCase().includes(q)
      )
    }
    if (chip === 'joined')   apps = apps.filter(a => a.joined)
    if (chip === 'eligible') apps = apps.filter(a => a.meetsReputationGate && !a.joined)
    return apps
  }, [allApps, search, chip])

  useEffect(() => {
    if (!highlightSlug || loading) return
    document.getElementById(`tester-app-${highlightSlug}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' })
  }, [highlightSlug, loading, filtered.length])

  async function handleJoin(slug: string) {
    setActing(slug)
    try {
      const res = await apiFetch(`/v1/tester/apps/${slug}/join`, { method: 'POST', scope: 'none' })
      if (res.ok) {
        toast.success('Joined. Use the app, and report what breaks.')
        reload()
      } else {
        toast.error(plainApiError(res.error, 'Could not join this app. Try again.'))
      }
    } finally {
      setActing(null)
    }
  }

  async function handleLeave(slug: string) {
    setActing(slug)
    try {
      const res = await apiFetch(`/v1/tester/apps/${slug}/leave`, { method: 'POST', scope: 'none' })
      if (res.ok) {
        toast.success('You left. You can join again at any time.')
        reload()
      } else {
        toast.error(plainApiError(res.error, 'Could not leave this app. Try again.'))
      }
    } finally {
      setActing(null)
    }
  }

  // Before the list is there, nobody knows how many apps it holds.
  const known = !loading && !error
  const showAll = () => {
    setChip('all')
    setSearch('')
  }
  const empty = search.trim()
    ? { title: 'No apps match your search', sentence: 'Try other words, or look at all apps.' }
    : chip === 'joined'
      ? { title: 'No joined apps yet', sentence: 'Join an app to see it here.' }
      : chip === 'eligible'
        ? { title: 'No app to join right now', sentence: 'You joined the ones that fit, or they need more reputation.' }
        : { title: 'No apps yet', sentence: 'Developers are still adding their apps. Look again in a few days.' }

  return (
    <div className={PAGE_CONTENT_STACK}>
      <TesterPageIntro title="Apps to test" description="Find real bugs and earn mushi-points." />

      {error ? <PageLoadError error={error} resource="the apps" onRetry={reload} /> : null}

      {known && allApps.length > 0 ? (
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <Input
            type="search"
            aria-label="Search apps"
            placeholder="Search apps…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            containerClassName="sm:w-72"
          />
          <SegmentedControl
            value={chip}
            onChange={setChip}
            ariaLabel="Filter apps"
            size="sm"
            options={[
              { id: 'all', label: 'All', count: allApps.length },
              { id: 'joined', label: 'Joined', count: allApps.filter(a => a.joined).length },
              { id: 'eligible', label: 'You can join', count: allApps.filter(a => a.meetsReputationGate && !a.joined).length },
            ]}
          />
        </div>
      ) : null}

      {linkedAppMissing ? (
        <Callout tone="warn" role="status" label="That app is not open for testing">
          It may have closed, or the link may be wrong.
          {allApps.length > 0 && ' You can join any app below.'}
        </Callout>
      ) : null}

      {loading ? <PanelSkeleton rows={3} label="Loading the apps" /> : null}

      {known && filtered.length === 0 ? (
        <PageEmpty
          title={empty.title}
          sentence={empty.sentence}
          action={
            chip !== 'all' || search.trim() ? (
              <Btn kind="open" variant="ghost" onClick={showAll}>
                Show all apps
              </Btn>
            ) : undefined
          }
          secondary={
            <Link to="/tester/learn" className={`text-sm ${LINK_ACCENT}`}>
              New to Bounties? Read the guide
            </Link>
          }
        />
      ) : null}

      {known
        ? filtered.map((app) => (
            <AppCard key={app.id} app={app} picked={app.slug === highlightSlug} onJoin={handleJoin} onLeave={handleLeave} acting={acting} />
          ))
        : null}
    </div>
  )
}
