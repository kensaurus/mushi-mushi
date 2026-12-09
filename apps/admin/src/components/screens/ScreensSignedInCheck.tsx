/**
 * FILE: apps/admin/src/components/screens/ScreensSignedInCheck.tsx
 * PURPOSE: Screens' "Check signed-in pages" (ADR 0110). "Check my website"
 *          sees an app signed out; an app whose pages are behind a sign-in
 *          (a console, a dashboard) could only be re-checked with a capture
 *          script by hand (live walk 2026-12-04: the console itself). Here a
 *          computer of the person's opens the app's saved address in its own
 *          browser, signs in with a test account made for the check, takes
 *          the pages and sends them here.
 *
 *          One status line, one button. The card says the one thing missing
 *          (the address, the computer) with the place that fixes it, whether
 *          the check signs in (and why not), and where the newest check is.
 */

import { useEffect, useState } from 'react'
import { Btn, Card } from '../ui'
import { apiFetchMutate } from '../../lib/supabase'
import { usePageData } from '../../lib/usePageData'
import { WorkerUpdateHint } from '../pipeline/WorkerUpdateHint'
import { MIN_BACKGROUND_REFRESH_MS, tabVisible } from '../../lib/useFocusRefresh'
import { asUserRetry } from '../../lib/userRetry'

type RunnerState = 'ready' | 'busy' | 'paused' | 'outdated' | 'offline' | 'none'

/** @internal Exported for tests only. What GET /ux-captures/signed-in answers. */
export interface SignedInState {
  address: string | null
  runner: { state: RunnerState; hostname: string | null; line: string; update?: { platform: string | null } | null } | null
  account: { signsIn: boolean; why: string | null }
  newest: { runId: string; status: string; step: 'building' | 'waiting' | 'capturing' | 'done' | 'failed' | 'stopped'; startedAt: string; pages: number; why: string | null; explore?: boolean } | null
  /** ADR 0137: explore the app as a persona; present (available) only while the release flag is on for the app. */
  explore?: { available: boolean; line: string | null; personas: Array<{ id: string; name: string; locale: string; device: string }> }
}

/**
 * @internal Exported for tests only. Pure: what the start button sends. The
 * planned pages as before; with explore, the persona too (none = a plain
 * visitor), and the size only when the person picked one: otherwise the
 * persona's device decides (a phone persona is explored at phone size).
 * Never a password: the claim makes the account (ADR 0110).
 */
export function signedInBody(size: 'desktop' | 'phone', how: 'pages' | 'explore', personaId: string | null, sizePicked = true): Record<string, string> {
  if (how !== 'explore') return { size }
  return { ...(sizePicked || !personaId ? { size } : {}), mode: 'explore', ...(personaId ? { personaId } : {}) }
}

interface SignedInView {
  /** The one thing missing, with where it is fixed; null when the check can start. */
  blocker: { text: string; fixLabel: string; fixTo: string } | null
  /** The newest check in one line, or null when there has been none. */
  status: { tone: 'busy' | 'ok' | 'bad'; text: string; open: string | null } | null
  running: boolean
  /** The computer that takes the check, as a fact; null when the blocker already says what is wrong with it. */
  computer: string | null
}

const host = (address: string) => {
  try {
    const u = new URL(address)
    return `${u.host}${u.pathname.replace(/\/+$/, '')}`
  } catch {
    return address
  }
}

