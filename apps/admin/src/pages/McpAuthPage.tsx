/**
 * FILE: apps/admin/src/pages/McpAuthPage.tsx
 * PURPOSE: OAuth consent page for MCP client login (`claude mcp login mushi`,
 *          Cursor, VS Code — any client speaking the MCP auth spec).
 *
 * OVERVIEW:
 *   Route: /mcp-auth?txn=<uuid>
 *   The hosted MCP's /oauth/authorize endpoint validates the client's request,
 *   records a pending transaction, and 302s the user's browser here.
 *
 * FLOW:
 *   1. Page loads the transaction (GET /v1/mcp-oauth/request?txn=…) — shows
 *      the client name and what access it asked for.
 *   2. User picks what the connection reaches (ADR 0026) and clicks Approve.
 *      The form starts on one project, the app open in the console, read
 *      only (mcpAuthConsentDefaults); with no current app nothing is picked.
 *        - All my projects  → an account key (label 'mcp-oauth-account');
 *        - Only these       → an account key limited to the ticked projects
 *                             (label 'mcp-oauth-selected');
 *        - One project      → a project key (label 'mcp-oauth'; owner/admin
 *                             projects only get past the server gate).
 *      Account keys act with the user's own role in each project and are
 *      revocable from MCP → Account keys; project keys from the Keys page.
 *   3. POST /v1/mcp-oauth/approve mints the key and returns the client's
 *      redirect URL with the authorization code.
 *   4. The browser navigates to that redirect — usually the MCP client's
 *      localhost callback — and the terminal/IDE finishes the login itself.
 *
 * DEPENDENCIES:
 *   - apiFetch (lib/supabase)
 *   - UI primitives (components/ui)
 *   - PagePosture + PageStatus — one status line and next step per auth state
 *   - Sibling page: CliAuthPage.tsx (RFC 8628 device flow for `mushi login`)
 */

import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { apiFetch } from '../lib/supabase'
import { getActiveProjectIdSnapshot } from '../lib/activeProject'
import { Btn, Callout, ErrorAlert } from '../components/ui'
import { PagePosture, POSTURE_PRIORITY } from '../components/PagePosture'
import { PageStatus, type PageStatusTone } from '../components/ui/page-status'
import { CHIP_TONE } from '../lib/chipTone'
import {
  mcpAuthAccessPlan,
  mcpAuthApproveBody,
  mcpAuthConsentDefaults,
  mcpAuthGrantedScopes,
  mcpAuthHandledMessage,
  type McpAuthAccess,
  type McpAuthAccessPlan,
  type McpAuthProjectRow,
} from '../lib/mcpAuthProjects'
import { mcpAuthClientName, mcpAuthReturnKind } from '../lib/mcpAuthReturn'
import { HelpNote } from '../components/ui/HelpNote'

type TxnInfo = {
  status: 'pending' | 'approved' | 'denied' | 'expired'
  /** Approved and the client collected its token (absent on older servers). */
  token_delivered?: boolean
  client_name: string
  /** CIMD clients (ADR 0097): the host serving the client's metadata document, which vouches for its name. */
  client_id_host?: string | null
  granted_key_scopes: string[]
  /** The client asked for write (mcp:write). Absent on older servers. */
  write_requested?: boolean
  /** The sign-in came from a read-only URL (?features=chat). Absent on older servers. */
  read_only_url?: boolean
  /** Where the sign-in goes back to: a host, or scheme://host for an app link. */
  redirect_host: string
}

// Defense-in-depth mirror of the server's isAllowedRedirectUri denylist —
// custom schemes (cursor://, vscode://) are legitimate MCP callbacks, so only
// the actively dangerous schemes are blocked here.
const DANGEROUS_REDIRECT_SCHEME = /^\s*(javascript|data|file|blob|vbscript):/i

function assignRedirect(url: string): boolean {
  if (DANGEROUS_REDIRECT_SCHEME.test(url)) return false
  window.location.assign(url)
  return true
}

type PageState = 'loading' | 'ready' | 'approving' | 'redirecting' | 'denied' | 'complete' | 'error'

/** Status sentence for the consent page. Copy only — it does not change the approve, deny, or error screens. */
/** @internal Exported for tests. The page opened without the request its sign-in link carries. */
export const MCP_AUTH_NO_REQUEST =
  'This link has no sign-in request in it. Start the connection again from your editor: use its MCP settings, or in Claude Code run `claude mcp login mushi`.'

