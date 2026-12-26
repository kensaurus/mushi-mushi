/**
 * FILE: apps/admin/src/components/onboarding/IsItLiveCard.tsx
 * PURPOSE: "Is it live?": one sentence on whether this app's report button
 *          has been seen on a deployed site (GET /v1/admin/projects/:id/sdk-live,
 *          verdict in packages/server/.../_shared/sdk-live.ts), and the one
 *          thing to do next.
 *
 *          Why: on 2026-12-06 none of the 7 outside projects had ever been
 *          seen live; the furthest any got was localhost, and nothing in the
 *          console said so (adoption-research P1.3).
 *
 *          Load: asks once on mount, on "Check again" and when the tab comes
 *          back into focus. Never on a timer (the 2026-12-05 load freeze).
 */
import { useCallback, useEffect, useState } from 'react'
import { apiFetch } from '../../lib/supabase'
import { relativeTime } from '../../lib/setupGuideSteps'
import { Btn } from '../ui'
import { StatusWord } from '../ui/StatusWord'
import type { StatusWordState } from '../../lib/statusWords'

type Verdict =
  | { state: 'live'; sample: string | null; seenAt: string }
  | { state: 'local_only'; sample: string | null; seenAt: string }
  | { state: 'server_only'; seenAt: string }
  | { state: 'not_seen' }

type Phase = { kind: 'loading' } | { kind: 'error' } | { kind: 'ready'; verdict: Verdict }

/** Host (+ port) of an origin sample, for the sentence. */
function hostOf(sample: string | null): string | null {
  if (!sample) return null
  try {
    return new URL(sample).host || sample
  } catch {
    return sample
  }
}

/**
 * The status word, the sentence and the next step for one verdict.
 * @internal Exported for unit tests only.
 */
export function liveCopy(v: Verdict, now = Date.now()): { state: StatusWordState; text: string } {
  const ago = 'seenAt' in v ? relativeTime(v.seenAt, now) : null
  switch (v.state) {
    case 'live': {
      const where = hostOf(v.sample)
      return {
        state: 'ok',
        text: `Your report button is live${where ? ` on ${where}` : ''}${ago ? `, last seen ${ago}` : ''}. Bugs your users report now arrive here.`,
      }
    }
    case 'local_only': {
      const where = hostOf(v.sample)
      return {
        state: 'needs_you',
        text: `Seen only on your computer${where ? ` (${where})` : ''}. You can report from there now: press the button, write one line and send it. For your users, deploy the change, then open your live site once.`,
      }
    }
    case 'server_only':
      return {
        state: 'needs_you',
        text: 'Your key checked in from a server or a script, not from a web page. The report button runs in the browser: add it to the page your users open, deploy, then open that page once.',
      }
    case 'not_seen':
      return {
        state: 'not_checked',
        text: 'Mushi Mushi has not heard from your app yet. Add the report button, deploy, then open your live site once.',
      }
  }
}

export function IsItLiveCard({ projectId, quietUntilSeen = false }: {
  projectId: string
  /** Render nothing until a key has checked in (the first-run screen). */
  quietUntilSeen?: boolean
}) {
  const [phase, setPhase] = useState<Phase>({ kind: 'loading' })
  const [checking, setChecking] = useState(false)

  const load = useCallback(async () => {
    setChecking(true)
    const res = await apiFetch<Verdict>(`/v1/admin/projects/${projectId}/sdk-live`, { cache: 'no-store' })
    setChecking(false)
    setPhase(res.ok && res.data ? { kind: 'ready', verdict: res.data } : { kind: 'error' })
  }, [projectId])

  useEffect(() => {
    void load()
    const onFocus = () => {
      if (document.visibilityState === 'visible') void load()
    }
    document.addEventListener('visibilitychange', onFocus)
    return () => document.removeEventListener('visibilitychange', onFocus)
  }, [load])

  if (phase.kind === 'loading') return null
  // First run: the install card already says what to do before anything
  // checks in, so this card waits for the first check-in (one next step).
  if (quietUntilSeen && (phase.kind === 'error' || phase.verdict.state === 'not_seen')) return null
  const copy =
    phase.kind === 'ready'
      ? liveCopy(phase.verdict)
      : { state: 'not_checked' as const, text: 'Could not check right now. Try again in a minute.' }

  return (
    <div className="space-y-1.5" data-testid="is-it-live">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-sm font-semibold text-fg">Is it live?</h3>
        <StatusWord state={copy.state} />
      </div>
      <p className="text-xs leading-relaxed text-fg-secondary" data-testid="is-it-live-text">
        {copy.text}
      </p>
      {phase.kind === 'ready' && phase.verdict.state === 'live' ? null : (
        <Btn kind="bring" glyph="refresh" size="sm" variant="ghost" onClick={() => void load()} loading={checking} disabled={checking}>
          Check again
        </Btn>
      )}
    </div>
  )
}
