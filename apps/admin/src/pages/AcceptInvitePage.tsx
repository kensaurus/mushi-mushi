import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Navigate, useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { apiFetch } from '../lib/supabase'
import { setActiveOrgIdSnapshot } from '../lib/activeOrg'
import { useAuth } from '../lib/auth'
import { EntryFacts, EntryFoot, EntryPage, EntryWaiting } from '../components/entry/EntryPage'
import { Btn, Callout, RelativeTime } from '../components/ui'
import { loginPathForLocation } from '../lib/authRedirect'
import { humanizeApiError } from '../lib/humanizeApiError'
import { orgRoleDefinition } from '../lib/orgRoleGuide'

type PreviewStatus = 'pending' | 'accepted' | 'revoked' | 'expired'

interface PreviewResponse {
  status: PreviewStatus
  invitation: {
    id: string
    email: string
    role: 'admin' | 'member' | 'viewer'
    note: string | null
    expires_at: string
    created_at: string
  }
  organization: { id: string; name: string; slug: string } | null
  inviter: { email: string | null; name: string | null }
}

/** "an admin", "a member": the sentence names the role it grants. */
const ROLE_ARTICLE: Record<string, string> = { owner: 'an', admin: 'an', member: 'a', viewer: 'a' }

/** A name or an address the person should check. */
function Strong({ children }: { children: ReactNode }) {
  return <strong className="font-semibold text-fg wrap-anywhere">{children}</strong>
}

