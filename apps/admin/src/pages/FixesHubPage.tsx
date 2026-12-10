/**
 * FILE: apps/admin/src/pages/FixesHubPage.tsx
 * PURPOSE: Fixes is the one merge queue (ADR 0075, batch 2). The Queue comes
 *          first (Needs you, Working on it, Done); Pipeline, Pull requests,
 *          To-do and Timeline were four pages and are views of /fixes now
 *          (lib/pageHubs.ts FIXES_HUB). Their old routes redirect here.
 *          "Shipped past a hold" (2026-12-10, review r3 P0-2) lists held fixes
 *          that shipped in a batch with no person deciding.
 */

import { lazy } from 'react'
import { Navigate, useLocation } from 'react-router-dom'
import { PageHubView } from '../components/PageHubView'
import { FIXES_HUB, fixesLegacyView } from '../lib/pageHubs'

const FixesQueuePage = lazy(() => import('./FixesQueuePage').then((m) => ({ default: m.FixesQueuePage })))
const FixesPage = lazy(() => import('./FixesPage').then((m) => ({ default: m.FixesPage })))
const RepoPage = lazy(() => import('./RepoPage').then((m) => ({ default: m.RepoPage })))
const PipelinePage = lazy(() => import('./PipelinePage').then((m) => ({ default: m.PipelinePage })))
const TimelinePage = lazy(() => import('./TimelinePage').then((m) => ({ default: m.TimelinePage })))
const FixesHeldPage = lazy(() => import('./FixesHeldPage').then((m) => ({ default: m.FixesHeldPage })))

export function FixesHubPage() {
  const { search, hash } = useLocation()
  // A link from before the Queue (`?status=failed`, `?fix=<id>`) opens the attempts list.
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
        holds: () => <FixesHeldPage />,
      }}
    />
  )
}
