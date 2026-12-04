'use client'
/**
 * Public roadmap — anonymous voting, no auth required.
 * Client component so it works with `output: 'export'` (no server-side
 * searchParams) — mirrors the pattern in ../join/page.tsx and
 * ../apps/[slug]/AppDetailClient.tsx.
 */
import { useSearchParams } from 'next/navigation'
import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { TestersPageShell } from '../components/TestersPageShell'
import { VoteButton } from './vote-button'
import { roadmapHref, roadmapPickList, roadmapSlugFrom, type RoadmapPickApp } from '../../lib/roadmap'

interface RoadmapTicket {
  id: string
  subject: string
  body: string | null
  status: string
  vote_count: number
  comment_count: number
  shipped_at: string | null
}

interface RoadmapData {
  project: { name: string; slug: string } | null
  tickets: RoadmapTicket[]
}

async function getRoadmap(slug: string): Promise<RoadmapData> {
  const apiUrl = process.env.NEXT_PUBLIC_API_URL ?? ''
  if (!apiUrl) return { project: null, tickets: [] }
  try {
    const res = await fetch(`${apiUrl}/v1/public/roadmap/${encodeURIComponent(slug)}`, { cache: 'no-store' })
    if (!res.ok) return { project: null, tickets: [] }
    return await res.json() as RoadmapData
  } catch {
    return { project: null, tickets: [] }
  }
}

/** The apps a tester can see (the public marketplace); null when the list could not be read. */
async function getPickList(): Promise<RoadmapPickApp[] | null> {
  const apiUrl = process.env.NEXT_PUBLIC_API_URL ?? ''
  if (!apiUrl) return []
  try {
    const res = await fetch(`${apiUrl}/v1/public/marketplace/apps`, { cache: 'no-store' })
    if (!res.ok) return null
    const data = (await res.json()) as unknown
    return Array.isArray(data) ? roadmapPickList(data) : null
  } catch {
    return null
  }
}

/** Every app's roadmap, one link each. */
function AppPickList() {
  const [apps, setApps] = useState<RoadmapPickApp[] | null | 'loading'>('loading')
  const load = useCallback(() => {
    setApps('loading')
    void getPickList().then(setApps)
  }, [])
  useEffect(() => {
    let live = true
    void getPickList().then((a) => {
      if (live) setApps(a)
    })
    return () => {
      live = false
    }
  }, [])

  if (apps === 'loading') {
    return (
      <div className="space-y-3" aria-busy="true">
        <div className="testers-skeleton h-14 border border-[var(--mushi-rule)]" />
        <div className="testers-skeleton h-14 border border-[var(--mushi-rule)]" />
      </div>
    )
  }
  if (apps === null) {
    return (
      <div className="testers-panel p-4" data-testid="roadmap-pick-error">
        <p className="text-sm">Couldn&apos;t load the list of apps.</p>
        <button type="button" onClick={load} className="testers-brand-mark mt-2 text-sm underline underline-offset-2 hover:opacity-90">
          Try again
        </button>
      </div>
    )
  }
  if (apps.length === 0) {
    return (
      <div className="testers-panel p-4" data-testid="roadmap-pick-empty">
        <p className="text-sm">No apps have a public roadmap yet.</p>
        <Link href="/apps/" className="testers-brand-mark mt-2 inline-block text-sm underline underline-offset-2 hover:opacity-90">
          Browse apps
        </Link>
      </div>
    )
  }
  return (
    <ul className="space-y-3" data-testid="roadmap-pick-list">
      {apps.map((a) => (
        <li key={a.slug}>
          <Link href={roadmapHref(a.slug)} className="testers-panel testers-panel-hover block p-4">
            <span className="font-medium">{a.name}</span>
            {a.tagline && <span className="testers-muted mt-1 block line-clamp-2 text-sm">{a.tagline}</span>}
            <span className="testers-brand-mark mt-2 block text-sm">See its roadmap →</span>
          </Link>
        </li>
      ))}
    </ul>
  )
}

/** /roadmap with no app chosen: pick one, never an empty board. */
function PickAnApp() {
  return (
    <TestersPageShell>
      <div className="mx-auto max-w-3xl space-y-6 px-4 py-10">
        <header>
          <p className="testers-kicker mb-2">Public roadmap</p>
          <h1 className="text-2xl font-bold">Pick an app</h1>
          <p className="testers-muted mt-1 text-sm">See what each app plans next, and vote on it. No sign-in needed.</p>
        </header>
        <AppPickList />
      </div>
    </TestersPageShell>
  )
}

export function RoadmapClient() {
  const searchParams = useSearchParams()
  const slug = roadmapSlugFrom(searchParams.get('app'))
  return slug ? <AppRoadmap slug={slug} /> : <PickAnApp />
}

function AppRoadmap({ slug }: { slug: string }) {
  const apiUrl = process.env.NEXT_PUBLIC_API_URL ?? ''

  const [data, setData] = useState<RoadmapData | 'loading'>('loading')

  useEffect(() => {
    setData('loading')
    getRoadmap(slug).then(setData)
  }, [slug])

  const project = data === 'loading' ? null : data.project
  const tickets = data === 'loading' ? [] : data.tickets

  return (
    <TestersPageShell>
      <div className="mx-auto max-w-3xl space-y-6 px-4 py-10">
        <Link href="/roadmap/" className="testers-faint text-sm hover:text-[var(--mushi-ink-muted)] motion-safe:transition-colors">
          ← All roadmaps
        </Link>
        <header>
          <p className="testers-kicker mb-2">Public roadmap</p>
          <h1 className="text-2xl font-bold">{project?.name ?? slug} roadmap</h1>
          <p className="testers-muted mt-1 text-sm">Vote without signing in — one tap per item.</p>
        </header>
        {data === 'loading' ? (
          <div className="space-y-3">
            <div className="testers-skeleton h-16 border border-[var(--mushi-rule)]" />
            <div className="testers-skeleton h-16 border border-[var(--mushi-rule)]" />
          </div>
        ) : !project ? (
          <div className="space-y-4" data-testid="roadmap-not-found">
            <p className="text-sm">We couldn&apos;t load a roadmap for this app. Pick one below.</p>
            <AppPickList />
          </div>
        ) : (
          <ul className="space-y-3">
            {tickets.map((t) => (
              <li key={t.id} className="testers-panel p-4">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <h2 className="font-medium">{t.subject}</h2>
                    {t.body && <p className="testers-muted mt-1 line-clamp-2 text-sm">{t.body}</p>}
                    <p className="testers-faint mt-2 text-xs">
                      {t.shipped_at ? 'Shipped' : t.status}
                    </p>
                  </div>
                  <VoteButton
                    apiUrl={apiUrl}
                    slug={slug}
                    requestId={t.id}
                    initialVoteCount={t.vote_count}
                  />
                </div>
              </li>
            ))}
            {tickets.length === 0 && (
              <p className="testers-muted text-sm">No public feature requests yet.</p>
            )}
          </ul>
        )}
        <p className="testers-faint text-xs">
          Votes are anonymous — tap to vote, tap again to remove. One vote per item per browser.
        </p>
      </div>
    </TestersPageShell>
  )
}
