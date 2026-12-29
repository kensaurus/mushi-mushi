/**
 * FILE: apps/admin/src/components/repo/RepoCleanup.tsx
 * PURPOSE: Repo → Clean up (ADR 0051): delete the branches Mushi made whose
 *          pull request merged or closed, close Mushi's own stale, replaced
 *          or held fix PRs, turn on GitHub's automatic branch deletion, and
 *          restore a branch Mushi deleted.
 *
 * Nothing changes on GitHub from one click. Anyone who can edit the app asks
 * for a list; an owner or admin approves exactly that list (it expires after
 * an hour) and runs it once; Mushi checks every item again when it runs and
 * says, per item, what it did or why it refused. An owner or admin does the
 * three steps in one confirm (it took four presses a round, batch 4 B3); the
 * client approves only if the stored list is the one shown. A run's card
 * follows what execute answered until the server's read catches up (W9).
 *
 * Nothing is ticked for the person: they choose every branch and PR (live walk
 * 2026-12-01: 50 of 188 branches and green PRs were pre-ticked). A fix whose CI
 * passes is never listed. What the person ticks is kept across every refresh
 * and a browser reload (sessionStorage, keyed by app, repo and item).
 *
 * Data: GET  /v1/admin/projects/:id/repo-cleanup?shell=1, then ?repo=<name> per repo
 *       POST /v1/admin/projects/:id/repo-cleanup/requests         (ask)
 *       POST /v1/admin/projects/:id/repo-cleanup/restore          (ask to restore)
 *       POST /v1/admin/projects/:id/repo-cleanup/requests/:actionId/approve|reject|execute
 */

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Badge, Btn, Callout, Card, Checkbox, DisclosurePanel, Loading } from '../ui'
import { IconInfo } from '../icons'
import { ConfirmDialog } from '../ConfirmDialog'
import { PageLoadError } from '../PageLoadError'
import { formatRelative } from '../ui/metrics'
import { apiFetchMutate } from '../../lib/supabase'
import { usePageData } from '../../lib/usePageData'
import {
  actionTitle,
  afterExecute,
  CI_LABEL,
  cleanupBlockers,
  CLEANUP_STATUS,
  doneKeys,
  GITHUB_TOKEN_SETTINGS_PATH,
  loadTicks,
  olderThanDays,
  OUTCOME,
  payloadMatches,
  runSummary,
  saveTicks,
  shortSha,
  WHY_LABEL,
  type CleanupAction,
  type CleanupRepo,
  type CleanupView,
} from '../../lib/repoCleanup'
import { consoleDate } from '../../lib/format'
import { LIVE_RUN_POLL_MS, tabVisible } from '../../lib/useFocusRefresh'
import { HelpNote } from '../ui/HelpNote'
import { asUserRetry } from '../../lib/userRetry'

type Notice = { tone: 'info' | 'danger'; text: string } | null
type ListAction = 'delete_branches' | 'close_prs'
type Ask = (repo: string, action: ListAction | 'set_delete_branch_on_merge', keys?: string[]) => Promise<boolean>
/** What an owner or admin chose to clean up now: ask, approve and run in one confirm. */
interface RunPick {
  repo: string
  action: ListAction
  items: Array<{ key: string; headSha: string; label: string }>
}
/** One repository's list may take this long: GitHub pages through hundreds of branches. */
const REPO_READ_TIMEOUT_MS = 90_000
/** "Tick all closed more than N days ago". */
const OLD_DAYS = 7
const FINAL: ReadonlySet<string> = new Set(['executed', 'failed', 'rejected', 'expired'])

/** The person's own ticks, by `repo|key`; an item with none is unticked. */
type Choices = ReadonlyMap<string, boolean>

