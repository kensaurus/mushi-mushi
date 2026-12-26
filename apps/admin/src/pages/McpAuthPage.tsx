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
 *      revocable from Editor agents → Account keys; project keys under Manage apps.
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
import { useAuth } from '../lib/auth'
import { EntryFoot, EntryPage, EntryWaiting } from '../components/entry/EntryPage'
import { Btn, Callout, SelectField } from '../components/ui'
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
import { Sign } from '../components/signal/Sign'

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
  'This link has no sign-in request in it. Start the connection again from your editor: use its MCP settings, or in Claude Code run "claude mcp login mushi".'

function mcpAuthStatusLine(state: PageState, errorMessage: string | null, next: string): string {
  switch (state) {
    case 'loading':
      return 'Loading the authorization request.'
    case 'approving':
      return 'Approving this connection.'
    case 'ready':
      if (errorMessage) return 'The connection was not approved. Next: try again.'
      return `An MCP client is waiting for your approval. Next: ${next}.`
    case 'redirecting':
      return 'Next: Return to your MCP client.'
    case 'complete':
      return 'Next: Return to your MCP client.'
    case 'denied':
      return 'The MCP client was not connected. Next: retry the login from your client if this was a mistake.'
    case 'error':
      return errorMessage ?? 'Something went wrong. Restart the connection from your MCP client.'
  }
}

function McpAuthStatus({ state, errorMessage = null, next = '' }: { state: PageState; errorMessage?: string | null; next?: string }) {
  return <p role="status" data-testid="mcp-auth-status">{mcpAuthStatusLine(state, errorMessage, next)}</p>
}

const SCOPE_DESCRIPTIONS: Record<string, string> = {
  'mcp:read': 'Read reports, inventory, docs, and triage data',
  'mcp:write': 'Start fixes, change report status, and run admin tools',
  'report:write': 'Submit bug reports on your behalf',
}

