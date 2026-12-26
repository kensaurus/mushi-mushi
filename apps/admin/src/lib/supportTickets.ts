/**
 * Shared types + labels for customer support tickets (/feedback, /billing).
 */

import type { LineStep } from '../components/signal/StepLine'
import { runStatusChipTone } from './chipTone'

export type SupportTicketStatus =
  | 'open'
  | 'in_progress'
  | 'resolved'
  | 'closed'
  | 'cancelled'

type SupportTicketCategory = 'billing' | 'bug' | 'feature' | 'other'

export interface ShippedRelease {
  id: string
  version: string
  title: string
  status: 'draft' | 'published'
  published_at: string | null
}

export interface SupportTicket {
  id: string
  project_id: string | null
  subject: string
  body?: string
  category: SupportTicketCategory | string
  status: SupportTicketStatus
  plan_id: string | null
  admin_response?: string | null
  admin_responded_at?: string | null
  created_at: string
  updated_at: string
  resolved_at: string | null
  cancelled_at?: string | null
  shipped_in_release_id?: string | null
  shipped_at?: string | null
  shipped_note?: string | null
  release?: ShippedRelease | ShippedRelease[] | null
}

export function releaseForTicket(ticket: SupportTicket): ShippedRelease | null {
  const r = ticket.release
  if (!r) return null
  return Array.isArray(r) ? (r[0] ?? null) : r
}

export const TICKET_STATUS_TONE: Record<SupportTicketStatus, string> = {
  open: runStatusChipTone('open'),
  in_progress: runStatusChipTone('in_progress'),
  resolved: runStatusChipTone('resolved'),
  closed: runStatusChipTone('closed'),
  cancelled: runStatusChipTone('cancelled'),
}

export const TICKET_STATUS_LABEL: Record<SupportTicketStatus, string> = {
  open: 'Open',
  in_progress: 'In progress',
  resolved: 'Resolved',
  closed: 'Closed',
  cancelled: 'Cancelled',
}

export const CATEGORY_LABEL: Record<string, string> = {
  bug: 'Bug report',
  feature: 'Feature request',
  billing: 'Billing',
  other: 'Other',
}

export function isCancellable(status: SupportTicketStatus): boolean {
  return status === 'open' || status === 'in_progress'
}

function hasReply(ticket: SupportTicket): boolean {
  return Boolean(ticket.admin_response?.trim())
}

function isShipped(ticket: SupportTicket): boolean {
  return Boolean(ticket.shipped_in_release_id ?? releaseForTicket(ticket)?.id)
}

/** What became of a message: sent, answered, and how it ended (or where it stands), each with its date. */
export function ticketSteps(t: SupportTicket): LineStep[] {
  const sent: LineStep = { id: 'sent', label: 'Sent', status: 'passed', at: t.created_at }
  if (hasReply(t)) return [sent, { id: 'answered', label: 'Answered', status: 'passed', at: t.admin_responded_at }, lastStep(t)]
  // It ended without an answer: there is no such step to wait for.
  if (!isCancellable(t.status)) return [sent, lastStep(t)]
  return [sent, { id: 'answered', label: 'Not answered yet', status: 'idle' }, lastStep(t)]
}

function lastStep(t: SupportTicket): LineStep {
  const id = 'end'
  if (isShipped(t)) return { id, label: 'Shipped', status: 'passed', at: t.shipped_at ?? releaseForTicket(t)?.published_at }
  // Your own choice, not a fault.
  if (t.status === 'cancelled') return { id, label: 'Cancelled by you', status: 'paused', at: t.cancelled_at }
  if (t.status === 'resolved' || t.status === 'closed') return { id, label: TICKET_STATUS_LABEL[t.status], status: 'passed', at: t.resolved_at }
  if (t.status === 'in_progress') return { id, label: TICKET_STATUS_LABEL.in_progress, status: 'running' }
  // Only a bug or an idea can come in a release.
  return { id, label: t.category === 'bug' || t.category === 'feature' ? 'Not shipped yet' : 'Not closed yet', status: 'idle' }
}