export function RepoCleanup({ projectId }: { projectId: string }) {
  const base = `/v1/admin/projects/${projectId}/repo-cleanup`
  // The shell (decisions, restore, who may act) at once; each repo's list after it, on its own.
  const { data, loading, error, errorMessage, reload } = usePageData<CleanupView>(`${base}?shell=1`)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<Notice>(null)
  // The answer to a list's button, shown in that list's action bar (it appeared at the top, out of sight).
  const [barNotice, setBarNotice] = useState<Record<string, Notice>>({})
  const [confirm, setConfirm] = useState<{ action: CleanupAction; kind: 'execute' | 'reject' } | null>(null)
  const [runPick, setRunPick] = useState<RunPick | null>(null)
  const [showHow, setShowHow] = useState(false)
  // Read the repos again after something that changes them (an ask, a run, a restore).
  const [repoEpoch, setRepoEpoch] = useState(0)
  // Ticks survive a browser reload in this tab (sessionStorage, per app and repo).
  const [choices, setChoices] = useState<Choices>(() => loadTicks(projectId))
  useEffect(() => saveTicks(projectId, choices), [projectId, choices])
  // What the execute call answered, per clean-up, until the server's own read says it finished.
  const [ran, setRan] = useState<Record<string, CleanupAction>>({})
  const [runIds, setRunIds] = useState<string[]>([])
  const [loaded, setLoaded] = useState<Record<string, CleanupRepo>>({})
  const onLoaded = useCallback((r: CleanupRepo) => setLoaded((m) => (m[r.repo] === r ? m : { ...m, [r.repo]: r })), [])
  const choose = useCallback((repo: string, keys: string[], on: boolean) => {
    setChoices((prev) => {
      const next = new Map(prev)
      for (const k of keys) next.set(`${repo}|${k}`, on)
      return next
    })
  }, [])

  const applyRun = useCallback((a: CleanupAction, answer: unknown) => {
    const next = afterExecute(a, answer, new Date())
    if (!next) return
    setRan((m) => ({ ...m, [a.id]: next }))
    setRunIds((ids) => [a.id, ...ids.filter((x) => x !== a.id)])
  }, [])

  const post = async (url: string, body: unknown, okText: (data: unknown) => string, rereadRepos = false, onOk?: (data: unknown) => void) => {
    setBusy(true)
    setNotice(null)
    try {
      const res = await apiFetchMutate<unknown>(url, { method: 'POST', body: JSON.stringify(body ?? {}) })
      if (res.ok) onOk?.(res.data)
      setNotice(res.ok ? { tone: 'info', text: okText(res.data) } : { tone: 'danger', text: res.error?.message ?? 'That did not work. Try again in a minute.' })
      return res.ok
    } finally {
      setBusy(false)
      reload()
      if (rereadRepos) setRepoEpoch((e) => e + 1)
    }
  }

  const ask: Ask = async (repo, action, keys) => {
    const say = (n: Notice) => setBarNotice((m) => ({ ...m, [`${repo}|${action}`]: n }))
    setBusy(true)
    say(null)
    try {
      const res = await apiFetchMutate<unknown>(`${base}/requests`, { method: 'POST', body: JSON.stringify({ action, repo, ...(keys ? { keys } : {}) }) })
      say(res.ok
        ? { tone: 'info', text: 'Asked. An owner or admin approves it under "Waiting for a decision" before anything changes on GitHub.' }
        : { tone: 'danger', text: res.error?.message ?? 'That did not work. Try again in a minute.' })
      return res.ok
    } finally {
      setBusy(false)
      reload()
      setRepoEpoch((e) => e + 1)
    }
  }

  /** Owner or admin: ask, approve exactly the list shown, and run it, in one confirm. */
  const runChosen = async (pick: RunPick) => {
    const say = (n: Notice) => setBarNotice((m) => ({ ...m, [`${pick.repo}|${pick.action}`]: n }))
    setBusy(true)
    say(null)
    try {
      const req = await apiFetchMutate<{ id: string; payloadSha256: string; payload?: CleanupAction['payload'] }>(`${base}/requests`, {
        method: 'POST',
        body: JSON.stringify({ action: pick.action, repo: pick.repo, keys: pick.items.map((i) => i.key) }),
      })
      if (!req.ok || !req.data) {
        say({ tone: 'danger', text: req.error?.message ?? 'That did not work. Try again in a minute.' })
        return
      }
      const { id, payloadSha256 } = req.data
      if (!payloadMatches(pick.items, req.data.payload?.items)) {
        say({ tone: 'danger', text: 'The list changed on GitHub after you ticked it, so nothing ran. Read the new list and choose again; reject the old one under "Waiting for a decision".' })
        return
      }
      const ok = await apiFetchMutate<unknown>(`${base}/requests/${id}/approve`, { method: 'POST', body: JSON.stringify({ payloadSha256 }) })
      if (!ok.ok) {
        say({ tone: 'danger', text: `${ok.error?.message ?? 'It was not approved.'} It waits under "Waiting for a decision".` })
        return
      }
      const ex = await apiFetchMutate<unknown>(`${base}/requests/${id}/execute`, { method: 'POST', body: '{}' })
      if (!ex.ok) {
        say({ tone: 'danger', text: `${ex.error?.message ?? 'It did not run.'} It stays approved for an hour under "Waiting for a decision".` })
        return
      }
      const now = new Date().toISOString()
      applyRun(
        {
          id,
          action: pick.action,
          repo: pick.repo,
          itemCount: pick.items.length,
          payload: req.data.payload ?? { items: [] },
          payloadSha256,
          reason: null,
          status: 'approved',
          requestedBy: '',
          requestedAt: now,
          expiresAt: null,
          executedAt: null,
          result: null,
          error: null,
        },
        ex.data,
      )
      say({ tone: 'info', text: (ex.data as { detail?: string } | null)?.detail ?? 'Running. Each item’s result appears at the top as it finishes.' })
    } finally {
      setBusy(false)
      reload()
      setRepoEpoch((e) => e + 1)
    }
  }

  // The server's read wins once it says the clean-up finished; until then, what execute answered.
  const actions = useMemo(() => {
    const server = data?.actions ?? []
    const merged = server.map((a) => (ran[a.id] && !FINAL.has(a.status) ? ran[a.id] : a))
    for (const id of runIds) if (ran[id] && !server.some((a) => a.id === id)) merged.unshift(ran[id])
    return merged
  }, [data, ran, runIds])
  const lastRuns = useMemo(() => runIds.map((id) => actions.find((a) => a.id === id)).filter((a): a is CleanupAction => !!a), [actions, runIds])
  const waiting = useMemo(() => actions.filter((a) => !runIds.includes(a.id) && (a.status === 'pending_approval' || a.status === 'approved' || a.status === 'executing')), [actions, runIds])
  // A long run answers 202 and goes on: read again every 10 s (while visible) while one started in the last 10 minutes is running.
  const running = actions.some((a) => a.status === 'executing' && !!a.executedAt && Date.now() - Date.parse(a.executedAt) < 10 * 60_000)
  useEffect(() => {
    if (!running) return
    const t = setInterval(() => {
      if (tabVisible()) reload()
    }, LIVE_RUN_POLL_MS)
    return () => clearInterval(t)
  }, [running, reload])
  // A run that just finished changed the repos: read their lists again.
  const wasRunning = useRef(running)
  useEffect(() => {
    if (wasRunning.current && !running) setRepoEpoch((e) => e + 1)
    wasRunning.current = running
  }, [running])
  // Ticks of items a run finished go: those branches and PRs are gone.
  const cleared = useRef(new Set<string>())
  useEffect(() => {
    for (const a of lastRuns) {
      if (a.status !== 'executed' || !a.repo || cleared.current.has(a.id)) continue
      cleared.current.add(a.id)
      const keys = doneKeys(a)
      if (keys.length) choose(a.repo, keys, false)
    }
  }, [lastRuns, choose])
  const finished = useMemo(() => actions.filter((a) => !waiting.includes(a) && !runIds.includes(a.id)).slice(0, 10), [actions, waiting, runIds])
  // An older server ignores ?shell=1 and sends every repo's list: use them as they are.
  const inline = (data?.repos.length ?? 0) > 0
  const repoNames = inline ? (data?.repos ?? []).map((r) => r.repo) : (data?.repoNames ?? [])
  const blockers = useMemo(() => cleanupBlockers(inline ? (data?.repos ?? []) : Object.values(loaded)), [data, inline, loaded])

  // A refresh that fails keeps the list and the person's ticks on screen.
  if (error && !data) return <PageLoadError error={error} resource="clean-up list" endpoint={base} onRetry={reload} />
  if (loading && !data) return <Loading text="Reading your repositories…" />
  if (!data) return null
  const cardProps: CardProps = {
    canRequest: data.canRequest,
    canDecide: data.canDecide && !data.migrationPending,
    busy,
    staleDays: data.staleDays,
    maxItems: data.limits.maxItems,
    onAsk: ask,
    onRunNow: setRunPick,
    choices,
    onChoose: choose,
    barNotice,
  }
  const restoreRun = (a: CleanupAction) => data.restorable.filter((r) => r.action_id === a.id)

  return (
    <div className="flex flex-col gap-3">
      {/* What blocks the tab comes first, said once, with its fix. */}
      {blockers.map((b) => (
        <Callout
          key={b.message}
          tone="warn"
          label={b.repos.length === repoNames.length ? 'Clean-up cannot read your repositories' : `Clean-up cannot read ${b.repos.join(', ')}`}
          action={b.needsToken && data.canRequest ? <Btn kind="open" size="sm" to={GITHUB_TOKEN_SETTINGS_PATH}>Add token</Btn> : undefined}
        >
          <span className="text-xs" data-testid="repo-cleanup-blocker">{b.message}</span>
        </Callout>
      ))}
      {/* How it works and the race note, behind ONE control: the info mark only showed a hover
          tooltip and the words beside it opened a panel, two controls for one thing that read as
          "does nothing" (re-check 2026-12-01, U14). The whole line is the button, and it looks like one. */}
      <div className="flex flex-col gap-1">
        <div className="text-2xs" data-testid="repo-cleanup-how">
          <button
            type="button"
            className="inline-flex items-center gap-1.5 text-left font-medium text-accent-foreground underline underline-offset-2 hover:text-accent"
            aria-expanded={showHow}
            aria-controls="repo-cleanup-how-panel"
            onClick={() => setShowHow((v) => !v)}
          >
            <IconInfo className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            {showHow ? 'Hide how clean-up works' : 'How clean-up works'}
          </button>
        </div>
        {showHow && (
          <p id="repo-cleanup-how-panel" className="max-w-prose text-xs text-fg-muted" data-testid="repo-cleanup-how-panel">
            {howCleanupWorks(data.limits)} {data.raceNote}
          </p>
        )}
      </div>
      {data.migrationPending && (
        <Callout tone="warn">
          <span className="text-xs">This server cannot keep a record of clean-ups yet. You can read the list. Running a clean-up works once whoever runs the server installs the newest update.</span>
        </Callout>
      )}
      {notice && (
        <Callout tone={notice.tone}>
          <span role="status" className="text-xs">{notice.text}</span>
        </Callout>
      )}
      {error && <p className="text-xs text-fg-muted" role="status">Could not refresh just now; this is the list from before. {errorMessage ?? error}</p>}

      {lastRuns.length > 0 && (
        <Card className="p-3" data-testid="repo-cleanup-last-run">
          <h3 className="mb-2 text-sm font-semibold text-fg">Just ran</h3>
          <ul className="flex flex-col divide-y divide-edge-subtle">
            {lastRuns.map((a) => {
              const back = restoreRun(a)
              return (
                <ActionRow key={a.id} action={a}>
                  {back.length > 0 && data.canRequest && (
                    <div>
                      <Btn kind="send" glyph="undo" size="sm" variant="ghost" disabled={busy} onClick={() => post(`${base}/restore`, { itemIds: back.map((r) => r.id) }, () => 'Asked to restore. An owner or admin approves it before Mushi Mushi recreates the branches.', true)}>
                        Restore {countWord(back.length, 'branch', 'branches')}
                      </Btn>
                    </div>
                  )}
                </ActionRow>
              )
            })}
          </ul>
        </Card>
      )}

      {waiting.length > 0 && (
        <Card className="p-3">
          <h3 className="mb-2 text-sm font-semibold text-fg">Waiting for a decision</h3>
          <ul className="flex flex-col divide-y divide-edge-subtle">
            {waiting.map((a) => (
              <ActionRow key={a.id} action={a}>
                {!data.canDecide && <p className="text-xs text-fg-faint">An owner or admin of the team decides.</p>}
                {data.canDecide && (
                  <div className="flex flex-wrap gap-2">
                    {a.status === 'pending_approval' && (
                      <Btn kind="save" variant="ghost" size="sm" disabled={busy || data.migrationPending} onClick={() => post(`${base}/requests/${a.id}/approve`, { payloadSha256: a.payloadSha256 }, () => 'Approved for one hour. Run it when you are ready.')}>
                        Approve this list
                      </Btn>
                    )}
                    {a.status === 'approved' && (
                      <Btn kind="send" size="sm" variant="danger" disabled={busy} onClick={() => setConfirm({ action: a, kind: 'execute' })}>
                        Run now
                      </Btn>
                    )}
                    {(a.status === 'pending_approval' || a.status === 'approved') && (
                      <Btn kind="destructive" glyph="stop" size="sm" variant="ghost" disabled={busy} onClick={() => setConfirm({ action: a, kind: 'reject' })}>
                        Reject
                      </Btn>
                    )}
                  </div>
                )}
              </ActionRow>
            ))}
          </ul>
        </Card>
      )}

      {inline
        ? data.repos.map((r) => <RepoCard key={r.repo} repo={r} {...cardProps} />)
        : repoNames.map((name) => <RepoSection key={name} projectId={projectId} repo={name} epoch={repoEpoch} onLoaded={onLoaded} {...cardProps} />)}
      {repoNames.length === 0 && <p className="text-xs text-fg-muted">No GitHub repository is connected to this app.</p>}

      {data.restorable.length > 0 && (
        <RestoreCard items={data.restorable} canRequest={data.canRequest} busy={busy} onRestore={(itemIds) => post(`${base}/restore`, { itemIds }, () => 'Asked to restore. An owner or admin approves it before Mushi Mushi recreates the branches.', true)} />
      )}

      {finished.length > 0 && (
        <DisclosurePanel title="Recent clean-ups" trailing={<span className="text-2xs font-normal text-fg-faint">{finished.length}</span>}>
          <ul className="flex flex-col divide-y divide-edge-subtle px-3">
            {finished.map((a) => <ActionRow key={a.id} action={a} />)}
          </ul>
        </DisclosurePanel>
      )}

      {confirm && (
        <ConfirmDialog confirmKind={confirm.kind === 'execute' ? 'send' : 'destructive'}
          title={confirm.kind === 'execute' ? `${actionTitle(confirm.action)} now?` : `Reject "${actionTitle(confirm.action)}"?`}
          body={confirm.kind === 'execute' ? RUN_BODY : 'The request closes and cannot be approved later. Ask again if you change your mind.'}
          details={confirm.kind === 'execute' ? <ItemList action={confirm.action} /> : undefined}
          confirmLabel={confirm.kind === 'execute' ? 'Run now' : 'Reject'}
          tone="danger"
          loading={busy}
          onCancel={() => setConfirm(null)}
          onConfirm={async () => {
            const { action, kind } = confirm
            if (kind === 'execute') {
              await post(`${base}/requests/${action.id}/execute`, {}, (d) => (d as { detail?: string; status?: string } | null)?.detail ?? 'Still running. Each item’s result appears at the top as it finishes.', true, (d) => applyRun(action, d))
            } else await post(`${base}/requests/${action.id}/reject`, {}, () => 'Rejected.')
            setConfirm(null)
          }}
        />
      )}

      {runPick && (
        <ConfirmDialog confirmKind="destructive"
          title={runPick.action === 'delete_branches' ? `Delete ${countWord(runPick.items.length, 'branch', 'branches')} now?` : `Close ${countWord(runPick.items.length, 'pull request', 'pull requests')} now?`}
          body={RUN_BODY}
          details={
            <ul className="max-h-48 overflow-y-auto font-mono text-2xs text-fg-secondary">
              {runPick.items.map((i) => <li key={i.key}>{i.label} {shortSha(i.headSha)}</li>)}
            </ul>
          }
          confirmLabel={runPick.action === 'delete_branches' ? 'Delete now' : 'Close now'}
          tone="danger"
          loading={busy}
          onCancel={() => setRunPick(null)}
          onConfirm={async () => {
            await runChosen(runPick)
            setRunPick(null)
          }}
        />
      )}
    </div>
  )
}