export function McpAuthPage() {
  const [params] = useSearchParams()
  const { session } = useAuth()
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
            ? 'This authorization request could not be found. It may have expired. Restart the connection from your MCP client.'
            : `${txnRes?.error?.message ?? 'Could not load the authorization request.'} Restart the connection from your MCP client.`,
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
        ? 'You need owner or admin access on that app to connect an MCP client to it.'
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

  if (state === 'loading') return <EntryWaiting framed text="Loading authorization request…" />

  if (state === 'redirecting') {
    return (
      <EntryPage framed mark="busy" title="Approved. Returning to your MCP client…" lead={<McpAuthStatus state={state} />}>
        <p className="text-sm text-fg-secondary">
          If nothing happens, switch back to your terminal or editor. The connection may already be complete.
        </p>
      </EntryPage>
    )
  }

  if (state === 'denied') {
    return (
      <EntryPage framed mark="no" title="Access denied" lead={<McpAuthStatus state={state} />}>
        {/* The line above already says it was not connected and how to retry (said once, 2026-12-06). */}
        <p className="text-sm text-fg-secondary">You can close this tab.</p>
      </EntryPage>
    )
  }

  if (state === 'complete') {
    return (
      <EntryPage framed mark="ok" title="Connection complete" lead={errorMessage}>
        <div className="text-sm font-semibold text-fg"><McpAuthStatus state={state} /></div>
      </EntryPage>
    )
  }

  if (state === 'error') {
    return (
      // Each message says what to do next.
      <EntryPage framed mark="no" title="Can't complete this connection" lead={<McpAuthStatus state={state} errorMessage={errorMessage} />} />
    )
  }

  const grantedScopes = mcpAuthGrantedScopes(
    txnInfo?.granted_key_scopes ?? ['mcp:read'],
    access,
    writeTicked,
  )
  const visible = plan?.visible ?? []
  const modes = plan?.modes ?? []
  const next = modes.length === 0 ? (projectsLoadFailed ? 'reload this page' : 'add an app') : approveBody ? 'Approve connection' : 'pick an app'
  const count = (n: number) => `${n} app${n === 1 ? '' : 's'}`

  return (
    <EntryPage
      framed
      width="wide"
      title="Connect an MCP client"
      lead={<McpAuthStatus state={state} errorMessage={errorMessage} next={next} />}
    >
      <div className="space-y-2 text-sm text-fg">
        <p>
          This app calls itself <strong className="font-semibold">{mcpAuthClientName(txnInfo?.client_name)}</strong>
          {txnInfo?.client_id_host ? (
            <> (from <code className="font-mono" data-testid="mcp-auth-client-host">{txnInfo.client_id_host}</code>)</>
          ) : null}{' '}
          and returns to <code className="wrap-anywhere font-mono" data-testid="mcp-auth-return-host">{txnInfo?.redirect_host}</code>. It
          wants to access your Mushi Mushi apps.
        </p>
        {session?.user?.email ? <p>Signed in as <strong className="wrap-anywhere font-semibold">{session.user.email}</strong></p> : null}
      </div>

      {mcpAuthReturnKind(txnInfo?.redirect_host) === 'unknown' ? (
        <Callout tone="warn">
          <p className="text-sm text-fg-secondary" data-testid="mcp-auth-unknown-return">
            <strong className="text-fg">Mushi Mushi does not know <span className="wrap-anywhere">{txnInfo?.redirect_host}</span>.</strong>{' '}
            Approve only if you started this sign-in yourself, in an app you trust.
          </p>
        </Callout>
      ) : null}

      <section className="space-y-2 border-t border-rule-subtle pt-4 text-sm">
        <h2 className="text-sm font-semibold text-fg">This connection will be able to</h2>
        <ul className="space-y-1.5">
          {grantedScopes.map((scope) => (
            <li key={scope} className="flex items-start gap-2 text-fg">
              <Sign char="✓" textless className="mt-1 text-ok" />
              <span>
                {SCOPE_DESCRIPTIONS[scope] ?? scope}
                <code className={`ml-1.5 rounded ${CHIP_TONE.neutral} px-1 py-0.5 font-mono text-xs`}>{scope}</code>
              </span>
            </li>
          ))}
        </ul>
        {txnInfo?.write_requested === true ? (
          <label className="flex cursor-pointer items-start gap-2 py-1 text-fg">
            <input
              type="checkbox"
              checked={allowWrite}
              onChange={(e) => setAllowWrite(e.target.checked)}
              className="mt-0.5 size-4 shrink-0 accent-brand"
              data-testid="mcp-auth-allow-write"
            />
            <span>
              Also allow changes: start fixes, change report status, run admin tools
              {txnInfo.read_only_url ? (
                <span className="block text-fg-secondary">This connection was set up to read only; leave this off unless you need it.</span>
              ) : null}
            </span>
          </label>
        ) : null}
        <p className="text-fg-secondary">
          {access === 'project' ? (
            <>Approving mints an API key for that app (label <code className="font-mono">mcp-oauth</code>) that you can revoke any time under Manage apps.</>
          ) : (
            <>Approving mints an account key (label <code className="font-mono">mcp-oauth-{access}</code>) that you can revoke any time from Editor agents → Account keys. In each app it can do only what your role there allows.</>
          )}
        </p>
      </section>

      {/* What the connection reaches */}
      {modes.length > 0 ? (
        <fieldset className="space-y-3 border-t border-rule-subtle pt-4 text-sm">
          <legend className="float-left mb-2 w-full font-semibold text-fg">Apps this connection can reach</legend>
          <div className="clear-both divide-y divide-rule-subtle">
            {modes.map((mode) => (
              <label key={mode} className="flex cursor-pointer items-start gap-3 py-2.5">
                <input
                  type="radio"
                  name="mcp-auth-access"
                  value={mode}
                  checked={access === mode}
                  onChange={() => setAccess(mode)}
                  className="mt-0.5 size-4 shrink-0 accent-brand"
                />
                <span>
                  <span className="block font-medium text-fg">
                    {mode === 'account' ? 'All my apps' : mode === 'selected' ? 'Only the apps I pick' : 'One app'}
                  </span>
                  <span className="block text-fg-secondary">
                    {mode === 'account'
                      ? `${count(visible.length)} now, and any app you join later.`
                      : mode === 'selected'
                        ? 'Pick apps below. Apps you join later are not included.'
                        : 'A key for a single app you own or administer.'}
                  </span>
                </span>
              </label>
            ))}
          </div>

          {access === 'account' && (
            <ul className="flex flex-wrap gap-1.5" aria-label="Apps included">
              {visible.map((p) => (
                <li key={p.id} className={`rounded ${CHIP_TONE.neutral} px-2 py-0.5 text-sm`}>
                  {p.name}
                  {p.role ? <span className="ml-1 text-fg-secondary">· {p.role}</span> : null}
                </li>
              ))}
            </ul>
          )}

          {access === 'selected' && (
            <div className="max-h-60 overflow-y-auto border-y border-rule-subtle py-1">
              {visible.map((p) => (
                <label key={p.id} className="flex cursor-pointer items-center gap-2 py-1.5 text-fg">
                  <input
                    type="checkbox"
                    checked={selectedIds.includes(p.id)}
                    onChange={() => toggleSelected(p.id)}
                    className="size-4 shrink-0 accent-brand"
                  />
                  <span className="min-w-0 flex-1 truncate">{p.name}</span>
                  {p.role ? <span className="text-fg-secondary">{p.role}</span> : null}
                </label>
              ))}
            </div>
          )}

          {access === 'project' && (
            <SelectField
              id="mcp-auth-project"
              aria-label="App to connect"
              value={selectedProject}
              onChange={(e) => setSelectedProject(e.target.value)}
            >
              <option value="" disabled>
                Choose an app…
              </option>
              {(plan?.connectable ?? []).map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </SelectField>
          )}
        </fieldset>
      ) : (
        <Callout tone="danger">
          <p className="text-sm text-fg">
            {projectsLoadFailed
              ? 'Could not load your apps. Check your connection, reload this page, and pick an app. The request stays open for 10 minutes.'
              : 'No apps yet. Add your first app in the console, then retry the connection from your MCP client.'}
          </p>
        </Callout>
      )}

      {errorMessage ? (
        <Callout tone="danger" role="alert">
          <p className="text-sm font-medium text-fg">Couldn't approve connection</p>
          <p className="mt-1 text-sm text-fg-secondary">{errorMessage}</p>
        </Callout>
      ) : null}

      <EntryFoot afterText fill={false} row>
        <Btn kind="save" glyph="link"
          onClick={handleApprove}
          disabled={!approveBody || state === 'approving'}
          loading={state === 'approving'}
        >
          {state === 'approving' ? 'Connecting…' : 'Approve connection'}
        </Btn>
        <Btn kind="destructive" glyph="stop" variant="ghost" onClick={handleDeny} disabled={state === 'approving'}>
          Deny
        </Btn>
      </EntryFoot>
      <p className="text-sm text-fg-secondary">
        Only approve if you just started an MCP login from your own terminal or editor (for example{' '}
        <code className="font-mono">claude mcp login mushi</code>). Never approve a request you didn't initiate.
      </p>
    </EntryPage>
  )
}
