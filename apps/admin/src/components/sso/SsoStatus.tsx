/**
 * FILE: apps/admin/src/components/sso/SsoStatus.tsx
 * PURPOSE: How single sign-on stands, in one sentence. The list under it holds the reason for a failed
 *          provider and the values to paste, so no count and no second telling here.
 */

import { pluralizeWithCount } from '../../lib/format'
import { NoAppState } from '../NoAppState'
import { Btn, PageStatus } from '../ui'
import type { PageStatusTone } from '../ui/page-status'
import type { SsoStats } from './types'

/** @internal Exported for tests. Null when the list itself says it (nothing set up). */
export function ssoSentence(stats: SsoStats): { tone: PageStatusTone; text: string } | null {
  const waiting = stats.pendingCount + stats.manualRequiredCount
  const unproven = stats.unverifiedDomainCount ?? 0
  if (stats.failedCount > 0) {
    return {
      tone: 'danger',
      text: stats.failedCount === 1 && stats.latestProviderName ? `${stats.latestProviderName} could not be registered.` : `${pluralizeWithCount(stats.failedCount, 'provider')} could not be registered.`,
    }
  }
  if (waiting > 0) return { tone: 'warn', text: `${pluralizeWithCount(waiting, 'provider')} ${waiting === 1 ? 'is' : 'are'} not in use yet.` }
  if (unproven > 0) return { tone: 'warn', text: `${pluralizeWithCount(unproven, 'sign-in domain')} ${unproven === 1 ? 'is' : 'are'} not proven yet, so ${unproven === 1 ? 'it does' : 'they do'} not lead to your provider.` }
  if (stats.registeredCount > 0) return { tone: 'ok', text: 'Your team can sign in through your own identity provider.' }
  return null
}

export function SsoStatus({ stats }: { stats: SsoStats }) {
  if (!stats.hasAnyProject) return <NoAppState layout="banner" fallback="none" purpose="set up single sign-on for it" />
  const says = ssoSentence(stats)
  if (!says) return null
  const domainsNext = stats.topPriority === 'domains_unverified'
  return (
    <PageStatus
      ariaLabel="Single sign-on status"
      tone={says.tone}
      sentence={says.text}
      action={domainsNext ? <Btn kind="open" href="#sso-domains" size="sm" variant="primary">Show the DNS record</Btn> : undefined}
      data-testid="sso-status"
    />
  )
}
