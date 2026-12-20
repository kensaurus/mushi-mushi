/**
 * FILE: apps/admin/src/pages/FixesHubPage.tsx
 * PURPOSE: Fixes is the one merge queue (ADR 0075, batch 2). The Queue comes
 *          first (Needs you, Working on it, Done); Pipeline, Pull requests,
 *          To-do and Timeline were four pages and are views of /fixes now
 *          (lib/pageHubs.ts FIXES_HUB). Their old routes redirect here.
 *          "Shipped past a hold" (2026-12-10, review r3 P0-2) is the top-level
 *          Sign-offs page now (/sign-offs); `?view=holds` links open it.
 */

import { lazy } from 'react'
import { Navigate, useLocation } from 'react-router-dom'
import { PageHubView } from '../components/PageHubView'
import { FIXES_HUB, fixesLegacyView } from '../lib/pageHubs'
import { signOffsRedirect } from '../lib/signOffs'

const FixesQueuePage = lazy(() => import('./FixesQueuePage').then((m) => ({ default: m.FixesQueuePage })))
const FixesPage = lazy(() => import('./FixesPage').then((m) => ({ default: m.FixesPage })))
const RepoPage = lazy(() => import('./RepoPage').then((m) => ({ default: m.RepoPage })))
const PipelinePage = lazy(() => import('./PipelinePage').then((m) => ({ default: m.PipelinePage })))
const TimelinePage = lazy(() => import('./TimelinePage').then((m) => ({ default: m.TimelinePage })))

export function FixesHubPage() {
  const { search, hash } = useLocation()
  // A link from before the Queue (`?status=failed`, `?fix=<id>`) opens the attempts list.
  // Shipped past a hold became Sign-offs (spec §3.4): links in Mushi checks on GitHub still say
  // `?view=holds&project=…&held=…`, so they open the page with what they carried.
  const moved = signOffsRedirect(search)
  if (moved) return <Navigate to={moved} replace />
  const legacy = fixesLegacyView(search, hash)
  if (legacy) {
    const params = new URLSearchParams(search)
    params.set('view', legacy)
    return <Navigate to={{ pathname: FIXES_HUB.path, search: `?${params.toString()}`, hash }} replace />
  }
  return (
    <PageHubView
      hub={FIXES_HUB}
      render={{
        queue: () => <FixesQueuePage />,
        attempts: () => <FixesPage />,
        prs: () => <RepoPage />,
        pipeline: () => <PipelinePage />,
        timeline: () => <TimelinePage />,
      }}
    />
  )
}
