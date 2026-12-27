/**
 * FILE: apps/admin/src/components/releases/AutoReleaseCard.tsx
 * PURPOSE: The per-project opt-in for auto-release. When the app ships (a
 *          GitHub release published, a successful production deploy, or a
 *          `release.published` event pushed to /v1/ingest/recipe/events),
 *          Mushi drafts a release from the fixed reports and publishes it,
 *          which tells each reporter their bug is live. Off by default.
 *
 *          Reads and writes `auto_release_enabled` through
 *          GET / PATCH /v1/admin/settings (project admins only on write), and
 *          reads GET /v1/admin/releases/auto-release: only one automatic draft
 *          may be open per project, so a draft whose publish failed pauses
 *          auto-release until someone publishes or deletes it. The card says
 *          so instead of letting it stall silently.
 */

import { useCallback, useEffect, useState } from 'react'
import { apiFetch } from '../../lib/supabase'
import { useToast } from '../../lib/toast'
import { Btn, Callout, Card, ErrorAlert, Toggle } from '../ui'
import { InfoHint } from '../ui/fields'
import { consoleDate } from '../../lib/format'

interface AutoReleaseSettings {
  auto_release_enabled?: boolean
}

/** Mirrors OpenAutoDraft in packages/server/supabase/functions/_shared/auto-release.ts. */
interface BlockingAutoDraft {
  id: string
  version: string
  createdAt: string
  autoSource: 'github_release' | 'github_deployment' | 'recipe_event'
  /** No run is still working on it: it blocks auto-release until a person acts. */
  stale: boolean
}

export function AutoReleaseCard({ projectId, canManage = true }: { projectId: string; /** Owners and admins switch it; the others read On or Off. */ canManage?: boolean }) {
  const toast = useToast()
  const [enabled, setEnabled] = useState<boolean | null>(null)
  // False when the server has no such column yet (migration not applied).
  const [available, setAvailable] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [blocking, setBlocking] = useState<BlockingAutoDraft | null>(null)
  const [blockingError, setBlockingError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  const load = useCallback(async () => {
    setLoadError(null)
    setBlockingError(null)
    const [res, blockRes] = await Promise.all([
      apiFetch<AutoReleaseSettings>('/v1/admin/settings'),
      apiFetch<{ blockingDraft: BlockingAutoDraft | null }>('/v1/admin/releases/auto-release'),
    ])
    if (!res.ok) {
      setLoadError(res.error?.message ?? 'Could not load the auto-release setting')
    } else {
      const value = res.data?.auto_release_enabled
      setAvailable(typeof value === 'boolean')
      setEnabled(value === true)
    }
    if (!blockRes.ok) {
      setBlocking(null)
      setBlockingError(blockRes.error?.message ?? 'Could not check for a stuck automatic release')
    } else {
      setBlocking(blockRes.data?.blockingDraft ?? null)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load, projectId])

  async function change(next: boolean) {
    setSaving(true)
    const res = await apiFetch('/v1/admin/settings', {
      method: 'PATCH',
      body: JSON.stringify({ auto_release_enabled: next }),
    })
    setSaving(false)
    if (!res.ok) {
      toast.error('Could not change auto-release', res.error?.message)
      return
    }
    setEnabled(next)
    toast.success(next ? 'Auto-release is on' : 'Auto-release is off')
  }

  return (
    <Card className="p-3 space-y-2">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-1">
          <h3 className="text-sm font-semibold text-fg">
            Release automatically when you ship{' '}
            <InfoHint content="When you ship, Mushi Mushi drafts a release from the reports fixed since the last one and publishes it. Each reporter hears their bug is live. Nothing happens when no report was fixed." />
          </h3>
          <details className="text-xs text-fg-muted">
            <summary className="cursor-pointer hover:text-fg-secondary">What counts as shipping</summary>
            <p className="mt-1">
              A GitHub release is published, a production deploy succeeds, or your CI sends
              <code className="mx-1 break-all font-mono">release.published</code>to
              <code className="mx-1 break-all font-mono">/v1/ingest/recipe/events</code>. GitHub events need the Mushi Mushi GitHub
              App on the repo with the Releases and Deployments events. A CI event needs an agent key with{' '}
              <code className="font-mono">mcp:write</code> kept in CI secrets; the public SDK key records the event but
              never releases.
            </p>
          </details>
        </div>
        {canManage ? (
          <Toggle
            ariaLabel="Auto-release"
            checked={enabled === true}
            disabled={enabled === null || saving || !available}
            onChange={(next) => void change(next)}
          />
        ) : enabled !== null && available ? (
          <p className="text-sm text-fg" data-testid="auto-release-state">{enabled ? 'On' : 'Off'}</p>
        ) : null}
      </div>
      {!available && enabled !== null ? (
        <p className="text-xs text-fg-faint">Auto-release becomes available after the next server update.</p>
      ) : null}
      {blocking?.stale ? (
        <Callout
          tone="warn"
          label="Auto-release is paused"
          action={
            <Btn kind="open" variant="ghost" size="sm" to="/releases?tab=drafts">
              Open drafts
            </Btn>
          }
        >
          <p className="text-xs text-fg-secondary leading-snug">
            The automatic release <span>{blocking.version}</span> has been a draft since{' '}
            {consoleDate(blocking.createdAt, { time: true })} because its publish did not finish. Mushi Mushi releases nothing
            else automatically until you publish or delete it under Drafts.
          </p>
        </Callout>
      ) : blocking ? (
        <p className="text-xs text-fg-faint">
          Publishing the automatic release <span>{blocking.version}</span> now.
        </p>
      ) : null}
      {loadError ? <ErrorAlert title="Auto-release" message={loadError} /> : null}
      {blockingError ? <ErrorAlert title="Auto-release status" message={blockingError} /> : null}
    </Card>
  )
}
