/**
 * FILE: apps/admin/src/lib/projectSdkFromSnapshot.ts
 * PURPOSE: The header Versions chip's (`VersionBadge`) `projectSdk` prop,
 *          from one project snapshot row (the same fields the app switcher
 *          badge reads).
 *
 * OVERVIEW:
 * - Extracted out of `Layout.tsx` (review round 2, PR #1288, finding 2) so
 *   `VersionBadge.headerAgreement.test.tsx` can import and call the exact
 *   function `Layout.tsx` uses, instead of hand-copying the field mapping
 *   into the test. A test built on a copy would still pass if `Layout.tsx`
 *   stopped passing the active snapshot, or mapped the wrong field, or kept
 *   showing the previous app's SDK after switching — a shared function
 *   closes that gap for the mapping itself.
 *
 * DEPENDENCIES:
 * - `ProjectSnapshot` (projectSnapshotTypes.ts) — the subset of
 *   `GET /v1/admin/projects` fields this reads.
 *
 * USAGE:
 * - `Layout.tsx`: `projectSdk={projectSdkFromSnapshot(activeProjectSnapshot)}`
 * - Tests: imported directly, called with fixture snapshots.
 *
 * NOTES:
 * - Kept deliberately tiny and dependency-free (no React, no hooks) so it is
 *   safe to import from a test without pulling in `Layout.tsx`'s much larger
 *   dependency graph (auth, routing, switchers, …).
 */

import type { ProjectSnapshot } from './projectSnapshotTypes'

export interface VersionBadgeProjectSdk {
  packageName?: string | null
  observedVersion?: string | null
  latestVersion?: string | null
  status?: ProjectSnapshot['sdk_status']
}

export function projectSdkFromSnapshot(
  snapshot: ProjectSnapshot | null | undefined,
): VersionBadgeProjectSdk | null {
  if (!snapshot) return null
  return {
    packageName: snapshot.sdk_package,
    observedVersion: snapshot.sdk_version,
    latestVersion: snapshot.sdk_latest_version,
    status: snapshot.sdk_status,
  }
}