const RUN_BODY =
  'Mushi Mushi checks each item again first and skips anything that moved or that an open pull request uses. Deleted branches can be restored from this tab at the commit shown; a closed pull request can be reopened on GitHub.'

const countWord = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

function ItemList({ action }: { action: CleanupAction }) {
  const items = action.payload.items ?? []
  if (items.length === 0) return null
  return (
    <ul className="max-h-48 overflow-y-auto font-mono text-2xs text-fg-secondary">
      {items.map((i) => (
        <li key={i.key}>
          {i.branch ?? (i.prNumber ? `#${i.prNumber}` : i.key)} {shortSha(i.headSha ?? i.sha)}
        </li>
      ))}
    </ul>
  )
}

function ActionRow({ action, children }: { action: CleanupAction; children?: ReactNode }) {
  const st = CLEANUP_STATUS[action.status] ?? CLEANUP_STATUS.pending_approval
  const results = action.result?.items ?? []
  // A run says what it did ("Done · 2 deleted · 1 refused"), not only "Done".
  const label = action.status === 'executed' || action.status === 'executing' || action.result?.code === 'RUN_STOPPED' ? runSummary(action) : st.label
  return (
    <li className="flex flex-col gap-1.5 py-2">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs font-medium text-fg">{actionTitle(action)}</span>
        <Badge tone={st.tone}>{label}</Badge>
      </div>
      <p className="text-xs text-fg-faint">
        Asked {formatRelative(action.requestedAt)}
        {action.expiresAt && action.status === 'approved' ? ` · approval ends ${consoleDate(action.expiresAt, { time: true })}` : ''}
        {action.reason ? ` · ${action.reason}` : ''}
      </p>
      {results.length === 0 && action.status !== 'executed' && <ItemList action={action} />}
      {action.error && results.length === 0 && <p className="text-xs text-danger">{action.error}</p>}
      {results.length > 0 && (
        <ul className="flex flex-col gap-0.5">
          {results.map((r) => (
            <li key={r.key} className="flex flex-wrap items-baseline gap-2 text-2xs">
              <Badge tone={OUTCOME[r.outcome]?.tone ?? 'neutral'}>{OUTCOME[r.outcome]?.label ?? r.outcome}</Badge>
              <span className="text-fg-secondary">{r.branch ?? (r.prNumber ? `#${r.prNumber}` : r.key)}</span>
              <span className="text-fg-muted">{r.detail}</span>
            </li>
          ))}
        </ul>
      )}
      {children}
    </li>
  )
}

