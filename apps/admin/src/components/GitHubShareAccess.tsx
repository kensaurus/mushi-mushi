/**
 * FILE: apps/admin/src/components/GitHubShareAccess.tsx
 * PURPOSE: "Use the same GitHub access as <app>" (owner, 2026-12-01: "stop
 *          making it a hassle"). When this app cannot reach its repo while
 *          another app you own or administer can, one press gives this app
 *          that access on the server (api/routes/github-share.ts). No token is
 *          shown or pasted. Hidden when there is nothing to offer.
 */

import { useState } from 'react'
import { Btn } from './ui'
import { apiFetchMutate } from '../lib/supabase'
import { usePageData } from '../lib/usePageData'

interface Candidates {
  repo: string | null
  candidate: { projectId: string; name: string; via: 'app' | 'token' } | null
}

interface ShareResult {
  via: 'app' | 'token'
  from: string
  probe: { status: string; detail: string } | null
}

/** Pure: the line after a share. @internal Exported for tests. */
export function shareOutcome(r: ShareResult, repo: string | null): { ok: boolean; text: string } {
  if (r.probe?.status === 'ok') return { ok: true, text: `Done: Mushi can open ${repo ?? 'the repo'} with ${r.from}'s GitHub access.` }
  return { ok: false, text: `Saved, but GitHub still refused ${repo ?? 'the repo'}. Connect GitHub for this app instead.` }
}

export function GitHubShareAccess({ projectId, onShared }: { projectId: string; onShared?: () => void }) {
  const q = usePageData<Candidates>(`/v1/admin/projects/${projectId}/github/share-candidates`)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null)
  const c = q.data?.candidate ?? null
  if (!c && !result) return null

  const share = async () => {
    if (!c) return
    setBusy(true)
    const r = await apiFetchMutate<ShareResult>(`/v1/admin/projects/${projectId}/github/share-from`, {
      method: 'POST',
      body: JSON.stringify({ sourceProjectId: c.projectId }),
    })
    setBusy(false)
    if (!r.ok || !r.data) return setResult({ ok: false, text: r.error?.message ?? 'Mushi could not share the access. Try again.' })
    const out = shareOutcome(r.data, q.data?.repo ?? null)
    setResult(out)
    if (out.ok) onShared?.()
  }

  return (
    <div className="flex flex-wrap items-center gap-2 rounded-md border border-edge-subtle bg-surface-raised px-3 py-2 text-xs" data-testid="github-share-access">
      {result ? (
        <span className={result.ok ? 'text-ok' : 'text-danger'} role="status">
          {result.text}
        </span>
      ) : c ? (
        <>
          <span className="min-w-0 flex-1 text-fg-secondary">
            {c.name} can already open {q.data?.repo ?? 'this repo'}. Give this app the same access, with nothing to paste.
          </span>
          <Btn size="sm" variant="primary" onClick={() => void share()} loading={busy}>
            Use the same GitHub access as {c.name}
          </Btn>
        </>
      ) : null}
    </div>
  )
}
