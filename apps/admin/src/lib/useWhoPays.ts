/**
 * FILE: apps/admin/src/lib/useWhoPays.ts
 * PURPOSE: "Who pays" on a dialog that starts a fix (#1417). Reads the app's
 *          Cursor accounts each time the dialog opens, never with the page,
 *          and says when the dialog may start: `ready` is false while the
 *          answer loads, after a failed read, when nothing can pay, and until
 *          a person replaces an account that can't pay any more.
 *
 *          WhoPaysField draws it. Send `cursorKeyId` on the dispatch;
 *          undefined means Mushi picks.
 */

import { useCallback, useEffect, useState } from 'react'
import { apiFetch } from './supabase'

/** GET /v1/admin/projects/:id/cursor-payers (cursor-payers.ts). */
interface CursorPayers {
  /** This fix runs on Cursor. False: there is nothing to choose. */
  cursor: boolean
  accounts: Array<{ id: string; label: string; remaining: number | null }>
  /** "Mushi picks" can start the fix. */
  auto: boolean
  /** Why there is no account to choose. */
  note: string | null
  /** The account "Mushi picks" would bill now; null when not known (an older server). */
  pick?: { id: string; label: string; remaining: number | null } | null
  /** The model the fix runs; with `modelBy: 'mushi'` only what the last fix ran. */
  model?: string | null
  /** Who decides it: the app's setting, Mushi Mushi when the fix starts, or the app's saved model. */
  modelBy?: 'setting' | 'mushi' | 'app'
}

const MUSHI_PICKS = 'auto'

export interface WhoPays {
  state: 'hidden' | 'loading' | 'error' | 'choose'
  options: Array<{ value: string; label: string }>
  /** MUSHI_PICKS, an account id, or '' until the person chooses. */
  value: string
  choose: (value: string) => void
  /** One line under the field: why it failed, why there is no choice, or what the choice means. */
  note: string | null
  /** Nothing can pay: the field links to Settings, AI keys. */
  noAccount: boolean
  retry: () => void
  ready: boolean
  cursorKeyId: string | undefined
  /** On Cursor: the model spec and who decides it, for the dialog's line. */
  model?: string | null
  modelBy?: CursorPayers['modelBy']
}

/** Same-named accounts are numbered, so two options never read alike. */
function accountOptions(accounts: CursorPayers['accounts']): WhoPays['options'] {
  const seen = new Map<string, number>()
  return accounts.map((a) => {
    const n = (seen.get(a.label) ?? 0) + 1
    seen.set(a.label, n)
    const name = accounts.filter((b) => b.label === a.label).length > 1 ? `${a.label} (${n})` : a.label
    // The percentage first: a label can be 80 characters and would cut it off.
    return { value: a.id, label: a.remaining == null ? name : `${a.remaining}% left · ${name}` }
  })
}

export function useWhoPays(input: {
  /** The dialog is open. */
  open: boolean
  projectId: string | null
  /** 'project' = the app's own agent; 'other' = an agent that never bills Cursor. */
  agent: 'project' | 'cursor_cloud' | 'other'
  targetRepoId?: string | null
  /** Start on this account instead of "Mushi picks". */
  startWith?: string | null
}): WhoPays {
  const { open, projectId, agent, targetRepoId, startWith } = input
  const path =
    open && projectId && agent !== 'other'
      ? `/v1/admin/projects/${encodeURIComponent(projectId)}/cursor-payers?agent=${agent}${targetRepoId ? `&targetRepoId=${encodeURIComponent(targetRepoId)}` : ''}`
      : null
  const [answer, setAnswer] = useState<{ path: string; data: CursorPayers | null; missing: boolean; error: string | null } | null>(null)
  const [picked, setPicked] = useState<string | null>(null)
  const [tries, setTries] = useState(0)

  useEffect(() => {
    if (!path) return
    let alive = true
    void apiFetch<CursorPayers>(path, { cache: 'no-store', userRetry: tries > 0 }).then((res) => {
      if (!alive) return
      const data = res.ok && res.data && Array.isArray(res.data.accounts) ? res.data : null
      // The route's own 404 is PROJECT_NOT_FOUND. Any other 404 (Hono's plain one, a function's
      // "No such route.") means this server predates the route.
      const code = res.error?.code
      const missing = !data && (code === 'NOT_FOUND' || (code === 'HTTP_ERROR' && /^404\b/.test(res.error?.message ?? '')))
      setAnswer({ path, data, missing, error: data ? null : (res.error?.message ?? 'Mushi Mushi could not check who pays.') })
    })
    return () => {
      alive = false
      setAnswer(null)
    }
  }, [path, tries])
  // A new opening starts again from the default.
  useEffect(() => {
    if (!open) return
    return () => {
      setPicked(null)
      setTries(0)
    }
  }, [open])

  const retry = useCallback(() => setTries((n) => n + 1), [])
  const base = { options: [], value: '', choose: setPicked, note: null, noAccount: false, retry, ready: false, cursorKeyId: undefined }
  // No app: the server refuses the dispatch and says so, so the button must not be dead.
  if (agent === 'other' || !projectId) return { ...base, state: 'hidden', ready: true }
  if (!path) return { ...base, state: 'hidden' }
  // An answer for another repo or agent is not an answer for this fix.
  const current = answer?.path === path ? answer : null
  if (!current) return { ...base, state: 'loading' }
  const data = current.data
  // An older server without this route: today's behaviour, no field, Mushi picks.
  if (!data && current.missing) return { ...base, state: 'hidden', ready: true }
  if (!data) return { ...base, state: 'error', note: current.error }
  if (!data.cursor) return { ...base, state: 'hidden', ready: true }

  const options = [...(data.auto ? [{ value: MUSHI_PICKS, label: 'Mushi Mushi picks' }] : []), ...accountOptions(data.accounts)]
  const wanted = picked ?? startWith ?? MUSHI_PICKS
  const value = options.some((o) => o.value === wanted) ? wanted : ''
  const note = !data.accounts.length
    ? data.note
    : !value
      ? wanted === MUSHI_PICKS ? 'Choose who pays.' : "The account you used can't pay for this fix now. Choose who pays."
      : value === MUSHI_PICKS
        ? data.pick
          ? `Mushi Mushi picks ${data.pick.label} now${data.pick.remaining == null ? '' : ` (${data.pick.remaining}% left)`}. If it is out of usage when the fix starts, the next account takes over.`
          : 'Mushi Mushi picks a saved account that can pay.'
        : 'Only this account is billed. If it runs out, the fix stops and asks you.'
  return { ...base, state: 'choose', model: data.model ?? null, modelBy: data.modelBy, options, value, note, noAccount: !data.accounts.length && !data.auto, ready: value !== '', cursorKeyId: value && value !== MUSHI_PICKS ? value : undefined }
}