interface CardProps {
  maxItems: number
  canRequest: boolean
  /** An owner or admin: the list's button asks, approves and runs in one confirm. */
  canDecide: boolean
  busy: boolean
  staleDays: number
  onAsk: Ask
  onRunNow: (pick: RunPick) => void
  choices: Choices
  onChoose: (repo: string, keys: string[], on: boolean) => void
  /** The last answer per `repo|action`, shown in that list's action bar. */
  barNotice: Record<string, Notice>
}

/** One repository's list, read on its own with its own progress line (a big repo took longer than 15 s). */
function RepoSection({ projectId, repo, epoch, onLoaded, ...card }: CardProps & { projectId: string; repo: string; epoch: number; onLoaded: (r: CleanupRepo) => void }) {
  const q = usePageData<CleanupView>(`/v1/admin/projects/${projectId}/repo-cleanup?repo=${encodeURIComponent(repo)}`, { timeoutMs: REPO_READ_TIMEOUT_MS, deps: [epoch] })
  const preview = q.data?.repos.find((r) => r.repo.toLowerCase() === repo.toLowerCase()) ?? null
  useEffect(() => {
    if (preview) onLoaded(preview)
  }, [preview, onLoaded])
  if (preview) return <RepoCard repo={preview} {...card} />
  return (
    <Card className="flex flex-col gap-2 p-3" data-testid="repo-cleanup-reading">
      <h3 className="text-sm font-semibold text-fg">{repo}</h3>
      {q.error ? (
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="text-danger">Could not read this repository: {q.errorMessage ?? q.error}</span>
          <Btn kind="bring" glyph="refresh" size="sm" variant="ghost" onClick={() => asUserRetry(q.reload)}>Try again</Btn>
        </div>
      ) : (
        <ReadingLine />
      )}
    </Card>
  )
}

