/**
 * Plain-language org role permissions + seat/billing FAQ for Members page.
 */

export type OrgRoleId = 'owner' | 'admin' | 'member' | 'viewer'

export interface OrgRoleDefinition {
  id: OrgRoleId
  label: string
  /** One line for dropdowns and chips */
  tagline: string
  /** For the person who is invited: what they will be able to do. */
  invited: string
  canDo: string[]
  cannotDo: string[]
}

export const ORG_ROLE_DEFINITIONS: OrgRoleDefinition[] = [
  {
    id: 'owner',
    label: 'Owner',
    tagline: 'Full control, including who else is an owner',
    invited: 'You can do everything in this team, and decide who else is an owner.',
    canDo: [
      'Everything an Admin can do',
      'Make someone an owner, or change and remove an owner',
    ],
    cannotDo: ['Leave the team without an owner'],
  },
  {
    id: 'admin',
    label: 'Admin',
    tagline: 'Manage teammates, all apps and billing',
    invited: 'You can work on every app in this team and change its settings, keys, people and billing.',
    canDo: [
      'Invite, remove, and change roles for teammates',
      'Add and set up apps, API keys, and integrations',
      'Triage bugs, start fixes, and merge PRs',
      'Change the plan, payment method, spend cap and alert email on Billing',
    ],
    cannotDo: [
      'Make someone an owner, or change and remove an owner',
    ],
  },
  {
    id: 'member',
    label: 'Member',
    tagline: 'Day-to-day work on bugs and fixes in every app of the team',
    invited: 'You see every app in this team. You can sort bugs, start fixes and merge them, but not change settings, people or billing.',
    canDo: [
      'See and triage reports, start and merge fixes, and review QA stories',
    ],
    cannotDo: [
      'Invite or remove teammates',
      'Add apps, or change app settings, keys and integrations',
      'Change billing or SSO',
    ],
  },
  {
    id: 'viewer',
    label: 'Viewer',
    tagline: 'Read-only — good for stakeholders who need visibility',
    invited: 'You see every app in this team, its bugs and its fixes, but cannot change anything.',
    canDo: [
      'View reports, dashboards, fix status, and analytics',
      'Browse app settings without saving changes',
    ],
    cannotDo: [
      'Triage, start fixes, edit settings, or invite anyone',
    ],
  },
]

export function orgRoleDefinition(role: OrgRoleId): OrgRoleDefinition {
  return ORG_ROLE_DEFINITIONS.find((r) => r.id === role) ?? ORG_ROLE_DEFINITIONS[2]
}

export interface SeatBillingContext {
  planDisplayName: string | null
  planId: string | null
  seatLimit: number | null
  seatsUsed: number
  teamsEnabled: boolean
  /** Shown on Billing itself: "upgrade on Billing" and a link to it point back here. */
  onBillingPage?: boolean
}

/** Answers "will adding an admin cost me money?" in plain language. */
export function seatBillingExplainer(ctx: SeatBillingContext): {
  headline: string
  body: string
  billingLink: boolean
  tone: 'neutral' | 'info' | 'warn'
  calloutLabel?: string
} {
  const plan = ctx.planDisplayName ?? ctx.planId ?? 'your plan'

  if (!ctx.teamsEnabled) {
    return {
      headline: 'Teammates require a Teams plan',
      body: `${plan} is solo-only. Upgrading to Studio or Enterprise unlocks invites — you pay one flat monthly price for the plan, not per person.`,
      billingLink: true,
      tone: 'info',
      calloutLabel: 'Upgrade for teams',
    }
  }

  if (ctx.seatLimit === null) {
    return {
      headline: 'Unlimited teammates on this plan',
      body: `Owners, Admins, Members, and Viewers do not add to your bill on ${plan}. Pick roles for permissions, not price.`,
      billingLink: false,
      tone: 'info',
      calloutLabel: 'Unlimited seats',
    }
  }

  const remaining = Math.max(0, ctx.seatLimit - ctx.seatsUsed)
  const nearCap = ctx.seatsUsed >= ctx.seatLimit - 1
  return {
    // Members shows the count in its Seats tile; the card explains instead of
    // saying it a third time (console sweep, 2026-10-28).
    headline: ctx.onBillingPage ? `${ctx.seatsUsed} of ${ctx.seatLimit} seats used` : 'How seats work',
    body: `Each person counts as one seat (any role). Pending invites also reserve a seat. You're on ${plan} with ${remaining} seat${remaining === 1 ? '' : 's'} left — ${ctx.onBillingPage ? 'pick a bigger plan under Plans' : 'upgrade on Billing'} if you need more.`,
    billingLink: nearCap && !ctx.onBillingPage,
    tone: nearCap ? 'warn' : 'neutral',
    calloutLabel: nearCap ? 'Seat limit' : 'Seat usage',
  }
}
