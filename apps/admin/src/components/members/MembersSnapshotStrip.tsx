/**
 * FILE: MembersSnapshotStrip.tsx
 * PURPOSE: Team status in one line: what stops or needs someone first (no plan for teams, no seats,
 *          an invite about to expire), then how many seats are used. Two banners, two tiles and a
 *          seat card said this between them until 2026-12-24.
 */

import { Btn, PageStatus } from '../ui'
import type { MembersStats } from './types'
import { pluralizeWithCount } from '../../lib/format'

interface Props {
  /** Null while it is read, and after a read that failed. */
  stats: MembersStats | null
  loading?: boolean
  teamsEnabled: boolean
  fetchedAt: string | null
  isValidating?: boolean
}

interface TeamLine {
  tone: 'ok' | 'info' | 'warn' | 'danger'
  text: string
  billing?: 'View plans' | 'Upgrade'
}

/** @internal Exported for tests. The one thing to know about the team, worst first. */
export function teamLine(stats: MembersStats, teamsEnabled: boolean): TeamLine {
  if (!teamsEnabled) {
    return { tone: 'warn', text: `Inviting people needs Studio or Enterprise. This team is on ${stats.planDisplayName ?? stats.planId ?? 'Free'}.`, billing: 'View plans' }
  }
  if (stats.seatLimit !== null && stats.atSeatCap) {
    const used = `All ${stats.seatLimit} seats are used.`
    return stats.canManage
      ? { tone: 'danger', text: `${used} Upgrade or remove someone before you invite more.`, billing: 'Upgrade' }
      : { tone: 'warn', text: `${used} An owner or admin can upgrade or remove someone.` }
  }
  const parts: string[] = []
  if (stats.pendingInvites > 0) parts.push(`${pluralizeWithCount(stats.pendingInvites, 'invite')} not accepted yet${stats.expiringSoonInvites > 0 ? `, ${stats.expiringSoonInvites} about to expire` : ''}.`)
  else parts.push(stats.memberCount <= 1 ? 'Just you so far. Invite a teammate to share the bugs and fixes.' : 'Everyone you invited has joined.')
  if (stats.seatLimit !== null) {
    // An open invite holds a seat too.
    const left = stats.seatLimit - stats.seatsUsed
    parts.push(`${stats.seatsUsed} of ${stats.seatLimit} seats used${left === 1 ? ', 1 left' : ''}.`)
  }
  if (!stats.canManage) parts.push('Only owners and admins can change roles or remove people.')
  const lastSeat = stats.seatLimit !== null && stats.seatLimit - stats.seatsUsed <= 1
  return { tone: stats.expiringSoonInvites > 0 || lastSeat ? 'warn' : 'ok', text: parts.join(' '), billing: lastSeat && stats.canManage ? 'View plans' : undefined }
}

export function MembersSnapshotStrip({ stats, loading = false, teamsEnabled, fetchedAt, isValidating }: Props) {
  // Never "just you so far" from numbers that were not read.
  if (!stats) return <PageStatus ariaLabel="Team status" tone="neutral" sentence={loading ? 'Reading seats and invites…' : 'Seats and invites could not be read. The list below is current.'} />
  const line = teamLine(stats, teamsEnabled)
  return (
    <PageStatus
      ariaLabel="Team status"
      tone={line.tone}
      sentence={line.text}
      freshness={{ at: fetchedAt, isValidating }}
      action={line.billing ? <Btn kind="open" to="/billing" size="sm" variant="ghost">{line.billing}</Btn> : undefined}
    />
  )
}