/** "Reading the branches and pull requests from GitHub · 12 s", so a long read never looks stuck. */
function ReadingLine() {
  const [seconds, setSeconds] = useState(0)
  useEffect(() => {
    const t = setInterval(() => setSeconds((s) => s + 1), 1000)
    return () => clearInterval(t)
  }, [])
  return (
    <p role="status" className="text-xs text-fg-muted">
      Reading the branches and pull requests from GitHub · {seconds} s{seconds >= 15 ? '. A big repository can take up to a minute.' : ''}
    </p>
  )
}

/**
 * The list's main button, pinned to the bottom of the card while the person
 * scrolls the list, with the ticked count and the answer next to it (the
 * button sat under 336 rows and the answer appeared at the top, live walk
 * 2026-12-01).
 */
function ActionBar({ testId, ticked, notice, children }: { testId: string; ticked: number; notice: Notice; children: ReactNode }) {
  return (
    <div className="sticky bottom-0 z-10 -mx-3 flex flex-col gap-1 border-t border-edge-subtle bg-surface/95 px-3 py-2 backdrop-blur-sm" data-testid={testId}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-2xs font-medium tabular-nums text-fg-secondary">{ticked} ticked</span>
        {children}
      </div>
      {notice && (
        <p role="status" className={`text-xs ${notice.tone === 'danger' ? 'text-danger' : 'text-fg-muted'}`}>
          {notice.text}
        </p>
      )}
    </div>
  )
}

