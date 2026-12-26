/**
 * SSO stats slice for banner + nav badges.
 */

type SsoTopPriority =
  | 'no_project'
  | 'upgrade_required'
  | 'registration_failed'
  | 'pending_setup'
  | 'domains_unverified'
  | 'no_providers'
  | 'healthy'

export interface SsoStats {
  hasAnyProject: boolean
  projectId: string | null
  projectName: string | null
  ssoEntitlement: boolean
  planId: string
  planDisplayName: string
  totalConfigs: number
  registeredCount: number
  pendingCount: number
  failedCount: number
  manualRequiredCount: number
  disabledCount: number
  activeCount: number
  domainCount: number
  /** Requested sign-in domains without a DNS TXT proof yet (ADR 0093). */
  unverifiedDomainCount?: number
  lastRegisteredAt: string | null
  defaultAcsUrl: string | null
  latestFailure: string | null
  latestProviderName: string | null
  topPriority: SsoTopPriority
  topPriorityLabel: string | null
  topPriorityTo: string | null
}
