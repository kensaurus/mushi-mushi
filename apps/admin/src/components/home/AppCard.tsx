/**
 * FILE: apps/admin/src/components/home/AppCard.tsx
 * PURPOSE: Home's app card: the app's icon (its store icon, then its favicon,
 *          then its initials), its name, live address, platforms and what is
 *          live (the newest deploy that worked: its version, else its commit;
 *          AppVersionChip).
 *
 *          No screenshot of the live site since the owner's North Star UI spec
 *          (2026-12-14, A1): it was the biggest thing on Home and said nothing
 *          about whether people's flow broke.
 */

import { Badge, Card, Skeleton } from '../ui'
import { ProjectFavicon } from '../ProjectFavicon'
import { appVersionLabel, liveDeployLabel, siteLabel, type HomeApp, type HomeSection, type Platform } from '../../lib/projectHome'
import { HomeSectionBody } from './HomeSectionBody'
import { consoleDate } from '../../lib/format'

const PLATFORM_LABEL: Record<Platform, string> = { web: 'Web', ios: 'iOS', android: 'Android' }

/**
 * What is live, named: "Version 1.4.0" or "Commit 13856c5" from the newest deploy that worked. With no
 * deploy seen, the version a bug report carried, said as such. Named, not a bare number: "36" beside
 * the platforms read as a count (ADR 0131, finding 7). Home read "Version 0.1.787" (a report five days
 * old) while commit 13856c5 was live (lead's walk, 2026-12-10).
 */
function AppVersionChip({ app }: { app: Pick<HomeApp, 'version' | 'live' | 'seenInApp'> }) {
  if (app.live) {
    return (
      <Badge tone="neutral" title={`Live since ${consoleDate(app.live.at, { time: true })}`} data-testid="home-app-version">
        {liveDeployLabel(app.live)}
      </Badge>
    )
  }
  if (app.live === null) {
    return app.seenInApp ? (
      <Badge tone="neutral" title={`No deploy seen. A bug report carried it ${consoleDate(app.seenInApp.at, { time: true })}`} data-testid="home-app-version">
        {appVersionLabel(app.seenInApp.version)} seen in a report
      </Badge>
    ) : null
  }
  // An older server: the newest version a deploy check or a bug report saw.
  return app.version ? (
    <Badge tone="neutral" title={`Newest version seen ${consoleDate(app.version.at, { time: true })}`} data-testid="home-app-version">
      {appVersionLabel(app.version.value)}
    </Badge>
  ) : null
}

export function AppCard({ section, projectId }: { section: HomeSection<HomeApp>; projectId: string }) {
  return (
    <Card className="min-w-0 overflow-hidden" data-testid="home-app-card">
      <HomeSectionBody section={section} what="the app" notConnectedText="This app has no details yet.">
        {(app) => <AppCardBody app={app} projectId={projectId} />}
      </HomeSectionBody>
    </Card>
  )
}

function AppCardBody({ app, projectId }: { app: HomeApp; projectId: string }) {
  const host = siteLabel(app.liveUrl)
  return (
    <div className="flex items-start gap-3 p-3">
      <ProjectFavicon
        size={32}
        project_id={projectId}
        project_name={app.name}
        project_slug={app.slug ?? app.name}
        icon_url={app.iconUrl}
        sdk_origin={app.sdkOrigin}
        repo_url={app.repoUrl}
      />
      <div className="min-w-0 space-y-2">
        <div className="min-w-0">
          <h2 className="truncate text-base font-semibold text-fg">{app.name}</h2>
          {app.liveUrl ? (
            <a href={app.liveUrl} target="_blank" rel="noreferrer" className="block truncate text-xs text-link hover:underline max-sm:leading-10">
              {host} ↗
            </a>
          ) : (
            <p className="text-xs text-fg-muted">No live address yet</p>
          )}
        </div>
        {/* No version: nothing here. The Release card owns "No deploy seen yet";
            saying it twice on one page was noise (round-2 sweep 2026-11-18). */}
        <div className="flex flex-wrap items-center gap-1.5">
          {app.platforms.map((p) => (
            <Badge key={p} tone="neutral">
              {PLATFORM_LABEL[p]}
            </Badge>
          ))}
          <AppVersionChip app={app} />
        </div>
      </div>
    </div>
  )
}

export function AppCardSkeleton() {
  return (
    <Card className="min-w-0 overflow-hidden">
      <div className="space-y-2 p-3">
        <Skeleton className="h-4 w-1/2" />
        <Skeleton className="h-3 w-1/3" />
      </div>
    </Card>
  )
}
