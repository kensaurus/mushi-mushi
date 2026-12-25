/**
 * Marketplace landing page — SSR catalog of published apps.
 * Fetches from the public API, renders cards with SEO-friendly metadata.
 */
import type { Metadata } from 'next'
import Link from 'next/link'
import { platformLabel } from '@mushi-mushi/brand/platforms'
import { TestersPageShell } from './components/TestersPageShell'

export const metadata: Metadata = {
  title: 'Mushi Mushi Bounties: find bugs, earn points',
  description:
    'Find bugs in real apps and earn mushi-points for every accepted report.',
  alternates: { canonical: 'https://kensaur.us/mushi-mushi/testers/' },
}

interface PublicApp {
  id: string
  slug: string
  name: string
  tagline: string | null
  heroUrl: string | null
  platforms: string[]
  publishedAt: string
}

async function getApps(): Promise<PublicApp[]> {
  const apiUrl = process.env.NEXT_PUBLIC_API_URL ?? ''
  if (!apiUrl) return []
  try {
    const res = await fetch(`${apiUrl}/v1/public/marketplace/apps`, {
      next: { revalidate: 60 },
    })
    if (!res.ok) return []
    const data = await res.json() as Array<{
      id: string; slug: string; name: string; tagline: string | null;
      hero_url: string | null; platforms: string[]; published_at: string
    }>
    return data.map(a => ({
      id: a.id,
      slug: a.slug,
      name: a.name,
      tagline: a.tagline,
      heroUrl: a.hero_url,
      platforms: a.platforms ?? [],
      publishedAt: a.published_at,
    }))
  } catch {
    return []
  }
}

export default async function MarketplacePage() {
  const apps = await getApps()
  const adminUrl = process.env.NEXT_PUBLIC_ADMIN_URL ?? '/mushi-mushi/admin'

  return (
    <TestersPageShell redeemNote={false}>
      <section className="mx-auto max-w-5xl px-4 py-16 text-center">
        <p className="testers-kicker mb-3">Mushi Mushi Bounties</p>
        <h1 className="text-4xl font-bold leading-tight md:text-5xl mb-4">
          Find real bugs.<br />Earn points.
        </h1>
        <p className="testers-muted mx-auto mb-8 max-w-2xl text-xl">
          Developers publish their apps. You find bugs. Every accepted report
          earns mushi-points.
        </p>
        <div className="flex flex-col justify-center gap-3 sm:flex-row">
          <a href={`${adminUrl}/login?as=tester`} className="testers-cta px-8 py-3 text-base">
            Start testing →
          </a>
          <Link href="/apps/" className="testers-cta-secondary px-8 py-3 text-base">
            Browse apps
          </Link>
        </div>

        <div className="testers-section testers-rows mt-16 text-left sm:grid sm:grid-cols-3 sm:gap-8 sm:py-6 sm:[&>*]:border-t-0">
          {[
            { icon: '🐛', title: 'Find bugs', body: "Use apps as a real user — then report what's broken. Your report goes straight to the developer's Mushi Mushi inbox." },
            { icon: '💰', title: 'Earn points', body: 'Every accepted bug earns mushi-points. The more critical, the more points. No spam, no filler.' },
            { icon: '🎁', title: 'What points are worth', body: "1,000 points are worth $13 of Mushi Mushi plan credit or a $10 gift card. Redeeming isn't open yet. Your points stay in your wallet." },
          ].map(({ icon, title, body }) => (
            <div key={title} className="py-5 sm:py-0">
              <p className="mb-2 text-2xl">{icon}</p>
              <p className="mb-1 font-semibold">{title}</p>
              <p className="testers-muted text-sm">{body}</p>
            </div>
          ))}
        </div>
      </section>

      <section className="mx-auto max-w-5xl px-4 pb-20">
        <h2 className="mb-6 text-2xl font-bold">
          Apps available to test
          {apps.length > 0 && (
            <span className="testers-muted ml-2 text-base font-normal">({apps.length})</span>
          )}
        </h2>

        {apps.length === 0 ? (
          <div className="testers-section py-12 text-center">
            <p className="mb-3 text-3xl">📭</p>
            <p className="text-lg font-medium">No apps published yet</p>
            <p className="testers-muted mt-1 text-sm">
              Check back soon — the first bounty programs are onboarding now.
            </p>
            <p className="testers-muted mt-3 text-sm">
              Are you a developer?{' '}
              <a href={adminUrl} className="testers-brand-mark underline underline-offset-2 hover:opacity-90">
                Publish your app →
              </a>
            </p>
          </div>
        ) : (
          <div className="testers-section testers-rows">
            {apps.map(app => (
              <Link
                key={app.id}
                href={`/apps/${app.slug}/`}
                className="testers-row group flex gap-4 py-4"
              >
                <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-xl bg-[var(--mushi-paper-wash)] text-2xl">
                  📱
                </div>
                <div className="min-w-0">
                  <p className="font-semibold group-hover:text-[var(--mushi-vermillion)] motion-safe:transition-colors">
                    {app.name}
                  </p>
                  {app.tagline && (
                    <p className="testers-muted mt-0.5 line-clamp-1 text-sm">{app.tagline}</p>
                  )}
                  <div className="mt-2 flex flex-wrap gap-2">
                    {app.platforms.map(p => (
                      <span key={p} className="testers-chip">{platformLabel(p)}</span>
                    ))}
                  </div>
                </div>
              </Link>
            ))}
          </div>
        )}
      </section>
    </TestersPageShell>
  )
}
