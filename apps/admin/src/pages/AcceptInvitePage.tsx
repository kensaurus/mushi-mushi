import { useEffect, useMemo, useState } from 'react'
import { Link, Navigate, useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { apiFetch } from '../lib/supabase'
import { setActiveOrgIdSnapshot } from '../lib/activeOrg'
import { useAuth } from '../lib/auth'
import { Badge, Btn, Card, DetailRows, Loading, RelativeTime } from '../components/ui'
import { ContainedBlock, InlineProof, SignalChip } from '../components/report-detail/ReportSurface'
import { loginPathForLocation } from '../lib/authRedirect'
import { CHIP_TONE } from '../lib/chipTone'
import { humanizeApiError } from '../lib/humanizeApiError'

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

const ROLE_TONE: Record<PreviewResponse['invitation']['role'], string> = {
  admin: CHIP_TONE.brand,
  member: CHIP_TONE.ok,
  viewer: 'bg-surface-overlay text-fg-muted',
}

/** "an admin", "a member": the sentence names the role it grants. */
const ROLE_ARTICLE: Record<string, string> = { owner: 'an', admin: 'an', member: 'a', viewer: 'a' }

const ROLE_DESCRIPTION: Record<PreviewResponse['invitation']['role'], string> = {
  admin: 'Full access to manage projects, settings, and teammates.',
  member: 'Can read every project and triage reports across the org.',
  viewer: 'Read-only access — can review reports but not modify them.',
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
  if (sessionLoading || previewLoading) return <Loading text="Checking invite…" />

  // Hard-error states reachable before sign-in. Showing these without
  // forcing a login first means an invitee who clicks a stale link
  // doesn't waste their time logging in only to be told the invite
  // expired. Auth is only required to ACCEPT, not to LOOK.
  if (!preview && previewError !== 'missing') {
    return (
      <main className="grid min-h-screen place-items-center bg-surface p-6">
        <Card className="max-w-md p-6 text-center">
          <p className="text-lg font-semibold text-fg">We could not check this invitation</p>
          <p className="mt-2 text-sm text-fg-secondary">
            Mushi Mushi did not answer. Your link may be fine: check your connection and try again.
          </p>
          <Btn kind="bring" glyph="refresh" variant="primary" type="button" className="mt-4" loading={checking} onClick={() => setRound((n) => n + 1)}>
            Try again
          </Btn>
        </Card>
      </main>
    )
  }

  if (!preview) {
    return (
      <main className="grid min-h-screen place-items-center bg-surface p-6">
        <Card className="max-w-md p-6 text-center">
          <SignalChip tone="danger" className="mb-2">Not found</SignalChip>
          <p className="text-lg font-semibold text-fg">Invitation not found</p>
          <ContainedBlock tone="muted" className="mt-3 text-left">
            <p className="text-sm text-fg-muted">
              Check that you opened the whole link, or ask the person who sent it for a new one.
            </p>
          </ContainedBlock>
          <Link to="/dashboard" className="mt-4 inline-flex text-sm text-accent-foreground hover:text-accent">
            Back to dashboard
          </Link>
        </Card>
      </main>
    )
  }

  if (preview.status === 'expired' || preview.status === 'revoked') {
    const expired = preview.status === 'expired'
    return (
      <main className="grid min-h-screen place-items-center bg-surface p-6">
        <Card className="max-w-md p-6 text-center">
          <p className="text-lg font-semibold text-fg">
            {expired ? 'This invitation has expired' : 'This invitation was cancelled'}
          </p>
          <ContainedBlock tone="muted" className="mt-2 text-left">
            <p className="text-sm text-fg-secondary">
              {expired
                ? 'Invitations are valid for 7 days. Ask '
                : 'The team admin cancelled this invite. Ask '}
              <span className="font-medium text-fg">{preview.inviter.email ?? 'the team admin'}</span>
              {' to send a fresh one.'}
            </p>
          </ContainedBlock>
          <Link to="/dashboard" className="mt-4 inline-flex text-sm text-accent-foreground hover:text-accent">
            Back to dashboard
          </Link>
        </Card>
      </main>
    )
  }

  if (preview.status === 'accepted') {
    return (
      <main className="grid min-h-screen place-items-center bg-surface p-6">
        <Card className="max-w-md p-6 text-center">
          <p className="text-lg font-semibold text-fg">You've already joined</p>
          <ContainedBlock tone="muted" className="mt-2">
            <p className="text-sm text-fg-secondary">
              This invitation was already accepted. Open the workspace to pick up where you left off.
            </p>
          </ContainedBlock>
          <Link to="/dashboard" className="mt-4 inline-flex text-sm text-accent-foreground hover:text-accent">
            Open dashboard
          </Link>
        </Card>
      </main>
    )
  }

  // Auth gate happens AFTER status checks: an invitee who clicked a
  // stale link should learn it's stale without being forced through a
  // login they don't actually need.
  if (!session) {
    return (
      <main className="grid min-h-screen place-items-center bg-surface p-6">
        <Card className="max-w-md p-6">
          <h1 className="text-lg font-semibold text-fg">
            {preview.inviter.name ?? preview.inviter.email ?? 'A teammate'} invited you
          </h1>
          <ContainedBlock tone="muted" className="mt-1">
            <InlineProof className="border-0 bg-transparent px-0 py-0 text-sm">
              Sign in as <span className="font-medium text-fg">{preview.invitation.email}</span> to join{' '}
              <span className="font-medium text-fg">{preview.organization?.name ?? 'this team'}</span>.
            </InlineProof>
          </ContainedBlock>
          <Btn kind="open"
            type="button"
            onClick={() => navigate(loginTo, { state: { from: location } })}
            className="mt-4 w-full"
          >
            Sign in to accept
          </Btn>
        </Card>
      </main>
    )
  }

  // Normal preview-then-accept path. Surface every datum the email
  // promised — org, role, inviter, expiry, optional note — so accepting
  // is an informed click rather than a leap of faith. The note in
  // particular is what the inviter typed in the Members form; rendering
  // it as a quoted block (not a paragraph) signals "this is from a
  // human, not the system".
  const inviterLabel = preview.inviter.name ?? preview.inviter.email ?? 'A teammate'
  // Plain words, never the raw RPC error text (e.g. "invitation_email_mismatch").
  const acceptErrorView = acceptError ? humanizeApiError(acceptError.message, acceptError.code) : null
  const emailMismatchHint =
    acceptError?.code === 'EMAIL_MISMATCH' ? (
      <>
        <p className="mt-2 text-xs text-warn">
          You're signed in as <span className="font-medium">{session.user.email}</span> but this invite is for{' '}
          <span className="font-medium">{preview.invitation.email}</span>.
        </p>
        <Btn kind="open" type="button" size="sm" variant="ghost" className="mt-2" onClick={() => void switchAccount()}>
          Switch account
        </Btn>
      </>
    ) : null

  return (
    <main className="grid min-h-screen place-items-center bg-surface p-6">
      <Card className="w-full max-w-md p-6">
        <SignalChip tone="neutral" className="uppercase tracking-wider">
          You've been invited
        </SignalChip>
        <h1 className="mt-1 text-xl font-semibold text-fg">
          Join {preview.organization?.name ?? 'this team'}
        </h1>
        <ContainedBlock tone="muted" className="mt-2">
          <InlineProof className="border-0 bg-transparent px-0 py-0 text-sm">
            <span className="font-medium text-fg">{inviterLabel}</span>
            {preview.inviter.email && preview.inviter.name ? (
              <SignalChip tone="neutral" className="ml-1 text-2xs">
                {preview.inviter.email}
              </SignalChip>
            ) : null}{' '}
            invited you to join{' '}
            <span className="font-medium text-fg">{preview.organization?.name ?? 'this team'}</span> as{' '}
            {ROLE_ARTICLE[preview.invitation.role] ?? 'a'} {preview.invitation.role}.
          </InlineProof>
        </ContainedBlock>

        <div className="mt-3 flex items-start gap-2 flex-wrap">
          <Badge className={ROLE_TONE[preview.invitation.role]}>{preview.invitation.role}</Badge>
          <ContainedBlock tone="muted" className="flex-1 min-w-48">
            <p className="text-xs text-fg-muted">{ROLE_DESCRIPTION[preview.invitation.role]}</p>
          </ContainedBlock>
        </div>

        {preview.invitation.note && (
          <ContainedBlock tone="info" className="mt-4 border-l-2 border-brand/60">
            <p className="text-sm italic text-fg-secondary">&ldquo;{preview.invitation.note}&rdquo;</p>
            <InlineProof className="mt-1 border-0 bg-transparent px-0 py-0 text-2xs not-italic">
              — {inviterLabel}
            </InlineProof>
          </ContainedBlock>
        )}

        <DetailRows
          className="mt-4"
          items={[
            {
              label: 'Sent to',
              value: preview.invitation.email,
              mono: true,
              tone: 'info',
              hint: 'Email address this invitation was sent to.',
            },
            {
              label: 'Expires',
              value: <RelativeTime value={preview.invitation.expires_at} />,
              hint: 'Invitations expire automatically — accept before this time.',
            },
          ]}
        />

        {acceptDone ? (
          <ContainedBlock tone="ok" className="mt-5 text-center text-sm">
            You're in. Opening {preview.organization?.name ?? 'the workspace'}…
          </ContainedBlock>
        ) : (
          <>
            <Btn kind="save"
              type="button"
              onClick={acceptInvite}
              disabled={accepting}
              loading={accepting}
              className="mt-5 w-full"
            >
              Accept invitation
            </Btn>
            {acceptError && (
              <ContainedBlock tone="warn" className="mt-3">
                <p className="text-xs font-medium text-warn">{acceptErrorView?.title}</p>
                {emailMismatchHint ?? (
                  <p className="mt-1 text-xs text-fg-muted">{acceptErrorView?.hint}</p>
                )}
              </ContainedBlock>
            )}
            <InlineProof className="mt-3">
              Signed in as <span className="font-medium">{session.user.email}</span>.{' '}
              <Link to="/dashboard" className="text-accent-foreground hover:text-accent">
                Decide later
              </Link>
            </InlineProof>
          </>
        )}
      </Card>
    </main>
  )
}