/** @internal Exported for tests only. Pure: what the card says and whether its button works. */
export function signedInView(s: SignedInState, projectId: string): SignedInView {
  const q = encodeURIComponent(projectId)
  const takes = !!s.runner && (s.runner.state === 'ready' || s.runner.state === 'busy')
  const blocker = !s.address
    ? { text: "Save your app's web address first.", fixLabel: 'Open Settings', fixTo: `/settings?tab=general&project=${q}` }
    : !takes
      ? { text: s.runner?.line ?? 'Could not read your workers.', fixLabel: 'Open Workers', fixTo: `/pipeline?tab=workers&project=${q}` }
      : null
  // Said once (yen-yen 2026-12-05: "No worker for this app..." twice, as a fact and as the blocker).
  const computer = s.runner && (takes || !blocker || blocker.text !== s.runner.line) ? s.runner.line : null
  const n = s.newest
  const running = !!n && (n.step === 'waiting' || n.step === 'capturing')
  const status: SignedInView['status'] = !n
    ? null
    : n.step === 'waiting'
      ? { tone: 'busy', text: `Waiting for ${s.runner?.hostname ?? 'your computer'} to start it.`, open: null }
      : n.step === 'capturing'
        ? n.explore
          ? { tone: 'busy', text: 'Exploring your app now: every page, tab and dialog it can reach. The map and scores show here when it finishes.', open: null }
          : { tone: 'busy', text: `Taking ${n.pages} page${n.pages === 1 ? '' : 's'} now. The scores show on Overview when it finishes.`, open: null }
        : n.step === 'done'
          ? { tone: 'ok', text: 'The last check finished.', open: n.runId }
          : { tone: 'bad', text: n.why ?? (n.step === 'stopped' ? 'The last check was stopped.' : 'The last check failed.'), open: null }
  return { blocker, status, running, computer }
}

const SIZES = [
  { id: 'desktop', label: 'Computer size' },
  { id: 'phone', label: 'Phone size' },
] as const

