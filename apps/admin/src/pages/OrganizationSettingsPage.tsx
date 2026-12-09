import { useCallback, useEffect, useMemo, useState } from 'react'
import { PAGE_CONTENT_STACK } from '../lib/pageLayout'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { useActiveOrgId, type OrganizationSummary } from '../components/OrgSwitcher'
import { useAuth } from '../lib/auth'
import { apiErrorText } from '../lib/apiErrorText'
import { authRedirectUrl } from '../lib/authRedirect'
import { clearActiveOrg, setActiveOrgIdSnapshot } from '../lib/activeOrg'
import { rosterRowPermissions, splitInvitations } from '../lib/orgMemberPolicy'
import { resolveOrgSettingsLink } from '../lib/orgSettingsRoute'
import { apiFetch } from '../lib/supabase'
import { usePageData } from '../lib/usePageData'
import { usePublishPageContext } from '../lib/pageContext'
import { useRealtimeReload } from '../lib/realtime'
import { useToast } from '../lib/toast'
import { trackSelf } from '../lib/track'
import { Badge,
  Btn,
  Card,
  EmptyState,
  ErrorAlert,
  Input,
  RelativeTime,
  SegmentedControl,
  SelectField,
  Tooltip, } from '../components/ui'
import { usePageCopy } from '../lib/copy'
import { IconCheck, IconClock, IconCopy, IconNote, IconResend, IconUndo } from '../components/icons'
import { PanelSkeleton } from '../components/skeletons/PanelSkeleton'
import { useReadTimedOut } from '../lib/ciReadTimeout'
import { CiNotChecked } from '../components/ci/CiNotChecked'
import { PageHeaderBar } from '../components/PageHeaderBar'
import { PagePosture, POSTURE_PRIORITY } from '../components/PagePosture'
import { ConfirmDialog } from '../components/ConfirmDialog'
import { UpgradeBanner, UpgradeLockOverlay } from '../components/billing/UpgradeNudge'
import { selectedTeamEntitlement, teamPlanFromEntitlements } from '../lib/accountPlan'
import { TeamPlanError } from '../components/TeamPlanNextStep'
import { useEntitlements } from '../lib/useEntitlements'
import { StatusPill, type RunStatus } from '../components/signal/StatusMark'
import { useUpdateOrganization } from '../lib/useUpdateOrganization'
import { MembersStatusBanner } from '../components/members/MembersStatusBanner'
import { MembersReadout } from '../components/members/MembersReadout'
import { MembersSnapshotStrip } from '../components/members/MembersSnapshotStrip'
import { OrgRoleGuideCard } from '../components/members/OrgRoleGuideCard'
import { SeatBillingCallout } from '../components/members/SeatBillingCallout'
import { OrgAiKeysPanel } from '../components/members/OrgAiKeysPanel'
import { AccessChangeList } from '../components/members/AccessChangeList'
import { membersSeatCalloutHasNews, orgRoleDefinition } from '../lib/orgRoleGuide'
import {
  EMPTY_MEMBERS_STATS,
  type MembersStats,
  type MembersTabId,
} from '../components/members/types'
import { consoleDate } from '../lib/format'
import { TeamSignInRulesCard } from '../components/security/TeamSignInRulesCard'

// Undo window for soft-delete operations on this page. Long enough for the
// "wait, that wasn't who I meant" reaction (Nielsen reports ~5-10 s for
// recognition errors), short enough that the user doesn't think the action
// silently failed. Mirrors the project / key revoke windows so the rest of
// the admin reads as one cohesive system.
type OrgRole = 'owner' | 'admin' | 'member' | 'viewer'

// How a teammate originally got into the workspace. Drives the
// "Founder / Invited / Direct" pill in the roster — useful at audit
// time and when an admin needs to distinguish a hand-onboarded user
// from one who clicked through an email invite.
//
// Aligned with the Postgres CHECK constraint on
// organization_members.joined_via — keep these in lockstep, or the
// FE will get cached responses with values it doesn't render.
type JoinedVia =
  | 'invitation'
  | 'sso'
  | 'personal_backfill'
  | 'founding_owner'
  | 'direct_admin'

interface Member {
  user_id: string
  email: string | null
  role: OrgRole
  invited_by: string | null
  created_at: string
  // Most recent timestamp at which this member made an authenticated
  // request to the API while having this org in context. NULL = the
  // member has never been seen in this org under the new tracking
  // (legacy rows with NULL last_active_at render as "Never active").
  last_active_at: string | null
  // Provenance — see JoinedVia. Null on legacy rows that the v1.1
  // backfill didn't classify (extremely rare; dropped by the migration).
  joined_via: JoinedVia | null
}

interface Invitation {
  id: string
  email: string
  role: Exclude<OrgRole, 'owner'>
  // Sensitive token — returned only to owner/admin actors (server-side
  // gated). Used to build the /invite/accept?token=… URL for the
  // "Copy invite link" fallback when email delivery is unreliable.
  // Null for non-manage-capable roles (defensive — the UI also gates
  // the affordance on `canManage`).
  token: string | null
  // Server-resolved email of the inviter so we can render
  // "Invited 3h ago by alice@example.com" without a second fetch.
  // Nullable: legacy rows or deleted users surface as "by an admin".
  invited_by: string | null
  invited_by_email: string | null
  expires_at: string
  // Resend metadata. resend_count is NOT NULL on the backend (defaults
  // to 0); the optional ?: keeps backwards compat with cached responses
  // from before the v1.2 migration deployed.
  last_resent_at?: string | null
  resend_count?: number
  // Stamped on first preview-page open. NULL means "never opened" —
  // surfaces as a softer "Sent" label so the operator can decide
  // whether the issue is deliverability vs ghosting.
  last_seen_at?: string | null
  // Optional 280-char personal note from the inviter. Echoed in both
  // the Members card metadata strip (truncated) and the preview screen
  // (full quote).
  note?: string | null
  created_at: string
}

interface MembersResponse {
  organization: { id: string; slug: string; name: string; plan_id: string } | null
  currentUserRole: OrgRole
  members: Member[]
  invitations: Invitation[]
}

// A role is a fact, not a status: no amber "owner" or green "member"
// (round-2 review 2026-11-18; red/amber/green mean failure/warning/passing).
const ROLE_TONE: Record<OrgRole, string> = {
  owner: 'bg-surface-overlay text-fg font-semibold',
  admin: 'bg-surface-overlay text-fg-secondary',
  member: 'bg-surface-overlay text-fg-secondary',
  viewer: 'bg-surface-overlay text-fg-muted',
}

// Provenance pill metadata. Two design choices that warrant a comment:
//
//   1. We render *short* labels in the pill ("Founder", "Invited") and
//      put the longer, audit-ready phrasing in the tooltip. Pills compete
//      for horizontal space with the email + role; verbose pill text
//      pushes the role select off the row on narrow viewports.
//
//   2. `personal_backfill` is intentionally hidden from the UI. It
//      signals "this user's personal-org membership row" — useful for
//      the data layer, but rendering "Personal" or "Self" in a team
//      roster is just confusing. Personal orgs have exactly one member
//      (the owner) so the pill would always say the same thing.
const JOINED_VIA_META: Record<JoinedVia, { label: string; tooltip: string; tone: string } | null> = {
  founding_owner: {
    label: 'Founder',
    tooltip: 'Created this organization. Has been here since day one.',
    tone: 'bg-surface-overlay text-fg-muted',
  },
  // "Invited" in a status colour beside "Active 22 hours ago" read as a
  // pending invite. It is how they joined: a plain word, no status colour.
  invitation: {
    label: 'Via invite',
    tooltip: 'Joined by accepting an email invitation.',
    tone: 'bg-surface-overlay text-fg-muted',
  },
  sso: {
    label: 'SSO',
    tooltip: 'Joined by signing in through your SAML identity provider.',
    tone: 'bg-surface-overlay text-fg-muted',
  },
  direct_admin: {
    label: 'Direct',
    tooltip: 'Added directly by an admin tool — no email invite was used.',
    tone: 'bg-surface-overlay text-fg-muted',
  },
  personal_backfill: null,
}