function RepoCard({ repo, canRequest, canDecide, busy, staleDays, maxItems, onAsk, onRunNow, choices, onChoose, barNotice }: CardProps & { repo: CleanupRepo }) {
  const ticked = (item: { key: string }) => choices.get(`${repo.repo}|${item.key}`) ?? false
  const chosenBranches = repo.branches.filter(ticked).map((b) => b.key)
  const chosenPrs = repo.prs.filter(ticked).map((p) => p.key)
  const oldBranches = olderThanDays(repo.branches, OLD_DAYS, new Date())
  const pick = (action: ListAction): RunPick =>
    action === 'delete_branches'
      ? { repo: repo.repo, action, items: repo.branches.filter(ticked).map((b) => ({ key: b.key, headSha: b.headSha, label: b.branch })) }
      : { repo: repo.repo, action, items: repo.prs.filter(ticked).map((p) => ({ key: p.key, headSha: p.headSha, label: `#${p.prNumber}` })) }
  const branchWord = (n: number) => `${n} branch${n === 1 ? '' : 'es'}`
  const prWord = (n: number) => `${n} pull request${n === 1 ? '' : 's'}`

  return (
    <Card className="flex flex-col gap-3 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-fg">{repo.repo}</h3>
        {repo.defaultBranch && <span className="text-2xs text-fg-faint">default branch {repo.defaultBranch}</span>}
      </div>
      {/* The reason is stated once at the top of the tab (cleanupBlockers). */}
      {repo.error && <p className="text-xs text-fg-muted">Not read: see the note at the top.</p>}
      {/* text walls round 3: the instruction is on screen again (regression from #1498). */}
      {repo.truncated && <p className="text-xs text-fg-secondary" data-testid="repo-cleanup-truncated">GitHub listed more than Mushi Mushi reads at once: run another clean-up to see the rest.</p>}

      {!repo.error && (
        <section className="flex flex-col gap-1.5">
          <h4 className="text-xs font-medium text-fg">Branches you can delete ({repo.branches.length})</h4>
          {repo.branches.length === 0 ? (
            <p className="text-xs text-fg-muted">Nothing to delete: every branch Mushi Mushi made is gone or still in use.{repo.gone > 0 ? ` ${repo.gone} are already gone from GitHub.` : ''}</p>
          ) : (
            <>
              {/* Before a delete, on screen as one line (text walls round 3: it sat behind an (i)). */}
              {canRequest && <p className="text-xs text-fg-secondary" data-testid="repo-cleanup-branch-note">
                Nothing is ticked for you; a deleted branch can be restored from this tab.
              </p>}
              <ul className="flex flex-col gap-1">
                {repo.branches.map((b) => (
                  <li key={b.key} className="flex flex-col gap-0.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <PickOrName may={canRequest} label={`${b.branch} at ${shortSha(b.headSha)}`} checked={ticked(b)} onChange={(on) => onChoose(repo.repo, [b.key], on)} />
                      {b.shippedIn ? <Badge tone="ok">Shipped in #{b.shippedIn}</Badge> : null}
                    </div>
                    {/* "PR number · closed, not merged · date": the same 16-word sentence stood under every
                        branch (90 at 390 px, text walls round 3); the sentence is the tooltip and the
                        screen-reader text. */}
                    <span className="pl-5 text-2xs tabular-nums text-fg-muted" title={b.reason} data-testid="repo-cleanup-branch-why">
                      <span aria-hidden>
                        #{b.prNumber} · {b.shippedIn ? 'shipped' : b.prState === 'merged' ? 'merged' : 'closed, not merged'}
                        {b.closedAt ? ` · ${consoleDate(b.closedAt)}` : ''}
                      </span>
                      <span className="sr-only">{b.reason}</span>
                    </span>
                  </li>
                ))}
              </ul>
              {canRequest && <ActionBar testId="repo-cleanup-bar-branches" ticked={chosenBranches.length} notice={barNotice[`${repo.repo}|delete_branches`] ?? null}>
                {canDecide ? (
                  <Btn kind="destructive" size="sm" variant="danger" disabled={busy || chosenBranches.length === 0 || chosenBranches.length > maxItems} onClick={() => onRunNow(pick('delete_branches'))}>
                    Delete {branchWord(chosenBranches.length)} now
                  </Btn>
                ) : (
                  <Btn kind="send" size="sm" disabled={busy || chosenBranches.length === 0 || chosenBranches.length > maxItems} onClick={() => onAsk(repo.repo, 'delete_branches', chosenBranches)}>
                    Ask to delete {branchWord(chosenBranches.length)}
                  </Btn>
                )}
                {chosenBranches.length === 0 && (
                  <Btn kind="open" glyph="none" size="sm" variant="ghost" disabled={busy} onClick={() => onChoose(repo.repo, repo.branches.slice(0, maxItems).map((b) => b.key), true)}>
                    Tick {repo.branches.length > maxItems ? `the first ${maxItems}` : 'all'}
                  </Btn>
                )}
                {chosenBranches.length === 0 && oldBranches.length > 0 && (
                  <Btn kind="open" glyph="none" size="sm" variant="ghost" disabled={busy} onClick={() => onChoose(repo.repo, oldBranches.slice(0, maxItems), true)}>
                    {oldBranches.length > maxItems ? `Tick the first ${maxItems} closed more than ${OLD_DAYS} days ago` : `Tick all closed more than ${OLD_DAYS} days ago (${oldBranches.length})`}
                  </Btn>
                )}
                {chosenBranches.length > 0 && (
                  <Btn kind="open" glyph="none" size="sm" variant="ghost" disabled={busy} onClick={() => onChoose(repo.repo, chosenBranches, false)}>
                    Untick all
                  </Btn>
                )}
              </ActionBar>}
              {chosenBranches.length > maxItems && <p className="text-xs text-warn">At most {maxItems} go in one clean-up. Untick {chosenBranches.length - maxItems}.</p>}
              {canRequest && repo.branches.length > maxItems && <p className="text-xs text-fg-muted">At most {maxItems} go in one clean-up. Run another for the rest after this one.</p>}
            </>
          )}
        </section>
      )}

      {!repo.error && (
        <section className="flex flex-col gap-1.5">
          <h4 className="text-xs font-medium text-fg">Fix pull requests to close ({repo.prs.length})</h4>
          {repo.prs.length === 0 ? (
            <HelpNote>None: no open Mushi Mushi fix is replaced by a newer one, held by the AI review, or without new commits for {staleDays} days.</HelpNote>
          ) : (
            <>
              <p className="text-xs text-fg-muted">A fix whose CI passes is never listed{canRequest ? ', and nothing is ticked for you' : ''}.</p>
              <ul className="flex flex-col gap-1">
                {repo.prs.map((p) => (
                  <li key={p.key} className="flex flex-col gap-0.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <PickOrName may={canRequest} label={`#${p.prNumber} (${p.branch})`} checked={ticked(p)} onChange={(on) => onChoose(repo.repo, [p.key], on)} />
                      {p.ci ? <Badge tone={CI_LABEL[p.ci].tone}>{CI_LABEL[p.ci].label}</Badge> : null}
                      {p.why.map((w) => <Badge key={w} tone="neutral">{WHY_LABEL[w]}</Badge>)}
                    </div>
                    <span className="pl-5 text-2xs text-fg-muted">{p.reason}{p.updatedAt ? ` Last activity ${formatRelative(p.updatedAt)}.` : ''} The reason is kept as a note on the report.</span>
                  </li>
                ))}
              </ul>
              {canRequest && <ActionBar testId="repo-cleanup-bar-prs" ticked={chosenPrs.length} notice={barNotice[`${repo.repo}|close_prs`] ?? null}>
                {canDecide ? (
                  <Btn kind="destructive" size="sm" variant="danger" disabled={busy || chosenPrs.length === 0 || chosenPrs.length > maxItems} onClick={() => onRunNow(pick('close_prs'))}>
                    Close {prWord(chosenPrs.length)} now
                  </Btn>
                ) : (
                  <Btn kind="send" size="sm" disabled={busy || chosenPrs.length === 0 || chosenPrs.length > maxItems} onClick={() => onAsk(repo.repo, 'close_prs', chosenPrs)}>
                    Ask to close {prWord(chosenPrs.length)}
                  </Btn>
                )}
                {chosenPrs.length === 0 && (
                  <Btn kind="open" glyph="none" size="sm" variant="ghost" disabled={busy} onClick={() => onChoose(repo.repo, repo.prs.slice(0, maxItems).map((p) => p.key), true)}>
                    Tick {repo.prs.length > maxItems ? `the first ${maxItems}` : 'all'}
                  </Btn>
                )}
              </ActionBar>}
              {chosenPrs.length > maxItems && <p className="text-xs text-warn">At most {maxItems} go in one clean-up. Untick {chosenPrs.length - maxItems}.</p>}
            </>
          )}
        </section>
      )}

      {!repo.error && repo.deleteBranchOnMerge === false && (
        <section className="flex flex-col gap-1">
          <h4 className="text-xs font-medium text-fg">Delete branches when a pull request merges</h4>
          {/* text walls round 3: what the action does (and why it cannot) is on screen again (regression from #1498); the why stays in the (i). */}
          <div className="flex items-start gap-1 text-2xs text-fg-secondary" data-testid="repo-cleanup-setting-note">
            <span>
              {canRequest ? <>This turns on “Automatically delete head branches” for {repo.repo}; Mushi Mushi never turns it off.</> : <>GitHub keeps merged branches in {repo.repo}: “Automatically delete head branches” is off.</>}
              {canRequest && !repo.canChangeSetting && ' The stored GitHub token needs "Administration: Read and write" on this repository.'}
            </span>
            <HelpNote>GitHub can delete a pull request’s branch as soon as it merges, so branches stop piling up.</HelpNote>
          </div>
          {canRequest && <div>
            <Btn kind="send" size="sm" variant="ghost" disabled={busy || !repo.canChangeSetting || repo.settingPending} onClick={() => onAsk(repo.repo, 'set_delete_branch_on_merge')}>
              {repo.settingPending ? 'Waiting for a decision' : 'Ask to turn it on'}
            </Btn>
          </div>}
          {barNotice[`${repo.repo}|set_delete_branch_on_merge`] && (
            <p role="status" className="text-xs text-fg-muted">{barNotice[`${repo.repo}|set_delete_branch_on_merge`]!.text}</p>
          )}
        </section>
      )}
      {repo.deleteBranchOnMerge === true && <p className="text-xs text-fg-muted">GitHub deletes merged branches here on its own (“Automatically delete head branches” is on).</p>}

      {repo.keptCount > 0 && (
        <DisclosurePanel title="Kept, and why" trailing={<span className="text-2xs font-normal text-fg-faint">{repo.keptCount}</span>}>
          <ul className="flex flex-col gap-0.5 px-3 py-2">
            {repo.kept.map((k) => (
              <li key={k.key} className="text-2xs">
                <span className="text-fg-secondary">{k.key.replace(/^branch:/, '').replace(/^pr:/, '#')}</span> <span className="text-fg-muted">{k.reason}</span>
              </li>
            ))}
          </ul>
        </DisclosurePanel>
      )}
    </Card>
  )
}

/** A list item: a box to tick, or its name alone for whoever may only look. */
function PickOrName({ may, label, checked, onChange }: { may: boolean; label: string; checked: boolean; onChange: (on: boolean) => void }) {
  return may ? <Checkbox label={label} checked={checked} onChange={onChange} /> : <span className="text-xs text-fg-secondary wrap-anywhere">{label}</span>
}

function RestoreCard({ items, canRequest, busy, onRestore }: {
  items: CleanupView['restorable']
  canRequest: boolean
  busy: boolean
  onRestore: (itemIds: string[]) => Promise<boolean>
}) {
  const [chosen, setChosen] = useState<Set<string>>(new Set())
  const repos = [...new Set(items.filter((i) => chosen.has(i.id)).map((i) => i.repo))]
  return (
    <DisclosurePanel title="Restore a deleted branch" trailing={<span className="text-2xs font-normal text-fg-faint">{items.length}</span>}>
      <div className="flex flex-col gap-2 px-3 py-2">
        <HelpNote>Mushi Mushi recreates the branch at the commit it pointed at when Mushi Mushi deleted it. It never overwrites a branch that exists again under the same name.</HelpNote>
        <ul className="flex flex-col gap-1">
          {items.map((i) => (
            <li key={i.id}>
              <PickOrName
                may={canRequest}
                label={`${i.repo}: ${i.branch} at ${shortSha(i.deleted_sha)} (deleted ${formatRelative(i.created_at)})`}
                checked={chosen.has(i.id)}
                onChange={(on) => setChosen((s) => {
                  const next = new Set(s)
                  if (on) next.add(i.id)
                  else next.delete(i.id)
                  return next
                })}
              />
            </li>
          ))}
        </ul>
        {repos.length > 1 && <p className="text-xs text-warn">Restore branches of one repository at a time.</p>}
        {canRequest && <div>
          <Btn kind="send" size="sm" variant="ghost" disabled={busy || chosen.size === 0 || repos.length > 1} onClick={async () => { if (await onRestore([...chosen])) setChosen(new Set()) }}>
            Ask to restore {chosen.size} branch{chosen.size === 1 ? '' : 'es'}
          </Btn>
        </div>}
      </div>
    </DisclosurePanel>
  )
}

/** The rules of a clean-up, for the info mark (it was a five-line box above the list). @internal Exported for tests. */
export function howCleanupWorks(limits: CleanupView['limits']): string {
  return [
    'Mushi Mushi lists only branches and pull requests it opened itself, each with the reason and the commit it points at.',
    `Nothing changes until an owner or admin approves that exact list; the approval lasts ${limits.approvalMinutes} minutes and runs once.`,
    'An owner or admin asks, approves and runs their own list in one confirm.',
    'When it runs, Mushi Mushi checks every item again and refuses the default branch, protected branches, branches an open pull request uses, and anything that moved.',
    `At most ${limits.maxItems} items in one clean-up and ${limits.perHour} clean-ups an hour per app.`,
  ].join(' ')
}