export function ScreensSignedInCheck({ projectId, onOpen }: { projectId: string; onOpen: (runId: string) => void }) {
  const q = usePageData<SignedInState>(`/v1/admin/projects/${projectId}/ux-captures/signed-in`)
  const [size, setSize] = useState<(typeof SIZES)[number]['id']>('desktop')
  const [how, setHow] = useState<'pages' | 'explore'>('pages')
  const [personaId, setPersonaId] = useState<string>('')
  const [sizePicked, setSizePicked] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const s = q.data ?? null
  const view = s ? signedInView(s, projectId) : null
  const running = !!view?.running
  // A check on its way: look again every 20 seconds until it lands.
  useEffect(() => {
    if (!running) return
    const t = setInterval(() => {
      if (tabVisible()) q.reload()
    }, MIN_BACKGROUND_REFRESH_MS)
    return () => clearInterval(t)
  }, [running, q.reload])

  const start = async () => {
    setBusy(true)
    setError(null)
    const r = await apiFetchMutate<{ runId: string; on: string | null; signsIn: boolean; already?: boolean }>(`/v1/admin/projects/${projectId}/ux-captures/signed-in`, { method: 'POST', body: JSON.stringify(signedInBody(size, how, personaId || null, sizePicked)) })
    setBusy(false)
    if (!r.ok || !r.data) return setError(r.error?.message ?? 'The check did not start.')
    q.reload()
  }

  return (
    <Card className="flex flex-col gap-4 p-4 sm:p-5" data-testid="screens-signed-in">
      <div className="min-w-0">
        <h3 className="text-base font-semibold text-fg">Check signed-in pages</h3>
        <p className="mt-0.5 max-w-reading text-sm text-fg-secondary">
          For pages behind a sign-in. A computer of yours opens your app in its own browser, signs in with a test account and has Claude review each page.
        </p>
      </div>
      {q.loading && !s ? <p className="text-sm text-fg-secondary" role="status">Checking your workers…</p> : null}
      {q.error && !s ? (
        <p className="flex flex-wrap items-center gap-3 text-sm text-fg" role="alert">
          <span className="min-w-0 flex-1">Mushi could not read this card. {q.errorMessage ?? 'The server did not answer.'}</span>
          <Btn kind="bring" glyph="refresh" size="sm" variant="ghost" onClick={() => asUserRetry(q.reload)}>Try again</Btn>
        </p>
      ) : null}
      {s && view ? (
        <>
          <ul className="flex flex-col gap-1.5 text-sm text-fg" data-testid="screens-signed-in-facts">
            {s.address ? <li>Address: <span className="font-medium">{host(s.address)}</span></li> : null}
            {s.runner && view.computer ? (
              <li className="flex items-center gap-1.5">
                <span aria-hidden="true" className={`size-2 rounded-full ${s.runner.state === 'ready' || s.runner.state === 'busy' ? 'bg-ok' : 'bg-warn'}`} />
                {view.computer}
              </li>
            ) : null}
            <li className="text-fg-secondary">{s.account.signsIn ? 'Signs in with a test account made for this check. Its password stays on your computer for the check only.' : s.account.why}</li>
          </ul>
          {s.runner?.update ? <WorkerUpdateHint platform={s.runner.update.platform} testId="screens-signed-in-update" /> : null}
          {view.status ? (
            <p className="flex flex-wrap items-center gap-2 text-sm text-fg" role="status" data-testid="screens-signed-in-status">
              <span aria-hidden="true" className={`size-2 rounded-full ${view.status.tone === 'ok' ? 'bg-ok' : view.status.tone === 'bad' ? 'bg-danger' : 'bg-info motion-safe:animate-pulse'}`} />
              <span className="min-w-0 flex-1">{view.status.text}</span>
              {view.status.open ? (
                <Btn kind="open" size="sm" variant="ghost" onClick={() => onOpen(view.status!.open!)}>Open it</Btn>
              ) : null}
            </p>
          ) : null}
          {view.blocker ? (
            <p className="flex flex-wrap items-center gap-3 text-sm text-fg" data-testid="screens-signed-in-blocker">
              <span className="min-w-0 flex-1">{view.blocker.text}</span>
              <Btn kind="open" size="sm" variant="ghost" to={view.blocker.fixTo}>{view.blocker.fixLabel}</Btn>
            </p>
          ) : (
            <div className="flex flex-wrap items-end gap-3">
              {s.explore?.available ? (
                <>
                  <label className="flex flex-col gap-1.5 text-sm font-medium text-fg">
                    What to check
                    <select value={how} onChange={(e) => setHow(e.target.value as typeof how)} disabled={busy || running} className="min-h-10 rounded-md border border-edge bg-surface-raised px-3 py-2 text-sm font-normal text-fg" data-testid="screens-signed-in-how">
                      <option value="pages">The most visited pages</option>
                      <option value="explore">Every page, tab and dialog it can reach</option>
                    </select>
                  </label>
                  {how === 'explore' ? (
                    <label className="flex flex-col gap-1.5 text-sm font-medium text-fg">
                      As
                      <select value={personaId} onChange={(e) => setPersonaId(e.target.value)} disabled={busy || running} className="min-h-10 rounded-md border border-edge bg-surface-raised px-3 py-2 text-sm font-normal text-fg" data-testid="screens-signed-in-persona">
                        <option value="">A plain visitor</option>
                        {s.explore.personas.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                      </select>
                    </label>
                  ) : null}
                </>
              ) : null}
              <label className="flex flex-col gap-1.5 text-sm font-medium text-fg">
                Screen size
                <select value={size} onChange={(e) => { setSize(e.target.value as typeof size); setSizePicked(true) }} disabled={busy || running} className="min-h-10 rounded-md border border-edge bg-surface-raised px-3 py-2 text-sm font-normal text-fg">
                  {SIZES.map((v) => <option key={v.id} value={v.id}>{v.label}</option>)}
                </select>
              </label>
              <Btn kind="run" size="sm" variant="ghost" onClick={() => void start()} loading={busy} disabled={busy || running} data-testid="screens-signed-in-start">
                Check signed-in pages
              </Btn>
            </div>
          )}
          {error ? <p className="text-sm text-danger" role="alert">{error}</p> : null}
        </>
      ) : null}
    </Card>
  )
}
