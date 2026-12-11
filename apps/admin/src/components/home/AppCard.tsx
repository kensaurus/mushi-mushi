/**
 * FILE: apps/admin/src/components/home/AppCard.tsx
 * PURPOSE: The Home top band's app card: a picture of the live site (or the
 *          app's store icon, then its favicon, then its initials), its name,
 *          live address, platforms and what is live (the newest deploy that
 *          worked: its version, else its commit; AppVersionChip).
 *
 *          Refresh takes a new screenshot on the app's own Firecrawl key
 *          (POST …/home/thumbnail). When it cannot, the card says why
 *          instead of showing a dead button.
 */

import { useState } from 'react'
import { Badge, Btn, Card, RelativeTime, Skeleton } from '../ui'
import { ProjectFavicon } from '../ProjectFavicon'
import { apiFetch } from '../../lib/supabase'
import { useToast } from '../../lib/toast'
import { appVersionLabel, liveDeployLabel, pictureIsBeforeLive, siteLabel, type HomeApp, type HomeSection, type Platform } from '../../lib/projectHome'
import { HomeSectionBody } from './HomeSectionBody'
import { imageLooksBlank } from '../../lib/blankImage'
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

interface Props {
  section: HomeSection<HomeApp>
  projectId: string
  /** False for a viewer: Refresh is hidden. */
  canEdit: boolean
  onRefreshed: () => void
}

export function AppCard({ section, projectId, canEdit, onRefreshed }: Props) {
  return (
    <Card className="min-w-0 overflow-hidden" data-testid="home-app-card">
      <HomeSectionBody section={section} what="the app" notConnectedText="This app has no details yet.">
        {(app) => <AppCardBody app={app} projectId={projectId} canEdit={canEdit} onRefreshed={onRefreshed} />}
      </HomeSectionBody>
    </Card>
  )
}

function AppCardBody({ app, projectId, canEdit, onRefreshed }: { app: HomeApp; projectId: string; canEdit: boolean; onRefreshed: () => void }) {
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  // A picture that failed to load, or loaded as one flat colour (a blank grey
  // screenshot took a third of a phone screen, live walk 2026-12-01, N8).
  const [broken, setBroken] = useState(false)
  // The blank check reads pixels, which needs a CORS load. If the image host
  // refuses one, load it again without CORS (unchecked) rather than hide it.
  const [cors, setCors] = useState(true)
  const shot = app.thumbnail && !broken ? app.thumbnail : null
  const host = siteLabel(app.liveUrl)

  async function refresh() {
    setBusy(true)
    const res = await apiFetch<{ url: string | null }>(`/v1/admin/projects/${projectId}/home/thumbnail`, { method: 'POST' })
    setBusy(false)
    if (!res.ok) {
      toast.error('No new screenshot', res.error?.message ?? 'Try again in a moment.')
      return
    }
    setBroken(false)
    setCors(true)
    toast.success('Screenshot updated', host ? `A fresh picture of ${host}.` : undefined)
    onRefreshed()
  }

  return (
    <div className="flex flex-col">
      {/* With no picture, one icon row at every width: a 470×265 grey box
          holding "No screenshot yet." was a giant empty panel (round-2 sweep 2026-11-18). */}
      <div
        className={`relative w-full overflow-hidden border-b border-edge-subtle ${shot ? 'aspect-video max-h-32 bg-surface-overlay sm:max-h-none' : ''}`}
        data-testid="home-app-picture"
      >
        {shot ? (
          <img
            src={shot.url}
            alt={`Screenshot of ${host ?? app.name}`}
            loading="lazy"
            key={cors ? 'cors' : 'plain'}
            crossOrigin={cors ? 'anonymous' : undefined}
            className="h-full w-full object-cover object-top"
            onError={() => (cors ? setCors(false) : setBroken(true))}
            onLoad={(e) => {
              if (imageLooksBlank(e.currentTarget)) setBroken(true)
            }}
          />
        ) : (
          <div className="flex w-full items-center gap-2 px-3 py-2">
            <ProjectFavicon
              size={32}
              project_id={projectId}
              project_name={app.name}
              project_slug={app.slug ?? app.name}
              icon_url={app.iconUrl}
              sdk_origin={app.sdkOrigin}
              repo_url={app.repoUrl}
            />
            <p className="text-2xs text-fg-muted">{app.thumbnailState.reason ?? 'No screenshot yet.'}</p>
          </div>
        )}
      </div>
      <div className="space-y-2 p-3">
        <div className="flex min-w-0 items-start justify-between gap-2">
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
          {canEdit && app.thumbnailState.canRefresh && (
            <Btn kind="bring" glyph="refresh" size="sm" variant="ghost" onClick={() => void refresh()} loading={busy}>
              Refresh picture
            </Btn>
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
        {shot?.capturedAt && (
          <p className="text-2xs text-fg-faint">
            Picture taken <RelativeTime value={shot.capturedAt} />
            {pictureIsBeforeLive(shot.capturedAt, app.live) && app.live ? `, before ${liveDeployLabel(app.live)} went live` : null}
          </p>
        )}
        {app.thumbnailState.lastError && !shot && <p className="text-2xs text-warn-foreground">Last screenshot failed: {app.thumbnailState.lastError}</p>}
      </div>
    </div>
  )
}

export function AppCardSkeleton() {
  return (
    <Card className="min-w-0 overflow-hidden">
      <Skeleton className="aspect-video w-full rounded-none" />
      <div className="space-y-2 p-3">
        <Skeleton className="h-4 w-1/2" />
        <Skeleton className="h-3 w-1/3" />
      </div>
    </Card>
  )
}