export function AcceptInvitePage() {
  const { session, loading: sessionLoading, signOut } = useAuth()
  const [params] = useSearchParams()
  const location = useLocation()
  const navigate = useNavigate()
  const token = params.get('token') ?? ''
  const loginTo = useMemo(() => loginPathForLocation(location), [location])

  const [preview, setPreview] = useState<PreviewResponse | null>(null)
  const [previewError, setPreviewError] = useState<'missing' | 'unchecked' | null>(null)
  const [round, setRound] = useState(0)
  const [previewLoading, setPreviewLoading] = useState(true)
  const [checking, setChecking] = useState(false)
  const [accepting, setAccepting] = useState(false)
  const [acceptError, setAcceptError] = useState<{ code: string; message: string } | null>(null)
  const [acceptDone, setAcceptDone] = useState(false)

  // Resolve the token into preview metadata (org, role, inviter, status)
  // BEFORE asking the user to accept. This is the single biggest change
  // vs the old blind-POST flow: invitees now see "Join Acme as Member,
  // invited by alice@example.com" with the personal note inline, instead
  // of clicking a link and getting silently dropped into a workspace
  // they can't even name. Preview is unauthenticated — the token is the
  // bearer — so we don't gate it on `session`.
  useEffect(() => {
    if (!token) {
      setPreviewLoading(false)
      return
    }
    let cancelled = false
    setChecking(true)
    void apiFetch<PreviewResponse>(`/v1/invitations/preview?token=${encodeURIComponent(token)}`, {
      method: 'GET',
      cache: 'no-store',
    }).then((res) => {
      if (cancelled) return
      if (!res.ok || !res.data) {
        // Only the server's own answer means it is not there; anything else says nothing about it.
        setPreviewError(res.error?.code === 'NOT_FOUND' || res.error?.code === 'BAD_REQUEST' ? 'missing' : 'unchecked')
      } else {
        setPreviewError(null)
        setPreview(res.data)
      }
      setPreviewLoading(false)
      setChecking(false)
    })
    return () => {
      cancelled = true
    }
  }, [token, round])

  async function acceptInvite() {
    if (!token) return
    setAccepting(true)
    setAcceptError(null)
    const res = await apiFetch<{ organizationId: string }>('/v1/invitations/accept', {
      method: 'POST',
      body: JSON.stringify({ token }),
      cache: 'no-store',
    })
    setAccepting(false)
    // One code for expired, cancelled and already accepted: a fresh look says which of them it is.
    if (res.error?.code === 'EXPIRED_OR_REVOKED') setRound((n) => n + 1)
    if (!res.ok || !res.data?.organizationId) {
      setAcceptError({
        code: res.error?.code ?? 'INVITE_ACCEPT_FAILED',
        message: res.error?.message ?? 'Invitation could not be accepted.',
      })
      return
    }
    setActiveOrgIdSnapshot(res.data.organizationId)
    setAcceptDone(true)
    setTimeout(() => navigate('/dashboard', { replace: true }), 900)
  }

  // Signed in as someone else: sign out and come straight back here from sign-in.
  async function switchAccount() {
    if (!(await signOut())) return
    navigate(loginTo, { state: { from: location } })
  }

  if (!token) return <Navigate to="/dashboard" replace />
  if (sessionLoading || previewLoading) return <EntryWaiting text="Checking your invitation…" />

  const toConsole = <Btn kind="open" to="/dashboard" variant="ghost">Go to the console</Btn>

  // Hard-error states reachable before sign-in. Showing these without
  // forcing a login first means an invitee who clicks a stale link
  // doesn't waste their time logging in only to be told the invite
  // expired. Auth is only required to ACCEPT, not to LOOK.
  if (!preview && previewError !== 'missing') {
    return (
      <EntryPage
        announce="alert"
        title="We could not check this invitation"
        lead="Mushi Mushi did not answer. Your link may be fine: check your connection and try again."
        actions={
          <Btn kind="bring" glyph="refresh" variant="primary" type="button" loading={checking} onClick={() => setRound((n) => n + 1)}>
            Try again
          </Btn>
        }
      />
    )
  }

  if (!preview) {
    return (
      <EntryPage
        announce="alert"
        title="Invitation not found"
        lead="Check that you opened the whole link, or ask the person who sent it for a new one."
        actions={toConsole}
      />
    )
  }

  if (preview.status === 'expired' || preview.status === 'revoked') {
    const expired = preview.status === 'expired'
    return (
      <EntryPage
        announce="alert"
        title={expired ? 'This invitation has expired' : 'This invitation was cancelled'}
        lead={
          <>
            {expired ? 'Invitations are valid for 7 days. Ask ' : 'The team admin cancelled this invite. Ask '}
            <Strong>{preview.inviter.email ?? 'the team admin'}</Strong>
            {' to send a fresh one.'}
          </>
        }
        actions={toConsole}
      />
    )
  }

  if (preview.status === 'accepted') {
    return (
      <EntryPage
        title="You've already joined"
        lead={<>This invitation was already accepted. Open {preview.organization ? <Strong>{preview.organization.name}</Strong> : 'the team'} to pick up where you left off.</>}
        actions={<Btn kind="open" to="/dashboard" variant="primary">Go to the console</Btn>}
      />
    )
  }

  const inviterLabel = preview.inviter.name ?? preview.inviter.email ?? 'A teammate'
  const teamName = preview.organization?.name ?? 'this team'

  // Auth gate happens AFTER status checks: an invitee who clicked a
  // stale link should learn it's stale without being forced through a
  // login they don't actually need.
  if (!session) {
    return (
      <EntryPage
        title={<>{inviterLabel} invited you to {teamName}</>}
        lead={<>Sign in as <Strong>{preview.invitation.email}</Strong> to join. You see the invitation again before you accept it.</>}
        actions={
          <Btn kind="open" type="button" variant="primary" onClick={() => navigate(loginTo, { state: { from: location } })}>
            Sign in to accept
          </Btn>
        }
      />
    )
  }

  // Normal preview-then-accept path. Surface every datum the email
  // promised — org, role, inviter, expiry, optional note — so accepting
  // is an informed click rather than a leap of faith. The note in
  // particular is what the inviter typed in the Members form; rendering
  // it as a quoted block (not a paragraph) signals "this is from a
  // human, not the system".
  // Plain words, never the raw RPC error text (e.g. "invitation_email_mismatch").
  const acceptErrorView = acceptError ? humanizeApiError(acceptError.message, acceptError.code) : null
  const { role, note } = preview.invitation

  return (
    <EntryPage
      title={<>Join {teamName}</>}
      lead={
        <>
          <Strong>{inviterLabel}</Strong>
          {preview.inviter.email && preview.inviter.name ? <> ({preview.inviter.email})</> : null} invited you to join{' '}
          <Strong>{teamName}</Strong> as {ROLE_ARTICLE[role] ?? 'a'} {role}.
        </>
      }
    >
      {note && (
        <figure className="border-l-2 border-edge pl-3">
          <blockquote className="text-sm text-fg wrap-anywhere">&ldquo;{note}&rdquo;</blockquote>
          <figcaption className="mt-0.5 text-xs text-fg-secondary">{inviterLabel}</figcaption>
        </figure>
      )}

      <EntryFacts
        items={[
          { label: `As ${ROLE_ARTICLE[role] ?? 'a'} ${role}`, value: orgRoleDefinition(role).invited },
          { label: 'Sent to', value: preview.invitation.email },
          { label: 'Expires', value: <RelativeTime value={preview.invitation.expires_at} /> },
        ]}
      />

      {acceptDone ? (
        <Callout tone="ok" role="status">
          <p className="text-sm text-fg">You're in. Opening {preview.organization?.name ?? 'the team'}…</p>
        </Callout>
      ) : (
        <>
          {acceptError && (
            <Callout tone="warn" role="alert">
              <p className="text-sm font-medium text-fg">{acceptErrorView?.title}</p>
              {acceptError.code === 'EMAIL_MISMATCH' ? (
                <>
                  <p className="mt-1 text-sm text-fg-secondary">
                    You're signed in as <Strong>{session.user.email}</Strong> but this invite is for{' '}
                    <Strong>{preview.invitation.email}</Strong>.
                  </p>
                  <Btn kind="open" type="button" size="sm" variant="ghost" className="mt-2" onClick={() => void switchAccount()}>
                    Switch account
                  </Btn>
                </>
              ) : (
                <p className="mt-1 text-sm text-fg-secondary">{acceptErrorView?.hint}</p>
              )}
            </Callout>
          )}
          <EntryFoot>
            <div className="flex flex-col gap-4 max-sm:gap-1">
              <Btn kind="save" type="button" variant="primary" onClick={acceptInvite} disabled={accepting} loading={accepting} className="w-full">
                Accept invitation
              </Btn>
              <div className="flex flex-wrap items-center justify-between gap-x-4 text-sm text-fg-secondary">
                <p className="min-w-0 wrap-anywhere">Signed in as {session.user.email}</p>
                <Btn kind="open" to="/dashboard" variant="link" size="sm">Decide later</Btn>
              </div>
            </div>
          </EntryFoot>
        </>
      )}
    </EntryPage>
  )
}