// Cap mirrors the CHECK constraint on invitations.note. We mirror it
// in the input so the user gets immediate feedback when typing past
// the limit, instead of bouncing off a 400 from the API.
const NOTE_MAX_LEN = 280

const MEMBER_TABS: Array<{ id: MembersTabId; label: string; description: string }> = [
  {
    id: 'roster',
    label: 'Roster',
    description: 'Who is on the team, what they can do, and when they last signed in.',
  },
  {
    id: 'invites',
    label: 'Invites',
    description: 'Email invitations — resend or copy a link if deliverability is flaky.',
  },
  {
    id: 'setup',
    label: 'Setup',
    description: 'Team name, plan tier, and upgrade path for multi-seat collaboration.',
  },
  {
    id: 'keys',
    label: 'AI keys',
    description: "Keys shared by every app in the team, and its owners' keys for all their apps.",
  },
]

function isMembersTabId(v: string | null): v is MembersTabId {
  return MEMBER_TABS.some((t) => t.id === v)
}

export function OrganizationSettingsPage() {
  const copy = usePageCopy('/organization/members')
  const activeOrgId = useActiveOrgId()
  const toast = useToast()
  const navigate = useNavigate()
  const { user } = useAuth()
  const currentUserId = user?.id ?? null
  // `/org/:slug/settings/*` names a team in the URL. Resolve it to the
  // canonical members URL for THAT team instead of showing the header's.
  const { slug, '*': slugSubPath } = useParams()
  const slugOrgsQuery = usePageData<{ organizations: OrganizationSummary[] }>(slug ? '/v1/org' : null, {
    scope: 'none',
  })
  const slugResolution =
    slug && slugOrgsQuery.data ? resolveOrgSettingsLink(slug, slugSubPath, slugOrgsQuery.data.organizations) : null
  const slugRedirectTo = slugResolution?.kind === 'redirect' ? slugResolution.to : null
  const slugRedirectOrg = slugResolution?.kind === 'redirect' ? slugResolution.orgId : null
  useEffect(() => {
    if (!slugRedirectTo || !slugRedirectOrg) return
    setActiveOrgIdSnapshot(slugRedirectOrg)
    navigate(slugRedirectTo, { replace: true })
  }, [slugRedirectTo, slugRedirectOrg, navigate])
  const entitlements = useEntitlements()
  const [searchParams, setSearchParams] = useSearchParams()

  const tabParam = searchParams.get('tab')
  const activeTab: MembersTabId = isMembersTabId(tabParam) ? tabParam : 'roster'
  const activeMeta = MEMBER_TABS.find((t) => t.id === activeTab) ?? MEMBER_TABS[0]

  const setTab = useCallback(
    (tab: MembersTabId) => {
      const next = new URLSearchParams(searchParams)
      if (tab === 'roster') next.delete('tab')
      else next.set('tab', tab)
      setSearchParams(next, { replace: true, preventScrollReset: true })
    },
    [searchParams, setSearchParams],
  )
  const [email, setEmail] = useState('')
  const [role, setRole] = useState<Invitation['role']>('member')
  const [submitting, setSubmitting] = useState(false)
  // Personal note is collapsed by default — invitees scan invitation
  // emails fast and most invites genuinely don't need a note. Surfacing
  // a textarea unprompted dilutes the form's hierarchy. The "+ Add a
  // note" toggle keeps the surface clean while making the affordance
  // discoverable on the first invite an operator sends.
  const [noteOpen, setNoteOpen] = useState(false)
  const [note, setNote] = useState('')
  // Track which invites are currently being resent so the Resend button
  // shows a spinner without forcing a full page reload between clicks.
  // A Set so two admins triaging the page concurrently don't trample
  // each other's optimistic state.
  const [resendingIds, setResendingIds] = useState<Set<string>>(new Set())
  // Per-invite "just copied the link" flash, keyed by id. Cleared via
  // a setTimeout so the affordance feels like a momentary success
  // signal rather than a sticky state.
  const [copiedInviteId, setCopiedInviteId] = useState<string | null>(null)
  // Local draft for the org rename input. Initialised lazily once the
  // server returns the org's current name (see effect below) so admins
  // can edit in-place without losing the field on background refetch.
  const [orgNameDraft, setOrgNameDraft] = useState('')
  // Pending-remove holds the member targeted by Remove (or Leave on your own
  // row). The DELETE is sent when the dialog is confirmed. It used to wait 8 s
  // behind an Undo toast, and a refresh or tab close in that window dropped
  // it while the toast said access was being removed.
  const [pendingRemove, setPendingRemove] = useState<Member | null>(null)
  const [removing, setRemoving] = useState(false)
  const [pendingCancel, setPendingCancel] = useState<Invitation | null>(null)
  const [cancellingInvite, setCancellingInvite] = useState(false)
  const [roleChangeTarget, setRoleChangeTarget] = useState<{
    userId: string
    email: string
    fromRole: OrgRole
    toRole: OrgRole
  } | null>(null)
  const [roleChangeLoading, setRoleChangeLoading] = useState(false)
  // MB-106: keys with no recorded maker that the person removing or demoting someone ticked.
  const [revokeTicked, setRevokeTicked] = useState<string[]>([])
  useEffect(() => setRevokeTicked([]), [pendingRemove?.user_id, roleChangeTarget?.userId, roleChangeTarget?.toRole])
  const path = activeOrgId ? `/v1/org/${activeOrgId}/members` : null
  const statsPath = activeOrgId ? `/v1/org/${activeOrgId}/members/stats` : null
  const { data, loading, error, reload, lastFetchedAt, isValidating } = usePageData<MembersResponse>(path)
  const { data: statsData, reload: reloadStats } = usePageData<MembersStats>(statsPath)
  const stats = statsData ?? EMPTY_MEMBERS_STATS
  // Never an endless skeleton (2026-11-19: Members sat on it at 390): after 20 s the read says
  // "not checked" with one Retry.
  const membersWait = useReadTimedOut(loading && !data)

  const reloadAll = useCallback(() => {
    reload()
    reloadStats()
  }, [reload, reloadStats])

  useRealtimeReload(['organization_members', 'invitations', 'organizations'], reloadAll)

  const canManage = data?.currentUserRole === 'owner' || data?.currentUserRole === 'admin'
  // Renames are owner/admin-only on the backend; mirror it on the client so
  // members and viewers see a read-only chip instead of a disabled input
  // (the latter reads as broken UX rather than gating).
  const canRename = canManage
  const orgName = data?.organization?.name ?? ''

  // Hydrate / re-hydrate the rename draft whenever the server's name
  // changes. This handles two cases: the very first response after mount,
  // and any background refetch (StrictMode, focus, signal change). We
  // intentionally don't sync mid-edit — overwriting the user's keystrokes
  // every time the server echoes a stale value is the worst kind of
  // "controlled input fights the typing" bug.
  useEffect(() => {
    setOrgNameDraft(orgName)
  }, [orgName])

  const { update: updateOrg, updating: renamingOrg } = useUpdateOrganization({
    onUpdated: () => {
      // Reload local view so the page header / "current name" reflects
      // the new value immediately. The header pill (OrgSwitcher) refetches
      // on next mount/navigation; rename is rare enough that we don't need
      // a global cache-busting event for it.
      reloadAll()
    },
  })
  // The chip and the Teams lock name one plan. Once entitlements have answered
  // for this team, that response supplies both the name and the flag. The stored
  // plan is only a label until then, and only a guessed flag while the read is
  // still out. A mismatch or a failed read does not decide the lock. The active
  // app's plan is not consulted.
  const shownPlan = teamPlanFromEntitlements(
    entitlements,
    activeOrgId,
    stats.planDisplayName || stats.planId
      ? { planId: stats.planId, displayName: stats.planDisplayName }
      : data?.organization?.plan_id
        ? { planId: data.organization.plan_id, displayName: null }
        : null,
  )
  const agreement = selectedTeamEntitlement(entitlements, activeOrgId)
  const confirmed = agreement === 'match' && shownPlan.source === 'server'
  const teamsEnabled = confirmed
    ? shownPlan.teams === true
    : agreement === 'pending' && shownPlan.source === 'loading'
      ? shownPlan.teams === true
      : false
  const teamsLocked = confirmed && shownPlan.teams === false
  const planUnconfirmed = agreement === 'other' || agreement === 'error' || shownPlan.source === 'error'
  const planLabel = shownPlan.displayName ?? data?.organization?.plan_id ?? 'hobby'
  const shownStats = {
    ...stats,
    planId: shownPlan.planId ?? stats.planId,
    planDisplayName: shownPlan.displayName ?? stats.planDisplayName,
  }

  usePublishPageContext({
    route: '/organization/members',
    title: `${activeMeta.label} · Members`,
    summary: activeMeta.description,
    filters: { tab: activeTab, org_id: activeOrgId ?? undefined },
    criticalCount:
      (teamsEnabled ? 0 : 1) +
      (stats.atSeatCap ? 1 : 0) +
      stats.expiringSoonInvites +
      (stats.inactiveCount >= 3 ? 1 : 0),
  })

  const tabOptions = useMemo(
    () => [
      // No count on Roster: the Seats number above is the one member count.
      { id: 'roster' as const, label: 'Roster' },
      {
        id: 'invites' as const,
        label: 'Invites',
        count: stats.pendingInvites > 0 ? stats.pendingInvites : undefined,
      },
      { id: 'setup' as const, label: 'Setup' },
      // Lead 2026-12-05: a team with no apps manages its shared AI keys here.
      { id: 'keys' as const, label: 'AI keys' },
    ],
    [stats.memberCount, stats.pendingInvites],
  )

  // "Show only inactive members" filter for paid-seat hygiene work.
  // 30-day threshold is the Vercel/Linear seat-audit default — long
  // enough that a vacationing teammate doesn't flag, short enough that
  // a quarterly review surfaces real coasters. Off by default; admins
  // toggling it are signalling "I'm here to clean house".
  const [showInactiveOnly, setShowInactiveOnly] = useState(false)
  const INACTIVE_THRESHOLD_MS = 30 * 24 * 60 * 60 * 1000

  // Roster sort & filter. The default sort is "most recently active
  // first, with never-active rows sinking to the bottom" because the
  // primary question this page answers — "is this person still using
  // their seat?" — is monotonic in last_active_at. Within an activity
  // bucket we tiebreak by role weight (owners up top), then by email
  // for a stable, human-scannable order.
  const ROLE_WEIGHT: Record<OrgRole, number> = { owner: 0, admin: 1, member: 2, viewer: 3 }
  const sortedMembers = useMemo(() => {
    const now = Date.now()
    return [...(data?.members ?? [])]
      .filter((m) => {
        if (!showInactiveOnly) return true
        // "Inactive" = no activity in 30d, OR never seen at all.
        if (!m.last_active_at) return true
        return now - new Date(m.last_active_at).getTime() > INACTIVE_THRESHOLD_MS
      })
      .sort((a, b) => {
        const aMs = a.last_active_at ? new Date(a.last_active_at).getTime() : null
        const bMs = b.last_active_at ? new Date(b.last_active_at).getTime() : null
        if (aMs !== null && bMs !== null && aMs !== bMs) return bMs - aMs
        if (aMs !== null && bMs === null) return -1
        if (aMs === null && bMs !== null) return 1
        const roleDelta = ROLE_WEIGHT[a.role] - ROLE_WEIGHT[b.role]
        if (roleDelta !== 0) return roleDelta
        return (a.email ?? '').localeCompare(b.email ?? '')
      })
  }, [data?.members, showInactiveOnly, INACTIVE_THRESHOLD_MS])

  // Total count of members the org has *visible to this admin* before
  // the inactive filter narrows them down. Used for the "Showing 3 of
  // 14 members" line so toggling the filter feels reversible — the
  // user always knows how many rows the toggle is hiding.
  const totalVisibleMembers = data?.members?.length ?? 0
  const ownerCount = useMemo(
    () => (data?.members ?? []).filter((m) => m.role === 'owner').length,
    [data?.members],
  )

  async function submitRenameOrg() {
    if (!activeOrgId) return
    const next = orgNameDraft.trim()
    if (!next || next === orgName) return
    await updateOrg(activeOrgId, next)
  }

  async function invite() {
    if (!activeOrgId) return
    setSubmitting(true)
    const trimmedNote = note.trim()
    const res = await apiFetch<{ invitation: Invitation; acceptUrl: string; emailSent?: boolean; emailError?: string | null }>(
      `/v1/org/${activeOrgId}/invitations`,
      {
        method: 'POST',
        body: JSON.stringify({
          email,
          role,
          note: trimmedNote ? trimmedNote : undefined,
        }),
      },
    )
    setSubmitting(false)
    if (!res.ok) {
      // Targeted error UX for the two new structured failure paths the
      // backend exposes. Generic toast for everything else.
      const code = res.error?.code
      if (code === 'SEAT_CAP_REACHED') {
        toast.error('Seat cap reached', apiErrorText(res.error, 'Upgrade to add more teammates.'))
      } else if (code === 'RATE_LIMITED') {
        toast.error('Too many invites', apiErrorText(res.error, 'Slow down and try again in a bit.'))
      } else {
        toast.error('Invite failed', apiErrorText(res.error, 'The invite could not be created. Try again in a moment.'))
      }
      return
    }
    const created = res.data
    if (created && created.emailSent === false) {
      // The invite exists and its link works; only the email did not go out.
      toast.push({
        tone: 'warning',
        title: 'Invite created, but no email was sent',
        description: created.emailError ?? 'Copy the invite link and send it to them.',
        action: { label: 'Copy invite link', onClick: () => void copyInviteLink(created.invitation) },
      })
    } else {
      toast.success('Invite sent', `${email} gets an email with a link to join.`)
    }
    trackSelf('invite_sent', { role })
    setEmail('')
    setNote('')
    setNoteOpen(false)
    reloadAll()
  }

  async function resendInvite(inviteRow: Invitation) {
    if (!activeOrgId) return
    if (resendingIds.has(inviteRow.id)) return
    setResendingIds((prev) => new Set(prev).add(inviteRow.id))
    const res = await apiFetch<{ invitationId: string; lastResentAt: string; resendCount: number }>(
      `/v1/org/${activeOrgId}/invitations/${inviteRow.id}/resend`,
      { method: 'POST' },
    )
    setResendingIds((prev) => {
      const next = new Set(prev)
      next.delete(inviteRow.id)
      return next
    })
    if (!res.ok) {
      const code = res.error?.code
      if (code === 'RATE_LIMITED') {
        toast.error('Resend cooldown', res.error?.message ?? 'Wait before resending this invite again.')
      } else if (code === 'EXPIRED') {
        toast.error('Invitation expired', res.error?.message ?? 'Cancel and send a fresh invite.')
      } else if (code === 'ALREADY_ACCEPTED') {
        toast.error('Already accepted', 'This invite has already been used.')
      } else if (code === 'ALREADY_REVOKED') {
        toast.error('Cancelled invite', 'This invitation was cancelled. Send a new one instead.')
      } else if (code === 'EMAIL_NOT_SENT') {
        toast.push({
          tone: 'warning',
          title: 'No email was sent',
          description: apiErrorText(res.error, 'Copy the invite link and send it to them.'),
          action: { label: 'Copy invite link', onClick: () => void copyInviteLink(inviteRow) },
        })
      } else {
        toast.error('Could not resend invite', apiErrorText(res.error, 'Try again in a moment.'))
      }
      return
    }
    toast.success('Invite resent', `${inviteRow.email} will receive a fresh email.`)
    reloadAll()
  }

  async function copyInviteLink(inviteRow: Pick<Invitation, 'id' | 'token'>) {
    if (!inviteRow.token) {
      toast.error('Invite link unavailable', 'Reload the page and try again.')
      return
    }
    // Build the same accept URL the auth email points at, so a forwarded
    // copy lands the invitee on the exact preview screen they would have
    // reached via the email. Useful when the email is in spam, the
    // invitee's domain blocks Supabase's mailer, or a manager wants to
    // DM the link in Slack.
    // authRedirectUrl keeps the SPA base path (the console is served under one).
    const link = authRedirectUrl(`/invite/accept?token=${encodeURIComponent(inviteRow.token)}`)
    try {
      await navigator.clipboard.writeText(link)
      setCopiedInviteId(inviteRow.id)
      window.setTimeout(() => {
        setCopiedInviteId((current) => (current === inviteRow.id ? null : current))
      }, 2000)
    } catch {
      toast.error('Could not copy link', 'Your browser blocked clipboard access.')
    }
  }

  async function changeRole(userId: string, nextRole: OrgRole, revokeKeyIds: string[] = []) {
    if (!activeOrgId) return
    const res = await apiFetch(`/v1/org/${activeOrgId}/members/${userId}`, {
      method: 'PATCH',
      body: JSON.stringify({ role: nextRole, revokeKeyIds }),
    })
    if (!res.ok) {
      toast.error('Could not update role', apiErrorText(res.error, 'Try again in a moment.'))
      return false
    }
    toast.success('Role updated')
    reloadAll()
    return true
  }

  async function confirmRoleChange() {
    if (!roleChangeTarget) return
    setRoleChangeLoading(true)
    const ok = await changeRole(roleChangeTarget.userId, roleChangeTarget.toRole, revokeTicked)
    setRoleChangeLoading(false)
    if (ok) setRoleChangeTarget(null)
  }

  const { open: openInvitations, expired: expiredInvitations } = useMemo(
    () => splitInvitations(data?.invitations ?? [], Date.now()),
    [data?.invitations],
  )
  // Open first, then expired. Expired rows stay visible: an expired invite
  // still blocks a new one to the same address until it is cancelled
  // (inviting again retires it automatically).
  const visibleInvitations = useMemo(
    () => [...openInvitations, ...expiredInvitations],
    [openInvitations, expiredInvitations],
  )

  async function removeMember(member: Member) {
    if (!activeOrgId) return
    const orgId = activeOrgId
    const isSelf = member.user_id === currentUserId
    const label = member.email ?? 'This teammate'
    setRemoving(true)
    const res = await apiFetch<{ left?: boolean; alreadyRemoved?: boolean }>(`/v1/org/${orgId}/members/${member.user_id}`, {
      method: 'DELETE',
      body: JSON.stringify({ revokeKeyIds: isSelf ? [] : revokeTicked }),
    })
    setRemoving(false)
    if (!res.ok) {
      toast.error(isSelf ? 'Could not leave the team' : 'Could not remove member', apiErrorText(res.error, 'Try again in a moment.'))
      return
    }
    setPendingRemove(null)
    if (isSelf) {
      // You are no longer in this org. Pick a team you are still in from a
      // fresh list (the header's cached list still contains the old one and
      // would fall back to it), then load the dashboard fresh so every view
      // drops the old team. authRedirectUrl keeps the console base path.
      toast.success(`You left ${orgName || 'the team'}`)
      const remaining = await apiFetch<{ organizations: Array<{ id: string }> }>('/v1/org', {
        scope: 'none',
        cache: 'no-store',
      })
      const nextOrg = remaining.ok ? remaining.data?.organizations?.find((o) => o.id !== orgId) : undefined
      if (nextOrg) setActiveOrgIdSnapshot(nextOrg.id)
      else clearActiveOrg()
      window.location.assign(authRedirectUrl('/dashboard'))
      return
    }
    toast.success('Member removed', `${label} no longer has access to this team.`)
    reloadAll()
  }

  async function cancelInvite(invite: Invitation) {
    if (!activeOrgId) return
    setCancellingInvite(true)
    const res = await apiFetch(`/v1/org/${activeOrgId}/invitations/${invite.id}`, { method: 'DELETE' })
    setCancellingInvite(false)
    if (!res.ok) {
      if (res.error?.code === 'ALREADY_ACCEPTED') {
        toast.error('Invitation already accepted', `${invite.email} is now a member. Remove them from the roster instead.`)
      } else {
        toast.error('Could not cancel invitation', apiErrorText(res.error, 'Try again in a moment.'))
      }
      setPendingCancel(null)
      reloadAll()
      return
    }
    setPendingCancel(null)
    toast.success('Invitation cancelled', `${invite.email} can no longer use that link.`)
    reloadAll()
  }

  if (slug) {
    if (slugResolution?.kind === 'unknown-team') {
      return (
        <div className={PAGE_CONTENT_STACK} data-testid="mushi-page-organization-settings">
          <EmptyState
            title="You are not on that team"
            description={`No team you belong to uses the link name “${slugResolution.slug}”. Ask its owner to invite you, or open your own team.`}
            action={
              <Btn kind="open" to="/organization/members" size="sm">
                Open my team
              </Btn>
            }
          />
        </div>
      )
    }
    if (slugOrgsQuery.error) return <ErrorAlert message={slugOrgsQuery.error} onRetry={slugOrgsQuery.reload} />
    return <PanelSkeleton rows={5} label="Opening team" />
  }

  if (!activeOrgId) {
    return (
      <div className={PAGE_CONTENT_STACK} data-testid="mushi-page-organization-settings">
        <PageHeaderBar
          title={copy?.title ?? 'Team members'}

          helpTitle={copy?.help?.title ?? 'About team management'}
          helpWhatIsIt={copy?.help?.whatIsIt ?? 'Invite teammates, set what each person can see or change, and remove access when someone leaves the team.'}
          helpUseCases={copy?.help?.useCases ?? [
            'Invite a colleague with their email address — they get a sign-up link',
            'Give a designer read-only access so they can see bugs without changing anything',
            'Remove a former teammate\'s access in one click',
          ]}
          helpHowToUse={copy?.help?.howToUse ?? 'Use Invites to send email invitations. Use Roster to audit activity and change roles.'}
        />
        <EmptyState
          title="No team selected"
          description="Pick a team from the header org switcher, or create a project first — every project belongs to a team."
          action={
            <Link to="/projects" className="inline-block">
              <Btn kind="open" size="sm">Open Projects</Btn>
            </Link>
          }
        />
      </div>
    )
  }
  if (loading && !data && membersWait.timedOut) {
    return (
      <CiNotChecked
        what="Team members"
        testId="members-not-checked"
        onRetry={() => {
          membersWait.restart()
          reloadAll()
        }}
      />
    )
  }
  if (loading) return <PanelSkeleton rows={5} label="Loading members" />
  if (error) return <ErrorAlert message={error} onRetry={reloadAll} />

  return (
    <div className="space-y-4">
      <PageHeaderBar
        title={copy?.title ?? 'Team members'}
        projectScope={data?.organization?.name ?? stats.organizationName ?? undefined}

        helpTitle={copy?.help?.title ?? 'About team management'}
        helpWhatIsIt={copy?.help?.whatIsIt ?? 'Invite teammates, set what each person can see or change, and remove access when someone leaves the team.'}
        helpUseCases={copy?.help?.useCases ?? [
          'Invite a colleague with their email address — they get a sign-up link',
          'Give a designer read-only access so they can see bugs without changing anything',
          'Remove a former teammate\'s access in one click',
        ]}
        helpHowToUse={copy?.help?.howToUse ?? 'Use Invites to send email invitations. Use Roster to audit activity and change roles.'}
      >
        {/* The plan name is not a status: neutral unless teams are locked. Labelled, so a bare
            "Studio" chip doesn't sit unexplained beside the help button (2026-11-19). */}
        <Badge tone={teamsLocked ? 'warn' : 'neutral'}>
          Plan: {planLabel}
        </Badge>
      </PageHeaderBar>

      <PagePosture
        slots={[
          {
            priority: POSTURE_PRIORITY.status,
            show: !planUnconfirmed,
            children: (
              <MembersStatusBanner
                stats={shownStats}
                teamsEnabled={agreement === 'pending' || teamsEnabled}
                // On the Invites tab the form is right there: no second "Invite teammate".
                onInvitesTab={activeTab === 'invites' ? undefined : () => setTab('invites')}
              />
            ),
          },
          {
            priority: POSTURE_PRIORITY.heroOrSnapshot,
            children: (
              <MembersSnapshotStrip
                stats={shownStats}
                fetchedAt={lastFetchedAt}
                isValidating={isValidating}
              />
            ),
          },
          {
            priority: POSTURE_PRIORITY.guide,
            show: activeTab === 'roster',
            children: (
              <MembersReadout
                stats={shownStats}
                orgId={activeOrgId}
                fetchedAt={lastFetchedAt}
                isValidating={isValidating}
              />
            ),
          },
        ]}
      />

      <SegmentedControl appearance="tabs"
        value={activeTab}
        onChange={setTab}
        options={tabOptions}
        ariaLabel="Members sections"
        scrollable
      />

      {/* The Seats tile already says 3/5; the card only speaks near the cap (owner, 2026-11-18). */}
      {membersSeatCalloutHasNews({
        planDisplayName: shownStats.planDisplayName,
        planId: shownStats.planId,
        seatLimit: stats.seatLimit,
        seatsUsed: stats.seatsUsed,
        teamsEnabled: agreement === 'pending' || teamsEnabled,
      }) && (
        <SeatBillingCallout
          planDisplayName={shownStats.planDisplayName}
          planId={shownStats.planId}
          seatLimit={stats.seatLimit}
          seatsUsed={stats.seatsUsed}
          teamsEnabled={agreement === 'pending' || teamsEnabled}
        />
      )}

      {teamsLocked && (
        <UpgradeBanner
          flag="teams"
          density="comfy"
          locked
          currentPlan={planLabel}
          taglineOverride="Teams ship with Studio and Enterprise. Upgrade to invite teammates, assign roles, and share every app."
        />
      )}

      {planUnconfirmed && <TeamPlanError onRetry={entitlements.reload} />}

      {activeTab === 'keys' && activeOrgId && <OrgAiKeysPanel orgId={activeOrgId} />}

      {activeTab === 'setup' && (
        <>
      {/* Team identity — rename the organization. Owner and admin only;
          everyone else sees a read-only chip so the UI doesn't lie about
          who can edit. Slug is shown for context but is intentionally not
          editable here: it's embedded in shareable URLs and Stripe
          metadata, so a cosmetic rename should never invalidate links. */}
      <Card className="p-4">
        <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-fg">Team identity</h2>
            <p className="text-xs text-fg-muted">
              {canRename
                ? 'Rename the team. Visible in the header pill, invitations, and billing receipts.'
                : 'Only owners and admins can rename the team.'}
            </p>
          </div>
          {data?.organization?.slug && (
            <span className="text-2xs text-fg-muted" title="Used in shareable links; it does not change when you rename the team.">
              Link name <code className="font-mono text-fg-secondary">{data.organization.slug}</code>
            </span>
          )}
        </div>
        {canRename ? (
          <form
            onSubmit={(e) => {
              e.preventDefault()
              void submitRenameOrg()
            }}
            // mushi-mushi-allowlist: intentional arbitrary layout (calc/fr/%/canvas)
            className="grid gap-3 md:grid-cols-[1fr_auto] md:items-end"
          >
            <Input
              label="Team name"
              value={orgNameDraft}
              maxLength={120}
              placeholder={orgName}
              onChange={(e) => setOrgNameDraft(e.target.value)}
              disabled={renamingOrg}
            />
            <div className="flex items-end gap-1">
              <Btn kind="save"
                type="submit"
                disabled={
                  renamingOrg || !orgNameDraft.trim() || orgNameDraft.trim() === orgName
                }
                loading={renamingOrg}
                title="Save team name"
              >
                Save
              </Btn>
              {orgNameDraft !== orgName && !renamingOrg && (
                <Btn kind="quiet"
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setOrgNameDraft(orgName)}
                  aria-label="Reset to current name"
                  title="Reset to current name"
                  className="px-2"
                >
                  <IconUndo />
                </Btn>
              )}
            </div>
          </form>
        ) : (
          <div className="flex items-center gap-2 text-sm text-fg">
            <span className="font-medium">{orgName || '—'}</span>
          </div>
        )}
      </Card>

      {/* Require two-step sign-in for every member (ADR 0093). */}
      <TeamSignInRulesCard orgId={activeOrgId} />

      {/* Hand-over and leaving. There is no one-click transfer: ownership
          moves by promoting a teammate, then changing your own role. */}
      <Card className="p-4">
        <h2 className="text-sm font-semibold text-fg">Hand over or leave the team</h2>
        <ul className="mt-2 list-disc space-y-1 pl-4 text-xs text-fg-muted">
          <li>To hand the team to someone else, make them an Owner on the Roster tab, then change your own role or leave.</li>
          <li>Anyone can leave from their own row on the Roster tab. The last owner has to hand over first.</li>
          <li>Deleting a team is not available in the console. Contact support if you need a team removed.</li>
        </ul>
        <div className="mt-3">
          <Btn kind="open" size="sm" variant="ghost" onClick={() => setTab('roster')}>
            Open roster
          </Btn>
        </div>
      </Card>

        </>
      )}

      {activeTab === 'invites' && (
        <>
      {/* Invite teammate. The form stays mounted (so users see the
          shape they'd interact with after upgrading) but is wrapped in
          UpgradeLockOverlay when teams is locked. The overlay dims the
          form, blocks pointer events, and centers an Upgrade CTA — much
          stronger nudge than the previous "disabled inputs" affordance,
          which read as broken UX rather than gating. */}
      <Card className="p-4 relative">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-fg">Invite teammate</h2>
            <p className="text-xs text-fg-muted">
              {teamsEnabled
                ? 'Owner and admin roles can invite members on Studio and Enterprise.'
                : planUnconfirmed
                  ? "Invites stay closed until this team's plan loads."
                  : 'Preview — invite teammates after upgrading.'}
            </p>
          </div>
        </div>
        <UpgradeLockOverlay
          flag="teams"
          locked={teamsLocked}
          headline="Teams require Pro"
          taglineOverride="Invite teammates, set their role per project, and share every project in this org."
        >
          {/* mushi-mushi-allowlist: intentional arbitrary layout (calc/fr/%/canvas) */}
          <div className="grid gap-3 md:grid-cols-[1fr_12rem_auto]">
            <Input
              label="Email"
              value={email}
              placeholder="teammate@example.com"
              onChange={(e) => setEmail(e.target.value)}
              disabled={!teamsEnabled || !canManage}
            />
            <SelectField label="Role" value={role} onChange={(e) => setRole(e.target.value as Invitation['role'])} disabled={!teamsEnabled || !canManage}>
              {/* Short names: the line under the form spells out the chosen role. */}
              <option value="admin">Admin</option>
              <option value="member">Member</option>
              <option value="viewer">Viewer</option>
            </SelectField>
            <div className="flex items-end">
              {!canManage && teamsEnabled ? (
                <Tooltip content="Only owners and admins can invite new teammates. Ask your org owner to invite, or have them promote you to admin from this page.">
                  <span className="inline-flex">
                    <Btn kind="send" disabled>Invite</Btn>
                  </span>
                </Tooltip>
              ) : (
                <Btn kind="send"
                  onClick={invite}
                  disabled={!email || !teamsEnabled || !canManage || submitting}
                  loading={submitting}
                >
                  Invite
                </Btn>
              )}
            </div>
          </div>
          {/* Optional personal note. Collapsed by default — most invites
              don't need one, and keeping the textarea hidden until the
              operator opts in preserves the form's hierarchy. The note
              flows through to both the Supabase invite email body
              ({{ .Data.note }} in the template) and the preview screen
              the invitee sees before clicking Accept, so a one-line
              "we're shipping the audit-log work next week — come help"
              gives the invitee real context the generic email can't. */}
          {teamsEnabled && canManage && (
            <div className="mt-3">
              {!noteOpen ? (
                <Btn
                  variant="ghost"
                  size="sm"
                  onClick={() => setNoteOpen(true)}
                  className="border-0 bg-transparent shadow-none hover:bg-transparent px-0 py-0 text-xs text-accent-foreground hover:text-accent"
                >
                  + Add a personal note
                </Btn>
              ) : (
                <div>
                  <div className="mb-1 flex items-baseline justify-between gap-2">
                    <label htmlFor="invite-note" className="text-xs font-medium text-fg">
                      Personal note <span className="text-fg-faint">(optional)</span>
                    </label>
                    <span
                      className={`text-2xs ${note.length > NOTE_MAX_LEN - 20 ? 'text-warn' : 'text-fg-faint'}`}
                    >
                      {note.length}/{NOTE_MAX_LEN}
                    </span>
                  </div>
                  <textarea
                    id="invite-note"
                    value={note}
                    onChange={(e) => setNote(e.target.value.slice(0, NOTE_MAX_LEN))}
                    rows={2}
                    placeholder="Hey — we're shipping the audit work next week, would love your eyes on it."
                    className="w-full rounded border border-edge-subtle bg-surface-raised px-2 py-1.5 text-sm text-fg placeholder:text-fg-faint focus-visible:border-brand focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-brand/40"
                  />
                  <p className="mt-1 text-2xs text-fg-faint">
                    Shown in the invite email and the preview screen the recipient sees before accepting.{' '}
                    <Btn
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        setNote('')
                        setNoteOpen(false)
                      }}
                      className="inline border-0 bg-transparent shadow-none hover:bg-transparent px-0 py-0 text-accent-foreground hover:text-accent"
                    >
                      Skip
                    </Btn>
                  </p>
                </div>
              )}
            </div>
          )}
        </UpgradeLockOverlay>
        <p className="mt-2 text-2xs text-fg-faint">
          {orgRoleDefinition(role).tagline}. See the role guide on the Roster tab for the full permission matrix.
        </p>
      </Card>

      {/* No empty box: "Everyone you invited has joined" above already says there are none. */}
      {visibleInvitations.length === 0 ? null : (
        <Card className="p-4">
          <div className="mb-2 flex items-baseline justify-between gap-2">
            <h2 className="text-sm font-semibold text-fg">Pending invitations</h2>
            <span className="flex items-center gap-1" data-testid="invites-counts">
              <StatusPill status="waiting" label={`${openInvitations.length} open`} />
              {expiredInvitations.length > 0 ? <StatusPill status="failed" label={`${expiredInvitations.length} expired`} /> : null}
            </span>
          </div>
          <ul className="space-y-2">
            {visibleInvitations.map((invite) => {
              const expiresMs = new Date(invite.expires_at).getTime() - Date.now()
              const expiresSoon = expiresMs > 0 && expiresMs < 24 * 60 * 60 * 1000
              const expired = expiresMs <= 0
              const inviterLabel = invite.invited_by_email ?? (invite.invited_by ? 'an admin' : null)
              const resendCount = invite.resend_count ?? 0
              const isResending = resendingIds.has(invite.id)
              const justCopied = copiedInviteId === invite.id
              // One mark for where the invite stands: ✕ expired, ⧗ about to, ◷ waiting on the invitee.
              const inviteState: { status: RunStatus; label: string } = expired
                ? { status: 'failed', label: 'Expired' }
                : expiresSoon
                  ? { status: 'slow', label: 'Expires soon' }
                  : invite.last_seen_at
                    ? { status: 'waiting', label: 'Opened' }
                    : { status: 'waiting', label: 'Not opened' }
              return (
                <li
                  key={invite.id}
                  // mushi-mushi-allowlist: hand-rolled surface (cn/template; not Card tile)
                  className="rounded border border-edge-subtle bg-surface-overlay/30 px-3 py-2 text-xs"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <StatusPill
                          status={inviteState.status}
                          label={inviteState.label}
                          title={invite.last_seen_at ? undefined : "The invitee hasn't opened the link yet — could be a spam filter. Try Resend or Copy link."}
                          className="shrink-0"
                        />
                        <span className="truncate font-medium text-fg" title={invite.email}>
                          {invite.email}
                        </span>
                        {invite.note && (
                          <Tooltip content={invite.note}>
                            <span className="inline-flex items-center text-fg-faint hover:text-fg-muted">
                              <IconNote className="size-3" />
                            </span>
                          </Tooltip>
                        )}
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-2xs text-fg-faint">
                        <span className="inline-flex items-center gap-1">
                          Invited <RelativeTime value={invite.created_at} className="text-fg-muted" />
                        </span>
                        {inviterLabel && (
                          <span className="text-fg-faint">
                            by <span className="text-fg-muted">{inviterLabel}</span>
                          </span>
                        )}
                        <span
                          className={`inline-flex items-center gap-1 ${expired ? 'text-danger' : expiresSoon ? 'text-warn' : 'text-fg-faint'}`}
                          title={`Expires ${consoleDate(invite.expires_at, { time: true })}`}
                        >
                          <IconClock className="size-3" />
                          {expired ? 'expired' : 'expires'}{' '}
                          <RelativeTime
                            value={invite.expires_at}
                            className={expired ? 'text-danger' : expiresSoon ? 'text-warn' : 'text-fg-muted'}
                          />
                        </span>
                        {invite.last_seen_at ? (
                          <span className="text-fg-faint" title={`Opened ${consoleDate(invite.last_seen_at, { time: true })}`}>
                            · opened <RelativeTime value={invite.last_seen_at} className="text-fg-muted" />
                          </span>
                        ) : null}
                        {resendCount > 0 && invite.last_resent_at && (
                          <span className="text-fg-faint" title={`Last resent ${consoleDate(invite.last_resent_at, { time: true })}`}>
                            · resent {resendCount}× (last{' '}
                            <RelativeTime value={invite.last_resent_at} className="text-fg-muted" />)
                          </span>
                        )}
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <Badge className={ROLE_TONE[invite.role]}>{invite.role}</Badge>
                      {canManage && invite.token && (
                        <Btn kind="bring" glyph="none"
                          size="sm"
                          variant="ghost"
                          onClick={() => void copyInviteLink(invite)}
                          aria-label={`Copy invite link for ${invite.email}`}
                          title={
                            justCopied
                              ? 'Copied!'
                              : 'Copy invite link to share manually (Slack, DM) when email is unreliable'
                          }
                          className={`px-2 ${justCopied ? 'text-ok' : 'text-fg-secondary hover:text-fg'}`}
                        >
                          {justCopied ? <IconCheck /> : <IconCopy />}
                        </Btn>
                      )}
                      {canManage ? (
                        <Btn kind="send" glyph="none"
                          size="sm"
                          variant="ghost"
                          onClick={() => void resendInvite(invite)}
                          disabled={isResending || expired}
                          loading={isResending}
                          aria-label={`Resend invitation to ${invite.email}`}
                          title={
                            expired
                              ? 'Invite expired — cancel and send a new one'
                              : `Resend invitation email to ${invite.email}`
                          }
                          className="px-2"
                        >
                          <IconResend />
                        </Btn>
                      ) : null}
                      {canManage ? (
                        <Btn kind="quiet"
                          size="sm"
                          variant="ghost"
                          onClick={() => setPendingCancel(invite)}
                          aria-label={`Cancel invitation for ${invite.email}`}
                          title={`Cancel invitation for ${invite.email}`}
                        >
                          Cancel
                        </Btn>
                      ) : (
                        <Tooltip content="Only owners and admins can cancel invitations.">
                          <span className="inline-flex">
                            <Btn kind="open"
                              size="sm"
                              variant="ghost"
                              disabled
                              aria-label={`Cancel invitation for ${invite.email}`}
                            >
                              Cancel
                            </Btn>
                          </span>
                        </Tooltip>
                      )}
                    </div>
                  </div>
                </li>
              )
            })}
          </ul>
        </Card>
      )}
        </>
      )}

      {activeTab === 'roster' && (
      <>
      <OrgRoleGuideCard />
      <Card className="overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-edge-subtle px-3 py-2 text-2xs text-fg-secondary font-semibold">
          {/* The Members tile and the Roster tab already count everyone; the
              caption speaks only while the inactive filter is on. */}
          <span>
            {showInactiveOnly ? `${sortedMembers.length} of ${totalVisibleMembers} inactive (>30d)` : 'Members'}
          </span>
          {totalVisibleMembers >= 3 && (
            <label className="inline-flex cursor-pointer items-center gap-1.5 normal-case tracking-normal">
              <input
                type="checkbox"
                checked={showInactiveOnly}
                onChange={(e) => setShowInactiveOnly(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-edge-subtle bg-surface-raised text-brand focus-visible:ring-1 focus-visible:ring-brand/40"
              />
              <span className="text-2xs text-fg-muted">Show inactive only</span>
              <Tooltip content="Hides anyone seen in the last 30 days. Pairs with sort-by-activity so coasting paid seats surface fast.">
                <span className="ml-0.5 inline-flex h-3.5 w-3.5 items-center justify-center rounded-full border border-edge-subtle text-3xs font-medium text-fg-faint">
                  ?
                </span>
              </Tooltip>
            </label>
          )}
        </div>
        {/* A 390px card clips this table: Active was hidden below sm, and a
            long email plus the role control pushed Remove outside overflow-hidden.
            Role, Active and Actions keep a fixed share so the email wraps in
            what is left and every column stays on screen. */}
        {/* Below 480px each member is a stacked row (email on its own line,
            then role, Active and remove), so the email never breaks mid-word. */}
        <table className="block w-full text-sm min-[480px]:table min-[480px]:table-fixed" data-testid="org-roster-table">
          <thead className="hidden border-b border-edge-subtle bg-surface-overlay/20 text-left text-2xs text-fg-secondary font-semibold min-[480px]:table-header-group">
            <tr>
              <th className="px-2 py-2 sm:px-3">Member</th>
              <th className="w-24 px-1 py-2 sm:w-36 sm:px-3">
                <Tooltip content="Owner, Admin, Member, or Viewer — controls invite rights, billing access, and whether someone can triage or only view.">
                  <span className="cursor-help">Role</span>
                </Tooltip>
              </th>
              <th className="w-24 px-1 py-2 sm:w-32 sm:px-3">Active</th>
              <th className="w-24 px-1 py-2 text-right sm:w-28 sm:px-2">Actions</th>
            </tr>
          </thead>
          <tbody className="block divide-y divide-edge-subtle min-[480px]:table-row-group">
            {sortedMembers.length === 0 && showInactiveOnly && (
              <tr>
                <td colSpan={4} className="px-3 py-6 text-center text-xs text-fg-muted">
                  No inactive members in the last 30 days. Healthy roster.
                </td>
              </tr>
            )}
            {sortedMembers.length === 0 && !showInactiveOnly && (
              <tr>
                <td colSpan={4} className="px-3 py-6 text-center text-xs text-fg-muted">
                  No members yet — switch to Invites to add teammates.
                </td>
              </tr>
            )}
            {sortedMembers.map((member) => {
              const joinedMeta = member.joined_via ? JOINED_VIA_META[member.joined_via] : null
              const lastActiveMs = member.last_active_at
                ? Date.now() - new Date(member.last_active_at).getTime()
                : null
              const isInactive = lastActiveMs !== null && lastActiveMs > INACTIVE_THRESHOLD_MS
              const isNeverActive = member.last_active_at === null
              const isSelf = member.user_id === currentUserId
              const perms = rosterRowPermissions({
                actorRole: data?.currentUserRole,
                targetRole: member.role,
                isSelf,
                ownerCount,
              })
              const memberLabel = member.email ?? 'this teammate'
              return (
                <tr key={member.user_id} className="flex flex-wrap items-center gap-x-2 gap-y-1 px-2 py-2 min-[480px]:table-row min-[480px]:p-0">
                  <td className="block min-w-0 basis-full min-[480px]:table-cell min-[480px]:px-2 min-[480px]:py-2 sm:px-3">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span className="min-w-0 truncate whitespace-nowrap font-medium text-fg" title={member.email ?? undefined}>
                        {member.email ?? 'Unknown email'}
                      </span>
                      {isSelf && <Badge tone="neutral" className="shrink-0 whitespace-nowrap">you</Badge>}
                      {joinedMeta && (
                        <Tooltip content={joinedMeta.tooltip}>
                          <Badge className={`${joinedMeta.tone} shrink-0 whitespace-nowrap text-2xs`}>{joinedMeta.label}</Badge>
                        </Tooltip>
                      )}
                    </div>
                    {!member.email && (
                      <div className="max-w-full font-mono text-3xs wrap-break-word text-fg-faint" title="Internal user id">
                        {member.user_id}
                      </div>
                    )}
                  </td>
                  <td className="block w-28 min-[480px]:table-cell min-[480px]:w-auto min-[480px]:px-1 min-[480px]:py-2 sm:px-3">
                    {perms.roleOptions.length > 0 ? (
                      <select
                        value={member.role}
                        aria-label={`Role for ${member.email ?? 'this teammate'}`}
                        title={orgRoleDefinition(member.role).tagline}
                        onChange={(e) => {
                          const next = e.target.value as OrgRole
                          if (next === member.role) return
                          setRoleChangeTarget({
                            userId: member.user_id,
                            email: member.email ?? 'this teammate',
                            fromRole: member.role,
                            toRole: next,
                          })
                        }}
                        className="w-full max-w-full rounded border border-edge-subtle bg-surface-raised px-2 py-1 text-xs text-fg"
                      >
                        {perms.roleOptions.map((r) => (
                          <option key={r} value={r} title={orgRoleDefinition(r).tagline}>
                            {r.charAt(0).toUpperCase() + r.slice(1)}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <Tooltip content={canManage && perms.roleLockedReason ? perms.roleLockedReason : orgRoleDefinition(member.role).tagline}>
                        <Badge className={ROLE_TONE[member.role]}>{member.role}</Badge>
                      </Tooltip>
                    )}
                  </td>
                  <td className="block text-xs whitespace-nowrap min-[480px]:table-cell min-[480px]:px-1 min-[480px]:py-2 sm:px-3">
                    {isNeverActive ? (
                      <Tooltip content="This member has not made an authenticated request in this organization since activity tracking shipped.">
                        <span className="text-warn">Never seen</span>
                      </Tooltip>
                    ) : (
                      <span className={isInactive ? 'text-fg-faint' : 'text-fg-muted'}>
                        <RelativeTime value={member.last_active_at!} />
                      </span>
                    )}
                  </td>
                  <td className="ml-auto block text-right min-[480px]:table-cell min-[480px]:px-1 min-[480px]:py-2 sm:px-2">
                    {perms.removeAction === 'leave' ? (
                      <Btn kind="destructive" glyph="stop"
                        size="sm"
                        variant="ghost"
                        onClick={() => setPendingRemove(member)}
                        aria-label="Leave this team"
                        title="Leave this team"
                      >
                        Leave
                      </Btn>
                    ) : perms.removeAction === 'remove' ? (
                      <Btn kind="destructive"
                        size="sm"
                        variant="ghost"
                        onClick={() => setPendingRemove(member)}
                        aria-label={`Remove ${memberLabel}`}
                        title={`Remove ${memberLabel}`}
                      >
                        Remove
                      </Btn>
                    ) : isSelf ? (
                      // Your own row: the reason in words, not a dead trash button whose reason
                      // only showed on hover (2026-11-19).
                      <span className="text-2xs text-fg-muted" title={perms.removeLockedReason ?? undefined} data-testid="members-self-locked">
                        {perms.removeLockedReason ? 'Only owner' : null}
                      </span>
                    ) : (
                      <Tooltip content={perms.removeLockedReason ?? 'You cannot remove this person.'}>
                        <span className="inline-flex">
                          <Btn kind="destructive" size="sm" variant="ghost" disabled aria-label={`Remove ${memberLabel}`}>
                            Remove
                          </Btn>
                        </span>
                      </Tooltip>
                    )}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </Card>
      </>
      )}

      {pendingRemove && (
        pendingRemove.user_id === currentUserId ? (
          <ConfirmDialog confirmKind="destructive"
            title={`Leave ${data?.organization?.name ?? 'this team'}?`}
            body="You lose access to every project in this team within a minute. An owner or admin can invite you back."
            details={activeOrgId ? (
              <AccessChangeList orgId={activeOrgId} userId={pendingRemove.user_id} change="remove" selfLeaving />
            ) : undefined}
            confirmLabel="Leave team"
            cancelLabel="Stay"
            tone="danger"
            loading={removing}
            onConfirm={() => void removeMember(pendingRemove)}
            onCancel={() => {
              if (!removing) setPendingRemove(null)
            }}
          />
        ) : (
          <ConfirmDialog confirmKind="destructive"
            title="Remove this teammate?"
            body={`${pendingRemove.email ?? 'This teammate'} loses access to every project in ${data?.organization?.name ?? 'this team'} within a minute. You can invite them again later.`}
            details={activeOrgId ? (
              <AccessChangeList orgId={activeOrgId} userId={pendingRemove.user_id} change="remove" ticked={revokeTicked} onTickedChange={setRevokeTicked} />
            ) : undefined}
            confirmLabel="Remove member"
            cancelLabel="Keep member"
            tone="danger"
            loading={removing}
            onConfirm={() => void removeMember(pendingRemove)}
            onCancel={() => {
              if (!removing) setPendingRemove(null)
            }}
          />
        )
      )}

      {pendingCancel && (
        <ConfirmDialog confirmKind="destructive"
          title="Cancel this invitation?"
          body={`${pendingCancel.email} will not be able to join with the link they were sent. You can invite them again later.`}
          confirmLabel="Cancel invitation"
          cancelLabel="Keep invitation"
          tone="danger"
          loading={cancellingInvite}
          onConfirm={() => void cancelInvite(pendingCancel)}
          onCancel={() => {
            if (!cancellingInvite) setPendingCancel(null)
          }}
        />
      )}

      {roleChangeTarget && (
        <ConfirmDialog confirmKind="save"
          title={`Change role for ${roleChangeTarget.email}?`}
          body={`${roleChangeTarget.fromRole} → ${roleChangeTarget.toRole}. Owners can manage billing and delete the org; admins can invite and configure integrations.`}
          details={activeOrgId && (roleChangeTarget.fromRole === 'owner' || roleChangeTarget.fromRole === 'admin')
            && (roleChangeTarget.toRole === 'member' || roleChangeTarget.toRole === 'viewer') ? (
              <AccessChangeList orgId={activeOrgId} userId={roleChangeTarget.userId} change="demote" ticked={revokeTicked} onTickedChange={setRevokeTicked} />
            ) : undefined}
          confirmLabel="Change role"
          cancelLabel="Cancel"
          tone="danger"
          loading={roleChangeLoading}
          onConfirm={() => void confirmRoleChange()}
          onCancel={() => {
            if (!roleChangeLoading) setRoleChangeTarget(null)
          }}
        />
      )}
    </div>
  )
}