function mcpAuthStatusLine(state: PageState, errorMessage: string | null, needsChoice = false): { tone: PageStatusTone; sentence: string } {
  switch (state) {
    case 'loading':
      return { tone: 'info', sentence: 'Loading the authorization request.' }
    case 'approving':
      return { tone: 'info', sentence: 'Approving this connection.' }
    case 'ready':
      if (errorMessage) return { tone: 'danger', sentence: 'The connection was not approved. Next: try again.' }
      return needsChoice
        ? { tone: 'info', sentence: 'An MCP client is waiting for your approval. Next: pick an app.' }
        : { tone: 'info', sentence: 'An MCP client is waiting for your approval. Next: Approve access.' }
    case 'redirecting':
      return { tone: 'ok', sentence: 'Approved. Next: Return to your MCP client.' }
    case 'complete':
      return { tone: 'ok', sentence: 'This connection is already complete. Next: Return to your MCP client.' }
    case 'denied':
      return { tone: 'warn', sentence: 'The MCP client was not connected. Next: retry the login from your client if this was a mistake.' }
    case 'error':
      return { tone: 'danger', sentence: 'This connection could not be completed. Next: restart it from your MCP client.' }
  }
}

function McpAuthStatus({ state, errorMessage, needsChoice }: { state: PageState; errorMessage: string | null; needsChoice?: boolean }) {
  const line = mcpAuthStatusLine(state, errorMessage, needsChoice)
  return (
    <PagePosture
      className="w-full max-w-lg text-left"
      slots={[{
        id: 'mcp-auth-status',
        priority: POSTURE_PRIORITY.status,
        children: (
          <PageStatus
            ariaLabel="MCP authorization status"
            tone={line.tone}
            sentence={line.sentence}
            data-testid="mcp-auth-status"
          />
        ),
      }]}
    />
  )
}

function PlugIcon() {
  return (
    <svg className="h-8 w-8 text-brand" fill="none" stroke="currentColor" strokeWidth={1.5} viewBox="0 0 24 24" aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" d="M13.19 8.688a4.5 4.5 0 011.242 7.244l-4.5 4.5a4.5 4.5 0 01-6.364-6.364l1.757-1.757m13.35-.622l1.757-1.757a4.5 4.5 0 00-6.364-6.364l-4.5 4.5a4.5 4.5 0 001.242 7.244" />
    </svg>
  )
}

function XCircleIcon() {
  return (
    <svg className="h-12 w-12 text-danger" fill="none" stroke="currentColor" strokeWidth={1.5} viewBox="0 0 24 24" aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" d="M9.75 9.75l4.5 4.5m0-4.5l-4.5 4.5M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
    </svg>
  )
}

const SCOPE_DESCRIPTIONS: Record<string, string> = {
  'mcp:read': 'Read reports, inventory, docs, and triage data',
  'mcp:write': 'Start fixes, change report status, and run admin tools',
  'report:write': 'Submit bug reports on your behalf',
}

