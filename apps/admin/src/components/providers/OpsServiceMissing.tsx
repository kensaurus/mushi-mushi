/**
 * FILE: apps/admin/src/components/providers/OpsServiceMissing.tsx
 * PURPOSE: What /providers and /revenue say when the server has no ops service behind it. Both pages read a
 *          service only Mushi Mushi Cloud runs, so on a person's own server that is no fault to repair.
 */
import { EmptyState } from '../ui'
import { isCloudMode } from '../../lib/env'

export function OpsServiceMissing() {
  return isCloudMode() ? (
    <EmptyState title="Not connected" description="The server route is not deployed here yet, or its KENSAURUS_OPS_URL / KENSAURUS_OPS_CONSOLE_TOKEN secrets are unset." />
  ) : (
    <EmptyState title="This page is for Mushi Mushi Cloud" description="It reads a service that only the cloud runs. Your own server works without it, and there is nothing to set up." />
  )
}