export function McpAuthPage() {
  const [params] = useSearchParams()
  const txn = (params.get('txn') ?? '').trim()

  const [state, setState] = useState<PageState>('loading')
  const [txnInfo, setTxnInfo] = useState<TxnInfo | null>(null)
  const [plan, setPlan] = useState<McpAuthAccessPlan | null>(null)
  const [projectsLoadFailed, setProjectsLoadFailed] = useState(false)
  const [access, setAccess] = useState<McpAuthAccess>('project')
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const [selectedProject, setSelectedProject] = useState('')
  // G18: read only until the person ticks write.
  const [allowWrite, setAllowWrite] = useState(false)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)

  useEffect(() => {
    if (!txn) {
      setState('error')
      // Plain words, no internal name (Screens check r8, run b8b5a817, /mcp-auth: "The error exposes a
      // technical transaction ID"; "only gives a concrete example for Claude").
      setErrorMessage(MCP_AUTH_NO_REQUEST)
      return
    }
    let cancelled = false
    void (async () => {
      const [txnRes, projRes] = await Promise.all([
        apiFetch<TxnInfo>(`/v1/mcp-oauth/request?txn=${encodeURIComponent(txn)}`, { cache: 'no-store' }).catch(() => null),
        // Every team, not just the active one: an account key reaches all of
        // them, so the page must show (and let the user pick from) all of them.
        apiFetch<{ projects: McpAuthProjectRow[] }>('/v1/admin/projects', { scope: 'none' }).catch(() => null),
      ])
      if (cancelled) return
      if (!txnRes?.ok || !txnRes.data) {
        setState('error')
        setErrorMessage(
          txnRes?.error?.code === 'NOT_FOUND'
            ? 'This authorization request could not be found — it may have expired. Restart the connection from your MCP client.'
            : (txnRes?.error?.message ?? 'Could not load the authorization request.'),
        )
        return
      }
      if (txnRes.data.status !== 'pending') {
        const handled = mcpAuthHandledMessage(txnRes.data.status, txnRes.data.token_delivered)
        setState(handled.kind)
        setErrorMessage(handled.message)
        return
      }
      setTxnInfo(txnRes.data)
      const accessPlan = mcpAuthAccessPlan(projRes)
      setProjectsLoadFailed(!projRes?.ok)
      setPlan(accessPlan)
      // The app open in the console (header switcher); never the list's first.
      const defaults = mcpAuthConsentDefaults(accessPlan, getActiveProjectIdSnapshot())
      if (defaults.access) setAccess(defaults.access)
      setSelectedProject(defaults.projectId)
      setSelectedIds(defaults.selectedIds)
      setAllowWrite(defaults.allowWrite)
      setState('ready')
    })()
    return () => {
      cancelled = true
    }
  }, [txn])

  // G18: always say whether write was ticked. The server grants write only on
  // allow_write true, so an approval that leaves it out is read only.
  const writeTicked = txnInfo?.write_requested === true && allowWrite
  const approveBody = mcpAuthApproveBody(txn, access, { projectId: selectedProject, selectedIds, allowWrite: writeTicked })

  function toggleSelected(id: string) {
    setSelectedIds((ids) => (ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]))
  }

  async function handleApprove() {
    if (!approveBody) return
    setState('approving')
    setErrorMessage(null)
    const res = await apiFetch<{ redirect_to: string }>('/v1/mcp-oauth/approve', {
      method: 'POST',
      body: JSON.stringify(approveBody),
    })
    if (res.ok && res.data?.redirect_to) {
      if (assignRedirect(res.data.redirect_to)) {
        setState('redirecting')
        return
      }
    }
    setState('ready')
    setErrorMessage(
      res.error?.code === 'FORBIDDEN'
        ? 'You need owner or admin access on that project to connect an MCP client to it.'
        : (res.error?.message ?? 'Something went wrong — please try again.'),
    )
  }

  async function handleDeny() {
    const res = await apiFetch<{ redirect_to: string }>('/v1/mcp-oauth/deny', {
      method: 'POST',
      body: JSON.stringify({ txn }),
    }).catch(() => null)
    // Best-effort: send the client its access_denied callback so the terminal
    // stops waiting; the page shows the denied state regardless.
    if (res?.ok && res.data?.redirect_to && assignRedirect(res.data.redirect_to)) {
      return
    }
    setState('denied')
  }

  if (state === 'loading') {
    return (
      <div className="flex min-h-[60vh] flex-col items-center justify-center gap-4 px-4 text-center">
        <McpAuthStatus state={state} errorMessage={errorMessage} />
        <span
          className="h-10 w-10 animate-spin rounded-full border-4 border-brand/25 border-t-brand motion-reduce:animate-none"
          role="status"
          aria-label="Loading authorization request"
        />
        <p className="text-sm text-fg-muted">Loading authorization request…</p>
      </div>
    )
  }

  if (state === 'redirecting') {
    return (
      <div className="flex min-h-[60vh] flex-col items-center justify-center gap-4 px-4 text-center">
        <McpAuthStatus state={state} errorMessage={errorMessage} />
        <span
          className="h-10 w-10 animate-spin rounded-full border-4 border-brand/25 border-t-brand motion-reduce:animate-none"
          role="status"
          aria-label="Returning to your MCP client"
        />
        <h1 className="text-xl font-semibold text-fg">Approved — returning to your MCP client…</h1>
        <p className="max-w-sm text-sm text-fg-muted">
          If nothing happens, switch back to your terminal or editor — the connection may already be complete.
        </p>
      </div>
    )
  }

  if (state === 'denied') {
    return (
      <div className="flex min-h-[60vh] flex-col items-center justify-center gap-4 px-4 text-center">
        <McpAuthStatus state={state} errorMessage={errorMessage} />
        <XCircleIcon />
        <h1 className="text-xl font-semibold text-fg">Access denied</h1>
        <p className="max-w-sm text-sm text-fg-muted">
          {/* The status line above already says it was not connected and how to retry (said once, 2026-12-06). */}
          You can close this tab.
        </p>
      </div>
    )
  }

  if (state === 'complete') {
    return (
      <div className="flex min-h-[60vh] flex-col items-center justify-center gap-4 px-4 text-center">
        <McpAuthStatus state={state} errorMessage={errorMessage} />
        <PlugIcon />
        <h1 className="text-xl font-semibold text-fg">Connection complete</h1>
        <p className="max-w-sm text-sm text-fg-muted">{errorMessage}</p>
      </div>
    )
  }

  if (state === 'error') {
    return (
      <div className="flex min-h-[60vh] flex-col items-center justify-center gap-4 px-4 text-center">
        <McpAuthStatus state={state} errorMessage={errorMessage} />
        <XCircleIcon />
        <h1 className="text-xl font-semibold text-fg">Can't complete this connection</h1>
        <div className="w-full max-w-md text-left">
          <ErrorAlert title="Connection failed" message={errorMessage ?? 'Something went wrong.'} />
        </div>
      </div>
    )
  }

  const grantedScopes = mcpAuthGrantedScopes(
    txnInfo?.granted_key_scopes ?? ['mcp:read'],
    access,
    writeTicked,
  )
  const visible = plan?.visible ?? []
  const modes = plan?.modes ?? []
  const keyNote =
    access === 'project'
      ? (<>Approving mints a project API key (label <code className="font-mono">mcp-oauth</code>) that you can revoke any time from the project's Keys page.</>)
      : (<>Approving mints an account key (label <code className="font-mono">mcp-oauth-{access}</code>) that you can revoke any time from MCP → Account keys. In each project it can do only what your role there allows.</>)

  return (
    <div className="flex min-h-[60vh] flex-col items-center justify-center gap-6 px-4 py-10">
      <McpAuthStatus state={state} errorMessage={errorMessage} needsChoice={modes.length > 0 && !approveBody} />
      <div className="w-full max-w-lg">
        {/* Header */}
        <div className="mb-6 flex flex-col items-center gap-3 text-center">
          <PlugIcon />
          <h1 className="text-xl font-semibold text-fg">Connect an MCP client</h1>
          <p className="text-sm text-fg-muted">
            This app calls itself <strong className="text-fg">{mcpAuthClientName(txnInfo?.client_name)}</strong>
            {txnInfo?.client_id_host ? (
              <> (from <code className="font-mono" data-testid="mcp-auth-client-host">{txnInfo.client_id_host}</code>)</>
            ) : null}{' '}
            and returns to <code className="break-all font-mono text-fg" data-testid="mcp-auth-return-host">{txnInfo?.redirect_host}</code>. It
            wants to access your Mushi Mushi projects.
          </p>
        </div>

        {mcpAuthReturnKind(txnInfo?.redirect_host) === 'unknown' ? (
          <Callout tone="warn" className="mb-4">
            <p className="text-sm text-fg-muted" data-testid="mcp-auth-unknown-return">
              <strong className="text-fg">Mushi Mushi does not know <span className="break-all">{txnInfo?.redirect_host}</span>.</strong>{' '}
              Approve only if you started this sign-in yourself, in an app you trust.
            </p>
          </Callout>
        ) : null}

        {/* Access summary */}
        <div className="mb-4 rounded-xl border border-edge-subtle bg-surface-raised px-5 py-4">
          <p className="mb-2 text-xs font-semibold text-fg-secondary">
            This connection will be able to
          </p>
          <ul className="space-y-1.5">
            {grantedScopes.map((scope) => (
              <li key={scope} className="flex items-start gap-2 text-sm text-fg">
                <span className="mt-0.5 text-ok" aria-hidden="true">✓</span>
                <span>
                  {SCOPE_DESCRIPTIONS[scope] ?? scope}
                  <code className={`ml-1.5 rounded ${CHIP_TONE.neutral} px-1 py-0.5 font-mono text-2xs`}>{scope}</code>
                </span>
              </li>
            ))}
          </ul>
          {txnInfo?.write_requested === true ? (
            <label className="mt-3 flex cursor-pointer items-start gap-2 text-sm text-fg">
              <input
                type="checkbox"
                checked={allowWrite}
                onChange={(e) => setAllowWrite(e.target.checked)}
                className="mt-0.5 accent-brand"
                data-testid="mcp-auth-allow-write"
              />
              <span>
                Also allow changes: start fixes, change report status, run admin tools
                {txnInfo.read_only_url ? (
                  <span className="block text-2xs text-fg-muted">This connection was set up to read only; leave this off unless you need it.</span>
                ) : null}
              </span>
            </label>
          ) : null}
          <p className="mt-3 text-xs text-fg-muted">
            {keyNote}
          </p>
        </div>

        {/* What the connection reaches */}
        {modes.length > 0 ? (
          <fieldset className="mb-4">
            <legend className="mb-2 block text-xs font-medium text-fg-muted">Projects this connection can reach</legend>
            <div className="space-y-2">
              {modes.map((mode) => (
                <label
                  key={mode}
                  className={`flex cursor-pointer items-start gap-3 rounded-lg border px-4 py-3 text-sm ${
                    access === mode ? 'border-brand bg-brand/5' : 'border-edge-subtle bg-surface'
                  }`}
                >
                  <input
                    type="radio"
                    name="mcp-auth-access"
                    value={mode}
                    checked={access === mode}
                    onChange={() => setAccess(mode)}
                    className="mt-0.5 accent-brand"
                  />
                  <span>
                    <span className="block font-medium text-fg">
                      {mode === 'account' ? 'All my projects' : mode === 'selected' ? 'Only the projects I pick' : 'One project'}
                    </span>
                    <span className="block text-2xs text-fg-muted">
                      {mode === 'account'
                        ? `${visible.length} project${visible.length === 1 ? '' : 's'} now, and any project you join later.`
                        : mode === 'selected'
                          ? 'Pick projects below. Projects you join later are not included.'
                          : 'A key for a single project you own or administer.'}
                    </span>
                  </span>
                </label>
              ))}
            </div>

            {access === 'account' && (
              <ul className="mt-3 flex flex-wrap gap-1.5" aria-label="Projects included">
                {visible.map((p) => (
                  <li key={p.id} className={`rounded ${CHIP_TONE.neutral} px-2 py-0.5 text-2xs`}>
                    {p.name}
                    {p.role ? <span className="ml-1 text-fg-faint">· {p.role}</span> : null}
                  </li>
                ))}
              </ul>
            )}

            {access === 'selected' && (
              <div className="mt-3 max-h-60 space-y-1 overflow-y-auto rounded-lg border border-edge-subtle bg-surface px-3 py-2">
                {visible.map((p) => (
                  <label key={p.id} className="flex cursor-pointer items-center gap-2 py-1 text-sm text-fg">
                    <input
                      type="checkbox"
                      checked={selectedIds.includes(p.id)}
                      onChange={() => toggleSelected(p.id)}
                      className="accent-brand"
                    />
                    <span className="min-w-0 flex-1 truncate">{p.name}</span>
                    {p.role ? <span className="text-2xs text-fg-faint">{p.role}</span> : null}
                  </label>
                ))}
              </div>
            )}

            {access === 'project' && (
              <select
                id="mcp-auth-project"
                aria-label="Project to connect"
                value={selectedProject}
                onChange={(e) => setSelectedProject(e.target.value)}
                className="mt-3 w-full rounded-lg border border-edge-subtle bg-surface px-3 py-2 text-sm text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
              >
                <option value="" disabled>
                  Choose an app…
                </option>
                {(plan?.connectable ?? []).map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            )}
          </fieldset>
        ) : projectsLoadFailed ? (
          <p className={`mb-4 rounded-lg px-4 py-3 text-sm ${CHIP_TONE.danger}`}>
            Could not load your apps. Check your connection, reload this page, and pick an app. The
            request stays open for 10 minutes.
          </p>
        ) : (
          <p className={`mb-4 rounded-lg px-4 py-3 text-sm ${CHIP_TONE.danger}`}>
            No apps yet. Add your first app in the console, then retry the connection from your MCP client.
          </p>
        )}

        {/* Error */}
        {errorMessage && (
          <div className="mb-4">
            <ErrorAlert title="Couldn't approve connection" message={errorMessage} />
          </div>
        )}

        {/* Actions */}
        <div className="flex flex-col gap-2 sm:flex-row sm:justify-end">
          <Btn kind="destructive" glyph="stop" variant="ghost" onClick={handleDeny} disabled={state === 'approving'}>
            Deny
          </Btn>
          <Btn kind="save" glyph="link"
            onClick={handleApprove}
            disabled={!approveBody || state === 'approving'}
            loading={state === 'approving'}
          >
            {state === 'approving' ? 'Connecting…' : 'Approve connection'}
          </Btn>
        </div>

        {/* Security note */}
        <HelpNote className="mt-4">
          Only approve if you just started an MCP login from your own terminal or editor
          (e.g. <code className="font-mono">claude mcp login mushi</code>).
          Never approve a request you didn't initiate.
        </HelpNote>
      </div>
    </div>
  )
}
